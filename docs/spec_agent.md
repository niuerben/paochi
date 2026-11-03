# 模块规范：agent 智能体包 (spec_agent.md)

## 1. 模块定位与职责

* **物理位置**：`packages/agent/`
* **定位**：全系统的**层3自主执行核心**。
* **核心职责**：
  * **上下文装配与预算控制 (Context Engine)**：负责多源业务数据的快照聚合、固定窗口裁剪与 JSON 结构保全。
  * **运行时决策与中断恢复 (Runtime Engine)**：驱动大模型决策循环（Run Loop），管理执行配额、租约心跳，提供基于检查点的幂等恢复机制。
  * **工具注册与执行网关 (Tool Gateway)**：向大模型暴露工具元数据，分发工具调用并校验执行回执。

---

## 2. 内部结构划分

```text
packages/agent/
├── src/
│   ├── context.ts        # 上下文引擎：事实聚合、固定窗口裁剪与消息组装 (导出 Context 类)
│   ├── runtime.ts        # 执行中枢引擎：Run 调度循环、租约控制、代次隔离与检查点推进 (导出 AgentRuntime)
│   ├── tools.ts          # 工具注册中心：白名单拦截、超时熔断与执行回执核验 (导出 ToolRegistry)
│   └── index.ts          # Agent 统一导出入口
└── test/                 # 运行循环、中断重试、上下文裁剪与检查点恢复测试
```

---

## 3. 核心协作架构

Agent 内部由五个职能模块协同配合，以 **Runtime** 为循环控制中枢，以 **Context** 为上下文装配流水线，串联起从业务意图到动作落地的完整闭环：

```mermaid
flowchart TD
    subgraph INPUT_CONTRACTS["输入契约模型"]
        Task["Task"]
        Session["Session"]
        Profile["Profile"]
        Evidence["Evidence"]
    end

    Context["Context (上下文引擎)"]

    Task -->|"task"| Context
    Session -->|"session"| Context
    Profile -->|"profile"| Context
    Evidence -->|"evidences"| Context

    subgraph RUNTIME_BOUNDARIES["运行时核心契约边界"]
        AgentRuntime["AgentRuntime"]
        ModelPort["ModelPort"]
        ToolRegistryPort["ToolRegistryPort"]
        RuntimeStorePort["RuntimeStorePort"]
    end

    Context -->|"getContext / compactContext -> ModelMessage[]"| AgentRuntime

    AgentRuntime <-->|"callModel"| ModelPort
    AgentRuntime <-->|"execute"| ToolRegistryPort
    AgentRuntime <-->|"claimTask / saveCheckpoint / commitTask"| RuntimeStorePort
```

### 三大核心模块职责与协作关系

1. **`context.ts` (上下文装配引擎)**：
   * 大模型调用的“事实打包器”；
   * 负责聚合底层的求职画像（`Profile`）、有效证据链（`Evidence`）与当前任务指令，剔除软失效数据；
   * 通过固定窗口截取与整条淘汰机制，向 Runtime 输出一份体量可控（$\le 26,000$ 字符）、语法结构合法的 Prompt 数据包。
2. **`runtime.ts` (运行时执行中枢)**：
   * Agent 系统的“大脑中枢”；
   * 调度器唤醒工单后，Runtime 原子认领任务并分配执行代次（Run）；
   * 驱动大模型调用，协调 `tools.ts` 执行外部动作，并在每一步将模型交互与工具结果写入检查点（Checkpoint）；
   * 全程维持租约心跳，防范进程崩溃，提供基于检查点的高可用恢复。专用 Agent（如 `SearchAgent`）由其派生或配置实例化。
3. **`tools.ts` (工具注册与执行网关)**：
   * 对应契约 `ToolRegistryPort` 与实现类 `ToolRegistry`；
   * 依据契约向模型统一暴露已注册的工具定义清单（无需 `workflow` 过滤）；
   * 负责工具调用的白名单拦截、参数强校验、结合 `Task + callId` 查验 `ToolExecution` 回执实现幂等重放，并将副作用回执安全落库。

---

## 4. 核心机制

### 4.1 上下文装配与保真机制 (`context.ts`)

