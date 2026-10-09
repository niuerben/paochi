# 求职个人 Agent (Paochi) 项目设计与研发计划

本项目定位为一个可由求职者**独立本地部署、自主运行的智能求职协同 Agent**。系统基于真实的岗位数据（JD）与个人职业画像，实现机会智能匹配评估、材料自动定制草稿、投递全生命周期跟进与决策支持。

---

## 一、 系统架构与分层设计

### 1. 顶层规范依赖链条与变更向上传导原则

整个系统的研发与演进遵循严格的**自顶向下设计、自底向上追溯**工程规范链条：
$$\text{项目计划 (Plan)} \stackrel{\text{派生}}{\longrightarrow} \text{总规范 (spec.md)} \stackrel{\text{拆解}}{\longrightarrow} \text{分模块规范 (spec\_*.md)} \stackrel{\text{固化}}{\longrightarrow} \text{代码契约 (contracts)} \stackrel{\text{落地}}{\longrightarrow} \text{领域与实现代码}$$

> [!IMPORTANT] **节点变更向父节点层层同步原则（Upward Synchronization Invariant）**
> * **规范自顶向下约束**：契约（`contracts`）严格依赖分模块规范（`spec_*.md`），分模块规范严格依赖总规范（`spec.md`），总规范由根节点《项目计划》统揽；
> * **变更自底向上同步**：当由于具体编码、工具调试或外部驱动导致底层契约或实现节点发生结构与语义变动时，**必须逆向向上层父节点层层同步修改，直至根节点（项目计划）**：
>   $$\text{实现/契约变更} \Longrightarrow \text{分模块规范 (spec\_*.md)} \Longrightarrow \text{总规范 (spec.md)} \Longrightarrow \text{项目计划 (Plan)}$$
> * **严格禁止单边漂移**：严禁在未同步更新父节点规范的情况下私自修改下层契约或代码，确保文档与真实代码的 100% 孪生一致。

### 2. 运行时单向依赖链条

代码工程层面采用 **pnpm monorepo + DDD（领域驱动设计）** 架构，严格遵循单向依赖原则：
$$\text{契约 (Contracts)} \longrightarrow \text{领域 (Domain)} \longrightarrow \text{用例编排 (Application)} \longrightarrow \text{智能体 (Agent)} \big/ \text{基础设施 (Infrastructure)} \longrightarrow \text{端应用 (Apps)}$$

### 3. 物理目录与模块职责

