# 引擎规范

## 模块定位

* **物理位置**：`packages/agent/`
* **系统定位**：自主执行核心，驱动大模型推理循环与动作执行。
* **核心职责**：
  * 上下文装配引擎：聚合多源业务快照，执行固定窗口截取与确定性淘汰；
  * 运行时中枢：管理执行配额、租约心跳，提供基于检查点的崩溃幂等恢复；
  * 智能体矩阵：导出 `MainAgent`、`SearchAgent`、`RecommendAgent` 运行时类；
  * 工具网关：暴露工具元数据，分发执行副作用并记录执行回执。

---

## 目录结构

```text
packages/agent/
├── src/
│   ├── context.ts        # 上下文引擎：事实聚合、固定窗口裁剪、消息组装 (导出 Context 类)
│   ├── runtime.ts        # 执行中枢：AgentRuntime 基类，导出 MainAgent、SearchAgent、RecommendAgent
│   └── tools.ts          # 工具注册中心：白名单校验、超时熔断、回执核验 (导出 ToolRegistry)
└── test/                 # 运行循环、中断重试、上下文裁剪、检查点恢复测试
```

---

## 协作架构

Agent 内部由上下文引擎、运行时中枢、工具网关协同配合，串联起从业务意图到动作落地的完整闭环：

```mermaid
flowchart TD
    subgraph MEMORY_STORAGE["持久存储与记忆实体 (SqliteStore)"]
        PREF["preferences\n(动态偏好提示词)"]
        RES["resumes\n(客观个人简历)"]
        REC["recommendations\n(VIEWED / ACHIEVED)"]
        COMP["companies\n(last_searched_at)"]
        JOBS["jobs\n(content_hash, platform_job_id)"]
        RR["runtime_records\n(Task, Checkpoint, ToolExecution)"]
    end

    subgraph SCHEDULER["调度引擎与记忆重写 (apps/server/src/scheduler)"]
        BG_SCHED["backgroundScheduler\n(空闲 60s 触发)"]
        GEN["generator.ts\n(记忆提取 & Rewrite 重写)"]
    end

    subgraph CONTEXT_ENGINE["上下文引擎 (packages/agent/src/context.ts)"]
        CTX["Context 类\n(assembleMessages & compactContext)"]
    end

    subgraph RUNTIME_BOUNDARIES["运行时核心契约边界 (packages/agent/src/runtime.ts)"]
        AgentRuntime["AgentRuntime (基类)"]
        MainAgent["MainAgent\n[create_task, get_jobs, update_preference]"]
        SearchAgent["SearchAgent\n[webSearch, getJobPage, exportJobs]"]
        RecommendAgent["RecommendAgent\n[rerank_jobs, push_jobs]"]
        ModelPort["ModelPort"]
        ToolRegistryPort["ToolRegistryPort"]
        RuntimeStorePort["RuntimeStorePort"]
    end

    %% 调度重写
    BG_SCHED -->|"空闲轮询"| GEN
    PREF -.->|"偏好提示词"| GEN
    REC -.->|"ACHIEVED 已投排除"| GEN
    COMP -.->|"最久未探测企业"| GEN
    GEN -->|"Rewrite 注入 task.reason\n载荷写入 task.payload"| RR

    %% 任务认领与执行
    RR -->|"claimTask 出队"| AgentRuntime
    AgentRuntime -.->|"派生"| MainAgent
    AgentRuntime -.->|"派生"| SearchAgent
    AgentRuntime -.->|"派生"| RecommendAgent

    %% 上下文拼装
    RR -.->|"task.reason 驱动 instruction"| CTX
    PREF -.->|"preference"| CTX
    RES -.->|"resume"| CTX
    CTX -->|"getContext / compactContext"| AgentRuntime

    %% 工具与外部调用
    AgentRuntime <-->|"callModel"| ModelPort
    AgentRuntime <-->|"execute"| ToolRegistryPort
    AgentRuntime <-->|"saveCheckpoint / commitTask"| RuntimeStorePort

    %% 记忆回写沉淀
    SearchAgent -->|"exportJobs 批量落库"| JOBS
    SearchAgent -->|"更新探索时间戳"| COMP
    RecommendAgent -->|"push_jobs 写入推荐"| REC
```