`context.ts` 的核心目标是通过 `Context` 类契约（接收 `ContextInput` 构造）向大模型提供自洽、准确且不超限的 `ModelMessage[]` 视图，涵盖多源事实投影（`getContext()`）与保真体积控制（`compactContext()`）两部分。

#### 1. 多源业务快照投影

初始化 `Context` 实例时，按需打包三个维度的最新数据并装配为标准的 `ModelMessage[]`（包含装载业务快照的 `system` 消息与历史对话）：

* **画像与证据链**：注入求职画像（`Profile`，附带版本）与最近未撤销的有效证据条目（`Evidence`，关联真实 `evidenceId`，防止模型幻觉）；
* **任务目标与指令**：提取当前任务（`Task`）的意图与业务载荷参数（`payload`）；
* **本轮快照引用 (`currentReferences`)**：注入当前读取的 `preparationId`、`preparationVersion`、`artifactId` 等快照信息，帮助模型聚焦当前求职筹备实体版本（快照引用为只读视图，服务在写入时会再次复验）。

#### 2. 固定窗口与确定性结构保全

调用 `compactContext()` 时，为避免破坏 JSON 序列化结构，上下文控制采用“固定窗口截取 + 整条有序淘汰”策略对消息历史实施压缩：

* **固定观察窗口**：
  * 最近 12 条会话消息（单条正文保护性截取上限 2,000 字符）；
  * 最近 20 条有效证据（单条文本截取上限 5,000 字符）；
  * 最近 30 条画像条目（画像总文本截取上限 10,000 字符）。
* **整条淘汰算法 (Deterministic Trimming)**：
  * 中间数据包设定 26,000 字符的软硬边界；
  * 当体积超限时，按预设优先级**整条弹出记录**，避免切断 JSON 键值：
    $$\text{超限淘汰顺序：低优先证据} \longrightarrow \text{较早对话记录} \longrightarrow \text{非核心画像条目} \longrightarrow \text{画像摘要文本保护性截取}$$

---

### 4.2 运行时执行中枢与状态流转 (`runtime.ts`)

`packages/agent/src/runtime.ts`（导出 `AgentRuntime` 类）负责在不可靠的外部环境下，保障任务执行的确定性、租约活性与状态一致性。

#### 1. 实体职责分工与分层边界

* **运行时核心实体（Agent 本地持有与管理）**：
  * **`Run` (单次执行)**：单次执行尝试的轨迹记录，承载当前执行的代次序号（`generation`）、父代追溯（`parentRunId`）与调用配额开销。
  * **`Checkpoint` (检查点)**：崩溃恢复的数据入口，维护任务阶段（`phase`）、模型协议消息历史（`messages: ModelMessage[]`）与待执行工具（`pendingCalls`）。
* **驱动受体实体（跨层调度对象）**：
  * **`Task` (任务)**：长周期异步执行任务的唯一代表，保存业务目标、租约到期时间（`leaseUntil`）、当前代次（`generation`）与恢复检查点索引（`checkpointId`）。
* **外部业务实体（Application / Career 层管理，非 Agent 层内部实体）**：
  * **`Session`、`Message`、`Card`、`Response`**：由上层业务服务（Application）与仓储负责持久化与生命周期管理，Agent 运行时仅读取引用或通过工具网关提议，**不承担其落库责任**。

#### 2. 状态流转模型

##### Task (任务状态机)
 
```mermaid
stateDiagram-v2
    QUEUED: QUEUED (待认领)
    RUNNING: RUNNING (运行中)
    WAITING_INPUT: WAITING_INPUT (等待输入)
    SUCCEEDED: SUCCEEDED (成功)
    FAILED: FAILED (失败)
    CANCELLED: CANCELLED (已取消)

    QUEUED --> RUNNING: claim() 认领
    
    RUNNING --> WAITING_INPUT: 产出交互卡片
    WAITING_INPUT --> QUEUED: 用户响应 (需继续)
    WAITING_INPUT --> SUCCEEDED: 用户响应 (直接完成)
    WAITING_INPUT --> CANCELLED: 用户放弃 / 超时

    RUNNING --> QUEUED: 配额耗尽重试
    RUNNING --> SUCCEEDED: 达成目标存证
    RUNNING --> FAILED: 重试超限 / 致命异常
    RUNNING --> CANCELLED: 取消 / 失效
```