```text
paochi/
├── apps/                                 # 独立可运行的宿主与端应用
│   ├── server/                           # 后端常驻服务与调度核心
│   │   ├── src/
│   │   │   ├── bootstrap/                # 进程启动、单实例锁(Lockfile)、环境配置与日志轮转
│   │   │   ├── http/                     # Hono 路由、请求参数严格校验、SSE 事件流推送
│   │   │   └── scheduler/                # 机会定时抓取、任务领取、心跳续租与异常恢复触发
│   │   └── test/                         # HTTP 接口契约、流式推送与调度周期测试
│   │
│   ├── desktop/                          # Electron 跨平台桌面宿主外壳
│   │   ├── src/
│   │   │   ├── main/                     # 主进程管理、后端 Server 子进程守护、系统托盘、安全弹窗
│   │   │   └── preload/                  # 上下文隔离的受限 IPC 桥接（本地文件读写、安全打开网页）
│   │   └── test/                         # 桌面进程生命周期与 IPC 消息契约测试
│   │
│   └── web/                              # React 前端渲染主界面
│       ├── src/
│       │   ├── shell/                    # 应用外壳布局、全局导航与执行状态看板
│       │   ├── cards/                    # 决策卡片容器、用户反馈与确认面板
│       │   ├── components/               # 基础通用控件（弹窗、徽标、表单项）
│       │   └── platform/                 # Web 与 Desktop 跨端平台能力适配器
│       └── test/                         # 界面组件渲染与状态驱动测试
│
├── packages/                             # 共享核心领域与系统级基础包
│   ├── contracts/                        # [层0: 契约层] 纯 Schema、DTO 与通信规范 (5大主题目录分层)
│   │   ├── src/
│   │   │   ├── foundations/              # 1. 基础规范 (标量、安全策略、实体注册表)
│   │   │   │   ├── common.ts             # UUID、时间戳、基础 Command 结构、Scope 枚举
│   │   │   │   ├── policies.ts           # [P0] 操作权限边界、动作审查与合规策略
│   │   │   │   └── registry.ts           # 全局实体注册表 (schemas / EntityKind 统一映射)
│   │   │   ├── career/                   # 2. Career Domain (求职业务实体与材料规范)
│   │   │   │   ├── index.ts              # [P1] 纯求职业务实体模型 (Profile, Job, Opportunity, Preparation, Offer)
│   │   │   │   ├── materials.ts          # [P3] 针对性定制简历/求职信材料版本、差异比对与批处理
│   │   │   │   └── sources.ts            # [P6] 外部招聘源（Greenhouse等）安全链接与抓取契约
│   │   │   ├── agent/                    # 3. Agent System (智能体运行时与工具协议)
│   │   │   │   ├── index.ts              # [P1] Agent 运行态 (Session, Task, Run, Checkpoint)
│   │   │   │   └── tools.ts              # [P4] 开放给大模型的 Function Call 工具参数协议 (toolSpecs)
│   │   │   ├── automation/               # 4. Automation & Interaction (网页自动化与交互)
│   │   │   │   ├── form.ts               # [P2] 自动化表单快照、预检 (Revalidation) 与回读核验 (Verification)
│   │   │   │   └── interaction.ts        # [P5] 人机协同决策卡片、人工接管与审批意图定义
│   │   │   ├── system/                   # 5. System & Transport (系统服务、持久化消息与网络传输)
│   │   │   │   ├── messages.ts           # [P1] 业务持久化消息 DTO (Message: 用于会话记录与界面展示)
│   │   │   │   ├── events.ts             # [P7] 系统通知规则、触发器与领域事件流定义
│   │   │   │   └── api.ts                # [P7] HTTP 路由请求/响应结构体与激活状态映射
│   │   │   ├── domain.ts                 # 向后兼容转发出口 (统一 re-export career + agent + registry)
│   │   │   └── index.ts                  # 统一 Barrel Export 导出入口
│   │   └── test/                         # 契约严格性与 Schema 边界单元测试 (原根目录 tests/contracts/)
│   │
│   ├── domain/                           # [层1: 领域层] 纯粹业务规则与状态机 (零外部IO依赖)
│   │   ├── src/
│   │   │   ├── profile/                  # 职业画像事实（Fact）、偏好与硬性约束判定规则
│   │   │   ├── opportunity/              # 机会匹配度多维评分、状态转移（DISCOVERED➔PREPARING➔ARCHIVED）
│   │   │   ├── preparation/              # 投递前置准备任务拆解与物料版本流转
│   │   │   ├── offer/                    # 录取意向与条件解析（薪资、工作制、截止期决策模型）
│   │   │   └── notification/             # 免打扰时区核算与通知降噪优先级规则
│   │   └── test/                         # 状态机与业务规则领域单测 (毫秒级内存执行)
│   │
│   ├── application/                      # [层2: 用例层] 业务用例服务编排与抽象端口 (Ports)
│   │   ├── src/
│   │   │   ├── services/                 # 核心用例服务 (CareerService, AgentToolService, NotificationService)
│   │   │   └── ports/                    # 依赖倒置端口 (StorePort 存储接口, ModelPort 模型接口, SourcePort 爬取接口)
│   │   └── test/                         # 用例编排逻辑与事务边界测试
│   │
│   ├── agent/                            # [层3: 智能体] 专属 Agent 执行引擎与业务工作流
│   │   ├── src/
│   │   │   ├── runtime/                  # Run 调度循环、硬性配额熔断、检查点 (Checkpoint) 生成
│   │   │   ├── workflows/                # 机会扫描 (`scan-opportunities`) 与投递 (`prepare-and-apply`) 流水线
│   │   │   ├── context/                  # 上下文装配、动态裁剪与版本快照生成
│   │   │   ├── memory/                   # 短期对话与多层记忆检索管理
│   │   │   └── tools/                    # 工具权限分发网关、超时熔断与执行回执持久化
│   │   └── test/                         # 运行循环、中断重试与检查点恢复测试 (原 tests/recovery/)
│   │
│   ├── infrastructure/                   # [层3: 基础设施] 外部依赖的具体技术适配器 (Adapters)
│   │   ├── src/
│   │   │   ├── sqlite/                   # SQLite 数据库仓储实现、短事务控制与一致性快照备份
│   │   │   ├── model/                    # TanStack AI / 大模型协议封装与调用重试适配
│   │   │   ├── browser/                  # Playwright 网页填报引擎、验证码检测与全量字段真实值回读
│   │   │   └── sources/                  # 招聘渠道抓取器 (Greenhouse API 适配与文本清洗)
│   │   └── test/                         # 数据库读写、外设适配与浏览器驱动单测 (原 tests/browser/)
│   │
│   └── sdk/                              # 前后端通信客户端 (基于 Schema 的类型安全 Client)
│       ├── src/                          # API 请求封装、SSE 数据同步与执行订阅
│       └── test/                         # SDK 客户端接口测试
│
├── tests/                                # 全局系统级测试 (仅保留不可分割的跨进程测试)
│   ├── architecture/                     # 架构规约测试 (利用 dependency-cruiser 严格保护单向依赖)
│   └── e2e/                              # 真实全链路端到端测试 (串联 Browser + Server + DB)
│
└── docs/                                 # 规范设计与实施文档 (全部需求文档统一归档)
```