### 核心模块

1. **`context.ts` (上下文引擎)**：
   * 专注于模型推理视窗的组装与安全交付（`Context` 类）；
   * 将动态偏好（`Preference`）、激活简历（`Resume`）、执行任务（`Task`）与交互历史（`Message`）收敛为结构化输入；
   * 在 26,000 字符安全预算内执行保真与分级收敛。
2. **`runtime.ts` (运行时中枢)**：
   * 提供基类 `AgentRuntime`，负责底层任务认领、租约维持、检查点落库与恢复；
   * 每次模型交互均通过 `Context.compactContext()` 准备标准消息，实现上下文与运行时解耦；
   * 派生并导出三个独立运行时类：`MainAgent`、`SearchAgent`、`RecommendAgent`。
3. **`tools.ts` (工具网关)**：
   * 负责工具调用的白名单拦截、参数强校验、超时熔断与执行回执（`ToolExecution`）核验。

---

## 核心机制

### 上下文装配

系统采用**“环境事实直出 + 交互历史顺延”**的装配范式，由 `Context` 类（[context.ts](file:///d:/2_program/paochi/packages/agent/src/context.ts)）统一交付模型输入视窗。

#### 拼装拓扑

```text
ContextInput (preference, resume, task, messages, session)
                            │
                            ▼
┌─────────────────────────────────────────────────────────────┐
│ 1. 顶层系统消息 (role: 'system')                              │
│    - instruction: task.reason（核心任务指引与执行边界）        │
│    - task: 任务元数据及结构化载荷 (payload)                  │
│    - currentReferences: 偏好与简历版本快照锚点                │
│    - preference: 最新动态求职偏好提示词 (promptText, ≤10,000字) │
│    - resume: 当前激活的个人经历与技能事实 (content, ≤10,000字) │
│    - session: 会话推进与摘要游标                             │
└─────────────────────────────────────────────────────────────┘
                            │
                            ▼
┌─────────────────────────────────────────────────────────────┐
│ 2. 交互历史消息流 (role: 'user' | 'assistant')                │
│    - messages: 最近 12 条明文对话记录（单条 ≤2,000字）       │
└─────────────────────────────────────────────────────────────┘
                            │
                            ▼
                   compactContext() 保真收敛
                            │
                            ▼
              ModelMessage[] (≤ 26,000 字符标准视窗)
```

#### 设计原理

1. **意图先导置顶（`instruction`）**：
   * 系统指令首行显式承接 `task.reason`；
   * 默认载入通用求职导向：“依据动态求职偏好与客观个人简历推进任务目标。”；
   * 帮助模型在首轮推理即可准确掌握任务上下文、边界条件与已投过滤范围。
2. **环境事实直出**：
   * **偏好直出（`preference`）**：直接下发最新求职意向与规则（如目标岗位、城市偏好、过滤条件）；
   * **简历直出（`resume`）**：直接下发当前激活的客观背景（`isActive = true`，涵盖学历、技能、过往项目）；
   * **零工具开销**：两类数据作为既定事实直接呈现在提示词中，智能体开箱即用，无需消耗模型思考轮次与工具配额反复读取。
3. **版本快照存证（`currentReferences`）**：
   * 随系统消息附带 `{ preferenceId, preferenceVersion, resumeId, resumeVersion, subject }`；
   * 明确界定本轮推理所依据的事实版本，保障多轮交互中引用的稳定与可追溯。
4. **对话语境延续**：
   * 系统消息之后顺次拼接最近 12 条会话明文；
   * 完整保留用户与助手之间的问答上下文与意图演进路径。

#### 安全收敛

当全量装配的内容超出 **26,000 字符** 预算时，`compactContext()` 依照信息价值梯队有序收敛：

1. **对话历史按序出队**：
   * 优先从最早的 `messages` 开始逐条出队，保留离当前最近的上下文问答。
2. **简历内容二分精简**：
   * 当历史消息已精简至极限时，对 `resume.content` 采用二分逼近保留核心高频事实，同时维护外层 JSON 结构合法完整。
3. **偏好提示词保护性保留**：
   * 偏好提示词作为当期决策最高指导原则享有高保留优先级，仅在必要时做末尾微调收敛。
4. **安全边界交付**：
   * 收敛完成后交付紧凑、自洽的 `ModelMessage[]`，保障模型在最佳窗口长度内稳定推理。

---

### 记忆协同

#### 意图注入
* **指令来源**：`Context` 构造时提取 `task.reason` 作为 System Prompt 的核心指导指令（`instruction`）；
* **记忆重写**：`task.reason` 在任务入队前已由调度器完成 Rewrite，完整融合了正向求职意向与负向排除事实，Agent 无需额外发起多跳关联查询即可直接对齐目标。

#### 记忆过滤
* **硬性剔除**：`RecommendAgent` 在执行 `rerank_jobs` 重排评分时，结合 `task.reason` 提取的已投排除名单实施设防：
  * 命中已投递岗位（`status = 'ACHIEVED'`）直接剔除，避免重复推送；
  * 用户的负向偏好（如城市、外包、岗位类型排斥）统一通过 `preferences` 偏好提示词在重排评分中自然降权或过滤，不设单条 `DISLIKE` 黑名单。
* **正向加权**：未投递且匹配度达标的岗位由 `push_jobs` 批量推入 `recommendations` 表（初始状态 `PENDING`）。

#### 游标摘要
* **单调递增**：长对话在检查点中维护 `summaryThrough` 游标，严格保持单调递增（`through > session.summaryThrough`），杜绝回退；
* **断点承接**：`Checkpoint.context` 固化记忆快照状态，崩溃重启后直接从游标处承接后续轮次。

---

### 运行时引擎

#### 实体分工
* **`Task` (任务实体)**：长周期异步调度唯一实体，持有运行状态（`status`）与任务类型（`type`）；
* **`Run` (执行轨迹)**：单次执行尝试的度量快照，记录代次（`generation`）、调用配额开销与异常，**不持有状态机**；
* **`Checkpoint` (检查点)**：崩溃恢复数据底座，维护阶段（`phase`）、模型消息历史与待执行工具（`pendingCalls`）。

#### 状态流转

状态机完全收敛于 `Task` 实体，`Run` 仅作为执行快照记录：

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
    RUNNING --> CANCELLED: 外部取消
```

* **`QUEUED`**：待办就绪，等待调度器认领；
* **`RUNNING`**：已被调度进程持有租约，正在推进执行；
* **`WAITING_INPUT`**：挂起等待用户交互决策；
* **`SUCCEEDED` / `FAILED` / `CANCELLED`**：业务终态，不再接受调度。

#### 协作流转
1. **调度认领**：调度器调用 `claim(taskId)`，原子推进任务至 `RUNNING`，锁定租约并创建本次 `Run` 快照记录；
2. **循环推进**：运行时调用 `run(runId)`，交替驱动模型推理与工具执行，持续更新检查点；
3. **终态提交**：达成目标或失败时调用 `commitTask`，提交 Task 终态，并记录 `Run` 最终度量与结束时间。

#### 检查点恢复

恢复时根据检查点状态机指针 `phase` 精准分流：

| 检查点阶段 | 恢复首要动作 | 恢复约束 |
| :--- | :--- | :--- |
| **`TOOLS`** | 优先执行 `pendingCalls` 中未完成工具 | 强制按 `Task + callId` 匹配 `ToolExecution` 回执，命中直接幂等重放；未命中才实际执行。 |
| **`WAITING_INPUT`** | 读取并合入最新关联的 `Response` 数据 | 重新全量查询画像、岗位、材料最新版本号；版本冲突标记失效。 |
| **`MODEL`** | 验证当前代次与活跃租约 | 确认无阻碍后组装上下文发起大模型调用。 |
| **`DONE`** | 校验最终业务存证 | 验证终态存证完整性，直接流转工作项，不重复调用大模型。 |

#### 智能体矩阵

根据 Issue #6 规则约束，`packages/agent/src/runtime.ts` 导出三个专用智能体实现类，严格按矩阵配置最小工具集：

| 智能体类 | 执行类型 | 调度宿主 | 任务队列 | 装备工具集 | 核心职责 | 后置动作 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`MainAgent`** | `MAIN` | `mainScheduler`<br>(进程 1) | `mainQueue` | `create_task`<br>`get_jobs` | 承接前台交互、意向采集、查阅岗位与企业库 | 通过 `create_task` 追加 `SEARCH_JOB` |
| **`SearchAgent`** | `SEARCH_JOB` | `backgroundScheduler`<br>(进程 2) | `backgroundQueue` | `webSearch`<br>`getJobPage`<br>`exportJobs` | 执行多源搜索、页面解析、岗位批量导出落库 | 执行成功后触发生成 `RECOMMEND_JOB` |
| **`RecommendAgent`** | `RECOMMEND_JOB` | `backgroundScheduler`<br>(进程 2) | `backgroundQueue` | `rerank_jobs`<br>`push_jobs` | 岗位重排评估与候选岗位推送落盘 | 调用 `rerank_jobs` 评估后调用 `push_jobs` 交付 |

#### 主控智能体
* 类名：`MainAgent`，继承 `AgentRuntime`；
* 专职负责与用户交互，采集求职意向与偏好；
* 使用 `get_jobs` 查询本地岗位库或公司目录；
* 使用 `create_task` 动态向队列追加 `SEARCH_JOB` 异步抓取任务。

#### 检索智能体
* 类名：`SearchAgent`，继承 `AgentRuntime`；
* 专职负责在线探索与岗位采集；
* 使用 `webSearch`、`getJobPage`、`exportJobs` 进行多源检索、页面观察、整页批量提取与落库；
* 任务执行成功后由调度器触发后续推荐流程。

#### 推荐智能体
* 类名：`RecommendAgent`，继承 `AgentRuntime`；
* 专职负责将上一轮 `SearchAgent` 采集的岗位与已有岗位库进行重排评估并推送入库；
* 工具协同：
  * 调用 `rerank_jobs` 执行多路召回、规则粗排与大模型精排评估；
  * 调用 `push_jobs` 将达标推荐岗位原子写入 `recommendations` 表；若经评估无达标岗位，以空集正常终结本 Task。

---

### 工具网关

#### 单一映射
每一个向模型暴露的独立工具严格对应且仅调用一个底层独立函数，杜绝隐式分支与多工具串联。

#### 动作契约
1. **`create_task`**：
   * 接收目标类型（如 `SEARCH_JOB`）、意向参数与优先级载荷；
   * 写入任务存储并推入队列，返回创建的 `taskId`。
2. **`rerank_jobs`**：
   * 接收待评估岗位列表、用户偏好与候选来源；
   * 执行匹配度重排，返回候选岗位列表及评分依据。
3. **`push_jobs`**：
   * 接收最终确认的推荐岗位列表与推荐理由；
   * 写入 `recommendations` 持久化表，标记初始状态。

#### 检索流转
`SearchAgent` 遵循“本地拦截 $\rightarrow$ 在线探索 $\rightarrow$ 自动沉淀”闭环：
1. **目录拦截**：指定公司主体时优先在本地目录检索招聘入口，命中后直接 OPEN 访问；
2. **在线探索**：未收录时调用 `webSearch` 检索官方招聘入口；
3. **批量提取**：调用 `getJobPage` 操纵页面提取全量岗位；
4. **导出落库**：调用 `exportJobs` 批量沉淀至岗位存储。

---

## 验收准则

### 运行验收

在系统实现与自动化测试中，Agent 模块必须满足以下 15 项验收准则：

1. **AC-RUNTIME-01 (原子认领与单状态机)**：
   * `claim()` 必须在单事务内完成：选择 `QUEUED` 任务、创建对应 `Run` 快照记录、更新任务为 `RUNNING`、递增 `generation` 并锁定租约；
   * 状态机完全归属于 Task，`Run` 实体仅记录执行度量与上下文，严禁维护独立状态机。
2. **AC-RUNTIME-02 (交互卡即工具调用)**：
   * 大模型发起用户确认必须调用交互工具，由服务层校验落库，文本不可绕过服务直接生成卡片。
3. **AC-RUNTIME-03 (先存待执行工具再调用)**：
   * 接收到模型返回的 `tool_calls` 后，先将模型消息及 `pendingCalls` 写入 `checkpoint(TOOLS)`，再发起执行；
   * 工具执行前必须结合 `Task + callId` 校验 `ToolExecution` 回执，保证崩溃恢复时的幂等重放。
4. **AC-RUNTIME-04 (等待状态一致性提交)**：
   * 进入等待输入状态时，单事务内原子提交三项：`checkpoint(WAITING_INPUT)` + `Task(WAITING_INPUT)` + 释放租约；
   * `Run` 仅更新已发生的模型/工具调用计数度量。
5. **AC-RUNTIME-05 (用户响应由业务服务置回 QUEUED)**：
   * 外部响应通过业务服务校验后写入 Response 并将卡片更新为 ANSWERED；
   * 需继续执行的任务更新为 `QUEUED` 供调度器重新认领，调度器严禁直接认领 `WAITING_INPUT`。
6. **AC-RUNTIME-06 (按 Checkpoint 阶段精准恢复)**：
   * 恢复严格按 Checkpoint Phase 分流：`TOOLS` 补全未完成工具；`WAITING_INPUT` 重新查询业务实体最新版本；`MODEL` 验证代次后调模型；`DONE` 仅校验终态存证。
7. **AC-RUNTIME-07 (代次并发写屏障)**：
   * `generation` 随认领、恢复或取消单调递增，作为写入时的乐观锁屏障，阻止失效代次写入。
8. **AC-RUNTIME-08 (配额预算硬性约束)**：
   * 单个 Run 硬性配额上限为 5 次 ModelCall、8 次 ToolCall，单次超时 90 秒；
   * 预算耗尽但未完成时，任务必须置回 `QUEUED` 进入下一轮重排，严禁标记为成功。
9. **AC-RUNTIME-09 (双层消息职责分离)**：
   * `ModelMessage` 专属于 Checkpoint 运行态，系统无独立 ModelMessage 仓储；
   * 持久化业务 `Message` 由应用服务与仓储管理，Agent 运行时不承担其存储责任。
10. **AC-RUNTIME-10 (运行时与调度器解耦)**：
    * `AgentRuntime` 为纯被动执行中枢，不包含常驻循环、Timer 或后台轮询；
    * 调度器单向调用 `claim()` / `run()` 驱动任务，Agent 对调度宿主零感知。
11. **AC-RUNTIME-11 (基础设施纯抽象依赖)**：
    * Agent 模块严禁直接引用底层技术库，读写通过 `RuntimeStorePort`、`ModelPort`、`ToolRegistryPort` 抽象驱动。
12. **AC-RUNTIME-12 (智能体矩阵实现导出)**：
    * `packages/agent/src/runtime.ts` 必须独立导出 `MainAgent`、`SearchAgent`、`RecommendAgent` 三个实现类；
    * 各类分别严格绑定矩阵规划的最小工具集，严禁跨职责工具交叉污染。
13. **AC-RUNTIME-13 (上下文装配确定性淘汰)**：
    * 上下文数据块整体严格受控在 26,000 字符内，超限时按整条记录有序淘汰，保持 JSON 结构完整。
14. **AC-RUNTIME-14 (工具强超时熔断)**：
    * 每个工具调用施加基于 `AbortSignal` 的强超时保护（读写 5,000ms，外部源 15,000ms），超时安全映射为可重试错误。
15. **AC-RUNTIME-15 (推荐流转闭环)**：
    * `RecommendAgent` 结合用户偏好完成 `rerank_jobs` 重排评估并调用 `push_jobs` 交付；若无达标岗位，以空推荐集安全终结任务。

---

## 演进规划

以下特性暂不纳入当前规范与实现：
* **编排剧本**：未来求职全链路扩展至长流水线时，引入专职编排剧本；
* **长期记忆**：未来引入独立记忆管理器，通过定期滚动摘要沉淀低成本长期记忆。