* **`QUEUED`**：待办就绪，等待调度器认领。
* **`RUNNING`**：已被调度进程持有租约，正由关联的 `Run` 执行中。
* **`WAITING_INPUT`**：挂起等待用户决策，状态由检查点保存。
* **`SUCCEEDED` / `FAILED` / `CANCELLED`**：业务终态，不再接受调度。

##### Run (执行生命周期)

```mermaid
stateDiagram-v2
    RUNNING: RUNNING (执行中)
    WAITING_INPUT: WAITING_INPUT (等待输入)
    SUCCEEDED: SUCCEEDED (已完成)
    FAILED: FAILED (失败)
    CANCELLED: CANCELLED (已取消)
    INTERRUPTED: INTERRUPTED (已中断)

    RUNNING --> WAITING_INPUT: 挂起等待卡片
    RUNNING --> SUCCEEDED: 闭环完成
    RUNNING --> FAILED: 配额超限 / 异常
    RUNNING --> CANCELLED: 外部取消
    RUNNING --> INTERRUPTED: 进程中断 / 租约超时
```

#### 3. 运行时核心协作与契约边界模型 (Runtime Collaboration & Contract Boundaries)

`AgentRuntime` 作为执行中枢，对外导出标准操作契约，驱动大模型与工具端口，并将运行时实体与存证打包交付存储结构 `RuntimeStorePort`：

```mermaid
flowchart TD
    subgraph EXPORTS["对外导出函数契约"]
        claim["claim"]
        run["run"]
        resume["resume"]
    end

    subgraph CORE["核心执行引擎"]
        AgentRuntime["AgentRuntime"]
    end

    subgraph PORTS["外部依赖端口契约"]
        ModelPort["ModelPort"]
        ToolRegistryPort["ToolRegistryPort"]
        RuntimeStorePort["RuntimeStorePort"]
    end

    subgraph ENTITIES["领域实体与存证契约"]
        Task["Task"]
        Run["Run"]
        Checkpoint["Checkpoint"]
        ToolExecution["ToolExecution"]
    end

    AgentRuntime --> claim
    AgentRuntime --> run
    AgentRuntime --> resume

    AgentRuntime --> ModelPort
    AgentRuntime --> ToolRegistryPort
    AgentRuntime --> RuntimeStorePort

    ToolRegistryPort --> ToolExecution

    Task --> RuntimeStorePort
    Run --> RuntimeStorePort
    Checkpoint --> RuntimeStorePort
    ToolExecution --> RuntimeStorePort
```

##### 契约职责与正向协作流转

1. **导出操作（Operations）**：
   * **`AgentRuntime`** 导出标准调用入口：
     * **`claim`**：认领待办任务，创建执行轨迹并锁定租约，产出 `ClaimOutput`；
     * **`run`**：驱动任务执行，协调模型推理与工具执行，持续演进检查点，达成业务目标时提交终态并产出 `RunOutput`；
     * **`resume`**：依据最新检查点恢复执行现场并继续推进，产出 `ResumeOutput`。
2. **端口与实体流转（Ports & Entities）**：
   * **`ModelPort`**：承载大模型消息交互与工具决策；
   * **`ToolRegistryPort`**：执行已注册工具能力，产出回执存证 **`ToolExecution`**；
   * **`RuntimeStorePort`**：作为系统存储结构接口，接收并持久化运行态打包的实体与存证快照（**`Task`**、**`Run`**、**`Checkpoint`**、**`ToolExecution`**）。

#### 4. 检查点机制与阶段恢复矩阵 (Checkpoint Phase Recovery Matrix)

Checkpoint 是长周期执行的断点续传底座，通过状态机指针 `phase` 记录中断现场。运行时恢复时根据阶段精准分流：