### 2. 核心技术栈
* **语言与运行环境**：TypeScript (Strict 模式), Node.js (>=24)
* **API 与状态流**：Hono + SSE (Server-Sent Events)
* **数据校验与契约**：Zod
* **数据持久化**：SQLite (WAL 模式，单写多读短事务)
* **大模型集成**：TanStack AI
* **网页自动化与填报**：Playwright
* **测试框架**：Vitest (全模块 Workspace 统一调度)

---

## 二、 核心业务工作流 (Human-Centric Workflows)

系统重塑了传统僵化的线性流程，以**“消除盲盒决策、默认静默极简、投递完成即减负、后续跟进异步化”**为核心原则：

```mermaid
flowchart TD
    subgraph WF1["1. 机会扫描与准备度评估 (scan-opportunities)"]
        A1[外部来源 / 手动录入 JD] --> A2[岗位解析与内容验真]
        A2 --> A3[比对求职者画像与有效证据]
        A3 --> A4[多维匹配度评估 & 生成定制简历草稿预览]
        A4 --> A5{求职者判断}
    end

    A5 -->|不匹配/不感兴趣| Close[归档 / 标记 DISLIKE]
    A5 -->|稍后决定| Later[保留准备度草稿 / LATER]

    subgraph WF2["2. 意向分级与智能填报 (prepare-and-apply)"]
        A5 -->|确认投递| ModeChoice[模式分流]
        ModeChoice -->|海投速填档| SilentFill[静默自动匹配填报]
        ModeChoice -->|精修打磨档| ManualTune[人工微调针对性简历/求职信]
        ManualTune --> SilentFill

        SilentFill --> Guard{仅当遇到例外时打扰}
        Guard -->|缺失必要个人事实 / 遇验证码| HumanHelp[唤醒人工一次性补全/接管]
        Guard -->|常规字段校验完全合格| AutoSubmit[执行网页写入与真实值回读核验]
        HumanHelp --> AutoSubmit

        AutoSubmit --> FinalReceipt[生成提交存证与快照 ➔ 投递流程立即闭环]
    end

    subgraph WF3["3. 异步进展驱动 (asynchronous-followup)"]
        FinalReceipt -.->|数天后收到邮件或手动触发| EventIn[录入笔试/面试进展 / 录入 Offer]
        EventIn --> DecisionEval[Offer 条件结构化比对与决策分析]
    end
```

### 1. 机会扫描与就绪评估流 (`scan-opportunities`)
* **JD 解析与指纹去重**：支持 Greenhouse 等外部招聘源定时轮询与用户手动粘贴录入。自动完成字段清洗与去重（URL 精确匹配或基于核心内容的数字指纹）。
* **匹配评估与草稿预览前置**：在用户做出投递决策前，Agent 即基于求职者画像的事实证据完成匹配度打分，并**预先生成定制简历的亮点预览与差距提示（Gap Analysis）**。用户在“知晓自己能投出什么样的简历”后再做决策，消除“盲盒投递”带来的心理负担。

### 2. 意向分级与智能填报流 (`prepare-and-apply`)
* **意向度分流（Tiered Strategy）**：
  * **海投速填档（Quick Apply）**：直接沿用最佳匹配材料，全流程无人值守极速推进。
  * **精修打磨档（Deep Tailoring）**：针对核心意向岗位，允许求职者对定制履历、重点表述进行微调后再触发自动化。
* **静默自动填报与“仅例外打扰”机制**：
  * 对 90% 的标准化字段（个人信息、过往履历、受教育背景、社交主页）执行静默自动映射与填报。
  * 摒弃传统的“多轮预检、每批确认”反人类设计，**仅在遇到真正阻碍**（如遇到必须填写的开放式论述题 Essay、无法推导的特定事实缺项、反爬验证码）时，才发出单次明确的人工介入请求。