| 检查点阶段 | 恢复时首要动作 | 恢复约束与安全保护 |
| :--- | :--- | :--- |
| **`TOOLS`** | 优先遍历 `pendingCalls`，执行未完成工具 | 强制按 `Task + callId` 匹配 `ToolExecution` 回执，命中则幂等重放，未命中才执行；禁止提前跳过调用模型。 |
| **`WAITING_INPUT`** | 读取并合入最新关联的 `Response` 数据 | 重新全量查询求职画像、岗位、材料的最新业务版本号；若发生版本冲突则返回失效并更新任务，不采用陈旧镜像。 |
| **`MODEL`** | 验证当前代次（`generation`）与活跃租约 | 检查是否收到取消信号或已生成有效阻塞卡片；确认无阻碍后方可组装上下文发起调用。 |
| **`DONE`** | 检查最终业务验收准则 | 验证终态存证是否完整，直接流转工作项，不重复调用大模型。 |

---

### 4.3 工具注册分发与执行回执 (`tools.ts`)

`tools.ts` 作为 Agent 外部动作网关，负责向模型暴露工具元数据，并调度真实的执行副作用。

#### 1. 一工具调用一函数原则 (One Tool = One Function)

* **单一映射边界**：每一个向模型暴露的独立工具（Tool）严格对应且仅调用一个底层独立函数（如 `getJobPage` 工具调用 `getJobPage` 执行函数，`exportJobs` 工具调用 `exportJobs` 执行函数，`webSearch` 工具调用 `webSearch` 执行函数），严禁一个工具隐式跨越或串联调用多个异构副作用函数，亦严禁多工具混杂于同一个函数内做隐式分支分流；
* **职责正交清晰**：每个工具的元数据（`description`）、入参 Schema（`input`）、出参 Schema（`output`）与执行实现（`execute`）必须与对应的底层单一函数保持 1:1 强类型正交，确保工具契约清晰完备且可独立进行单元测试与 Mock。

#### 2. 工具定义提取 (`getDefinitions`)

* **全局工具定义统一暴露**：向模型统一暴露已注册的工具清单（无需依赖虚空 workflow 过滤）；
* **类型与格式对齐**：工具定义格式严格契合大模型 Function Calling 标准规范。

#### 3. 工具执行、超时熔断与回执落库 (`execute`)

* **参数强类型校验**：执行前通过 Zod Schema 进行严格的结构与业务规则校验；
* **超时保护与熔断**：每个工具的调用关联基于 `AbortSignal` 的强超时保护（默认读写工具 5,000ms，外部源读取 15,000ms），超时安全映射为可重试错误；
* **幂等重放与执行回执 (`ToolExecution`)**：工具执行前核验 `Task + callId` 存证，若已有回执直接重放；执行成功后产出 `ToolExecution` 实体并存入 `RuntimeStorePort`，实现副作用严格防重。

---

## 5. 验收准则

### 5.1 运行时验收准则 (Runtime Acceptance Criteria)

在系统实现与自动化测试中，Agent 模块必须满足以下 15 项严格验收准则：

1. **AC-RUNTIME-01 (原子认领与创建 Run)**：
   * `AgentRuntime.claim()` 必须在单个数据库事务内完成：选择 `QUEUED` 任务、创建对应 `Run`、更新任务为 `RUNNING`、递增 `generation` 并锁定租约（30s）。杜绝任务已锁定但 Run 悬空的中间态。
2. **AC-RUNTIME-02 (交互卡即工具调用)**：
   * 大模型发起用户确认必须调用交互工具（如 `present_interaction`）。由 Application 服务层负责卡片合法性与版本校验并落库，模型文本不可绕过服务直接生成卡片。
3. **AC-RUNTIME-03 (先存待执行工具再调用)**：
   * 接收到模型返回的 `tool_calls` 后，必须先将模型消息及 `pendingCalls` 写入 `checkpoint(TOOLS)`，再发起执行。
   * 工具执行前必须结合 `Task + callId` 校验 `ToolExecution` 回执，保证崩溃恢复时的幂等重放。
4. **AC-RUNTIME-04 (等待状态一致性提交)**：
   * 进入等待输入状态时，必须在单事务内原子提交四项：`checkpoint(WAITING_INPUT)` + `Task(WAITING_INPUT)` + `Run(WAITING_INPUT)` + 释放租约（通过 `commitTask(taskId, runId, status, { checkpoint })` 同事务持久化）。
   * 必须先落库本地可恢复状态，再触发前端推送通知。
5. **AC-RUNTIME-05 (用户响应由业务服务校验并置回 QUEUED)**：
   * 外部响应必须通过 Application 校验版本与确认字段，写入 Response 并将卡片更新为 ANSWERED。
   * 需要后续推进的任务必须更新为 `QUEUED` 状态供调度器重新认领，调度器严禁直接认领 `WAITING_INPUT`。
6. **AC-RUNTIME-06 (按 Checkpoint 阶段精准恢复)**：
   * 运行时恢复必须按 Checkpoint Phase 分流：`TOOLS` 补全未完成工具；`WAITING_INPUT` 强制重新查询业务实体最新版本并合入 Response；`MODEL` 验证代次后调用模型；`DONE` 仅校验终态存证，严禁重复调模型。
   * 已过期的 RUNNING 租约可原子接管为新代次，旧 Run 标记 INTERRUPTED；已保存工具回执复用，完整岗位批次不依赖浏览器引用存活。失效浏览器引用必须重新 OPEN 真实来源，不能用旧引用继续页面操作。
7. **AC-RUNTIME-07 (代次并发写屏障)**：
   * `generation` 随任务领取、恢复或取消单调递增，作为写入时的乐观锁屏障，阻止失效代次写入；多代次关联由 `parentRunId` 追溯。
8. **AC-RUNTIME-08 (租约超时与预算出口)**：
   * 执行期间定期续租，单个 Run 硬性配额上限为 **5 次 ModelCall**、**8 次 ToolCall**，单次超时上限 **90 秒**；
   * 预算耗尽但未完成时，任务必须置回 `QUEUED` 进入下一轮重排，严禁标记为成功；业务成功必须校验真实存证。
   * 多公司整页采集不得以每家公司一条为目标。一页已提取的有效岗位全部保存；用户指定导出目录时，运行时在下一次模型调用前安排引用导出，不额外消耗模型调用。普通 Runtime 工具预算耗尽则保存待导出调用，下一 Run 先恢复。
   * 指定 targetCompanyCount > 1、outputDir 且提供批次存储的 SearchAgent 使用四家公司并发采集；同一页面操作仍串行。模型只规划当前公司的入口、筛选、字段映射和分页，程序执行批量提取、导出与翻页。每家公司最多 180 秒，连续三次无进展才结束规划，正常导航和筛选不计为失败；失败由备选公司补位。每 Run 共用 80 次模型和 20 分钟上限。此路径统计工具次数但不以 120 次截断，普通 Runtime 保持原工具预算。每次工具调用仍先保存 pendingCall，再保存实际回执；检查点变更串行提交。
   * 完成数量只计最新有效 COMPLETE 导出回执，回执必须匹配该公司批次引用和实际去重条数；部分结果保留但不计完成。总截止或租约失效取消在途模型调用，已启动的工具收尾后提交检查点，不能在最终提交后另行写入。
   * 批次模式只把页面操作证据、映射样本、批次进度和导出回执送入模型；完整岗位正文留在 Store。PARTIAL 交付不删除尚未完成的来源，不计为采集完成；COMPLETE 回执必须与同任务批次及实际累计去重数量相符。
9. **AC-RUNTIME-09 (双层消息职责分离与存储边界)**：
   * **`ModelMessage` 专属于 Checkpoint 运行态**：作为 `checkpoint.messages` 数组元素，记录大模型消息历史与工具协议，参与大模型上下文构建与推进；系统无独立 ModelMessage 仓储；
   * **`Message` 由服务与仓储管理**：作为存储层 DTO（`sessionId, role, text, taskId`），由 Application 业务服务与仓储负责入库与界面呈现，**Agent 运行时引擎绝不负责 Message 的入库存储**；
   * **上下文固定规则控制**：按固定窗口与固定整条移除顺序控制体积，保持序列化结构完整；`currentReferences` 仅为快照引用，写入时必须由业务服务严格复验。
10. **AC-RUNTIME-10 (运行时与调度器解耦与单向驱动边界)**：
    * **运行时不包含调度器**：`AgentRuntime` 是纯粹被动的执行推进中枢，不包含常驻循环、Timer、Cron 或后台轮询逻辑，保证纯内存与单元测试的高确定性；
    * **单向驱动与反向零依赖**：外层调度器（`Scheduler`，驻留于宿主服务层）作为“发令员”，通过单向调用 `Runtime.claim()` 驱动任务执行与租约续期；`AgentRuntime` 对 `Scheduler` 零感知、零依赖。