* **回读核验与即时闭环**：
  * 自动化填报后，通过 Playwright 驱动实际页面全量字段回读核验（Verification），杜绝错填。
  * 提交成功后**立即生成包含时间戳与快照截图的提交存证（Receipt）并归档**，投递任务直接标记为 `APPLIED` 完成，不再要求用户立即规划后续环节，心理负担当场清零。

### 3. 异步进展跟进流 (`asynchronous-followup`)
* **事件驱动而非状态强占**：投递完成后的记录进入休眠归档态，不产生冗余的待办任务阻塞看板。
* **进展与 Offer 决策支持**：当收到招聘方后续邮件或用户手动触发时激活，结构化记录笔试/面试面经，并在收到 Offer 时自动提取薪资、工作制、福利待遇等关键条件，进行多维度对比与截止期提醒。

---

## 三、 Agent 执行机制与容错设计

```mermaid
flowchart TD
    Trigger["定时触发 / 状态变更 / 用户指令"] --> WorkItem["生成 WorkItem (去重)"]
    WorkItem --> Lease["调度器领取 (加租约锁)"]
    
    subgraph RunLoop["Agent 执行循环 (Run)"]
        Context["装配上下文: 目标/画像/证据/记忆"] --> Model["调用大模型 (ModelCall)"]
        Model --> Check{"决策分支"}
        Check -->|"调用工具"| ExecTool["执行工具并持久化回执"]
        ExecTool --> Context
        Check -->|"等待外部确认"| Pause["保存 Checkpoint 并挂起 Run"]
        Check -->|"执行完毕"| Done["保存最终业务状态"]
    end
    
    Lease --> Context
```

### 1. 执行边界与资源配额
* **执行单元层级**：`Session`（上下文会话）➔ `WorkItem`（待办任务）➔ `Run`（单次调度执行）➔ `Step`（具体模型/工具步骤）。
* **硬性防失控配额**：
  * 单个 Run 最多允许 **5 次 ModelCall**、**8 次 ToolCall**，单次超时上限 **90 秒**。
  * 系统级并发限制：同一时刻全局最多执行 **2 个活跃 Run**。

### 2. 状态检查点与崩溃恢复机制 (Checkpoint & Recovery)
* **检查点机制**：每个步骤的输入、模型回复、工具执行回执（ToolExecution）均实时写入 SQLite。
* **租约管理 (Lease)**：任务领取设置 30 秒分布式租约，执行中每 10 秒自动续租；若服务意外重启或进程闪退，超期租约将被重新捕获。
* **幂等重放**：恢复执行时，直接读取持久化的工具回执与上下文快照继续往下走，绝不重复触发具有外部副作用的写操作。

---

## 四、 数据架构与契约规范

### 1. 契约至上 (Contract-Driven)
* 所有内部通信、前后端交互、大模型工具传参均以 `@paochi/contracts` 中的 Zod Schema 为唯一事实标准。
* 所有写操作命令强制携带 `operationId`（幂等控制）与 `expectedVersion`（乐观并发控制）。

### 2. 核心持久化实体
| 实体类别 | 核心数据模型 | 职责描述 |
| :--- | :--- | :--- |
| **智能体运行态** | `WorkItem`, `Run`, `Step`, `Checkpoint`, `ToolExecution` | 支撑 Agent 执行循环、中断恢复与 Token 消耗审计 |
| **核心业务** | `Profile`, `Evidence`, `Job`, `Opportunity`, `Feedback` | 支撑求职画像、岗位库与匹配推荐模型 |
| **投递与产物** | `Task`, `Artifact`, `Application`, `Offer` | 支撑定制材料版本、填报快照与投递结果追踪 |
| **系统与调度** | `TriggerRule`, `Notification`, `Delivery`, `DomainEvent` | 支撑定时抓取、通知下发与本地事件溯源 |

---

## 五、 实施计划与交付里程碑

* **阶段 1：核心契约与数据模型完备化**
  * 固化全部 Zod Schema，完成数据持久化 Repository 映射与单元测试。
* **阶段 2：Agent 执行引擎与恢复机制落地**
  * 打通 Run/Step 调度循环，完成 Checkpoint 状态回滚与租约恢复单测。
* **阶段 3：机会发现工作流贯通**
  * 实现外部 JD 抓取/解析、画像匹配打分、差距分析逻辑。
* **阶段 4：材料定制与自动化填报核验贯通**
  * 实现简历定制生成、表单快照映射、Playwright 网页填报与回读核验。
* **阶段 5：全链路集成与交付验证**
  * 跑通端到端集成测试，完成跨平台编译与数据备份恢复演练。