11. **AC-RUNTIME-11 (基础设施纯抽象依赖边界)**：
    * **严禁技术细节穿透**：Agent 模块内严禁直接引用具体底层技术库（如 `sqlite3`、`better-sqlite3` 或特定大模型厂商 SDK）；
    * **纯接口隔离驱动**：存储读写必须统一通过契约抽象接口 `RuntimeStorePort`（`@paochi/contracts`），模型交互必须统一通过抽象接口 `ModelPort`（`@paochi/contracts`），工具调度必须统一通过 `ToolRegistryPort`（`@paochi/contracts`），保证运行时可在纯内存 Mock 下完成毫秒级自动化测试。
12. **AC-RUNTIME-12 (业务用例与交互落库非 Agent 边界)**：
    * **卡片响应与唤醒不属于 Agent 包**：用户点击交互卡片、验证输入、生成 Response、以及将 Task 状态置回 `QUEUED` 的完整流转由 Application 层（`packages/application`）独立完成；Agent 包只负责在任务重回 `QUEUED` 后被外部重新拉起。
13. **AC-RUNTIME-13 (上下文装配确定性与整条保真淘汰)**：
    * **装配原则与保真边界**：上下文数据块整体严格受控在 26,000 字符内；淘汰时必须整条移除，严禁中途切断 JSON 数据结构。
    * **具体验收测试用例 (单主题独立用例)**：
      * **TC-01 (超限整条淘汰)**：数据总长超限时，优先从最旧的证据逐条移除至 <= 26,000 字符，且最终 JSON 反序列化合法；
      * **TC-02 (撤销证据硬隔离)**：标记为 `revoked: true` 的证据，装配时硬性过滤，绝不进入大模型上下文；
      * **TC-03 (对话保护固定窗口)**：对话消息只保留最近 12 条明文历史，超出 12 条的较旧对话不进入该窗口；
      * **TC-04 (固定观察窗口单向截取)**：多轮对话记录截取时，严格按最新消息单向向前保留至上限窗口，杜绝乱序丢失；
      * **TC-05 (实体版本只读防篡改)**：`currentReferences` 仅注入只读版本快照，模型参数不得自增篡改版本号。
14. **AC-RUNTIME-14 (工具定义提供、超时熔断与单一函数映射)**：
    * **单一函数映射约束**：工具注册严格遵循“一工具调用一独立函数（One Tool = One Function）”原则，严禁工具与底层执行函数多对一或一对多混杂；
    * **工具定义统一提供**：`ToolRegistry.definitions()` 向大模型提供已注册的工具定义清单；
    * **工具执行硬性超时熔断**：每个工具的调用必须施加基于 `AbortSignal` 的强超时保护（默认读写工具 5,000ms，外部源读取 15,000ms），超时必须映射为可重试错误或熔断处理，禁止悬挂挂起。
15. **AC-RUNTIME-15 (本轮快照引用只读性与不可自增篡改)**：
    * **`currentReferences` 仅供模型聚焦读取**：大模型不得在请求参数中直接篡改或凭空编造版本号；
    * **服务端最终乐观锁裁决**：工具分发到业务底层执行写入时，必须以仓储中实体的最新版本为准，若版本已发生变动必须报 `VERSION_CONFLICT`，模型快照无权强行覆盖。

---

## 6. 未来规划与路线图 (Roadmap & Future Plans)

以下特性暂不纳入当前规范与实现，保留在演进路线图中：

1. **工作流编排器与多阶段业务剧本 (Workflow Orchestration & Pipelines)**：
   * 未来当求职全链路扩展至多阶段长流水线时，引入专职的编排剧本（`workflows.ts`），规范跨任务阶段流转与状态机编排。
2. **跨会话自主长期记忆与滚动摘要压缩 (Autonomous Memory & Compaction)**：
   * 未来引入独立的记忆管理器（`memory.ts`），通过大模型定期对历史对话生成高质量文本摘要，并推进单调递增游标（`summaryThrough`），实现低成本长期记忆沉淀。


