# 测试规范说明书 (Test Specification)

本文档规范系统内各模块的自动化测试准则，测试设计严格遵循**契约驱动（Contract-First）**、**零私造别名（Zero-Alias）**与**单主题测试用例（Single Responsibility Test Cases）**原则。

---

## 1. 测试核心原则 (Testing Core Principles)

1. **严格基于契约（Strict Contract Alignment）**：
   * 所有测试输入数据（Fixture）必须通过 `@paochi/contracts` 官方导出的 Zod Schema 进行 `parse` 验证；
   * 严禁在测试文件中手写未定义或私造的数据类型（如私自手写匿名对象、伪造 `interface` 等）。
2. **零类型强转（No Type Casting Bypasses）**：
   * 测试代码中严禁使用 `as unknown as ...` 或 `any` 进行掩耳盗铃式的类型断言；
   * 测试桩与 Mock 必须完全遵守官方导出的结构规范。
3. **单用例单主题（Single Responsibility per `it` Block）**：
   * 每个 `it(...)` 测试用例只聚焦单一行为与单一验收点；
   * 杜绝使用“与”字将多项不同职责的断言揉杂在同一个测试用例中。
4. **一模块一单测原则（One Module, One Unit Test File）**：
   * 每一个源文件模块（如 `packages/infrastructure/src/browser.ts`）严格对应且仅对应一个单元测试文件（如 `packages/infrastructure/test/browser.test.ts`）；
   * 严禁为一个实现模块按内部函数或特性任意拆分多个零散的单测文件（例如严禁拆出 `export.test.ts`）。该模块所承载的所有导出函数与类（如 `getJobPage`、`exportJobs`）的单元测试必须内聚收敛在同一个单测文件中，严格保持 `src/<module>.ts` 与 `test/<module>.test.ts` 的 1:1 镜像关系。
5. **测试超前于源码与依赖容缺原则（Test-Driven Interface Boundary）**：
   * 测试作为系统行为与组件契约的最高验收标准，严格先于源码实现编写；
   * 在测试编写与集成设计阶段，若测试用例中引用了源码尚未实现的类、方法、工厂函数或模块（例如测试中直接实例化 `new SearchAgent(...)`），**此类源码依赖缺失或静态类型未就绪不视作测试设计本身的报错**；
   * 测试用例本身即为最硬性的交付验收规格（Spec），源码实现团队必须补齐依赖并使测试 100% 跑通，方视为交付通过。
6. **逆向设防与对抗性测试原则（Adversarial & Fault-Inducing Testing - "卡住才是喜报"）**：
   * **核心哲学**：测试的目标是在满足应用需求、符合工程实际的前提下，**尽可能让源代码不通过测试**。卡住才是喜报，全量通过是悲报！
   * **严禁温室测试（No Flattering Tests）**：严禁编写迎合当前缺陷实现的“讨好型单测”或温室假用例（例如用原生 JS 简单监听来伪装 React/Vue 受控组件，或用宽松断言放任无进展死循环）；
   * **工程实际保真与红灯先验**：测试用例必须真实还原恶劣工程现场（如受控组件状态脱节、同名元素盲选、动作零进展死循环等）。测试必须具备足够的杀伤力先让有缺陷的源码红灯报错，推动源码实现真正的健壮防护，测试转绿才有真实工程价值。

---

## 2. Agent 模块测试套件矩阵 (Agent Test Suite Matrix)

### 2.1 上下文装配与保真测试集 (`packages/agent/test/context.test.ts`)

本套件严格对齐 `docs/spec_agent.md` 中的 **AC-RUNTIME-13** 验收准则，测试入口类必须唯一命名为 **`Context`**（实现契约 `interface Context`，包含构造签名 `new (input: ContextInput): Context`、`getContext(): ModelMessage[]` 与 `compactContext(): ModelMessage[]`，严禁出现 `buildContext` 或 `ContextBuilder` 等别名），覆盖大模型上下文装配时的硬性边界防护：

| 用例编号 | 测试名称 | 被测规则与断言目标 | 契约对齐依据 |
| :--- | :--- | :--- | :--- |
| **TC-01** | 超限整条淘汰 | 调用 `compactContext()` 时，当总长度超出 26,000 字符硬性上限时，按优先级从最旧的证据开始整条移除，直至 $\le 26,000$ 字符，且确保产出的 `ModelMessage[]` 序列化结构合法完整。 | AC-RUNTIME-13<br>`ModelMessage.content` |
| **TC-02** | 撤销证据硬隔离 | 数据库中软标记为 `revoked: true`（已失效/废弃）的证据，在组装上下文时必须被物理过滤，绝对不能进入送给大模型的消息列表中，从根源杜绝幻觉。 | `evidenceSchema.revoked`<br>AC-RUNTIME-13 |
| **TC-03** | 对话保护固定窗口 | 历史对话记录只保留最新的 12 条明文历史进入保护窗口（`messages.slice(-12)`），超出 12 条的更早对话不进入该窗口。 | AC-RUNTIME-13<br>AC-RUNTIME-15 |
| **TC-04** | 会话摘要游标单调递增 | 压缩历史会话记录时，`summaryThrough` 游标必须严格单调递增（`through > session.summaryThrough`），禁止向后倒退或覆盖截取，防止重复压缩或历史丢失。 | `sessionSchema.summaryThrough`<br>AC-RUNTIME-15 |
| **TC-05** | 实体版本只读防篡改 | 上下文中的实体版本号（如 `profile.version`）仅作为只读快照供模型理解，大模型无权自增伪造版本号，外部业务写入时由乐观锁按数据库真实最新版本校验。 | `common.subject`<br>AC-RUNTIME-16 |

### 2.2 运行时执行中枢测试集 (`packages/agent/test/runtime.test.ts`)

本套件严格对齐 `docs/spec_agent.md` 中的 **AC-RUNTIME-01 至 AC-RUNTIME-08** 验收准则，测试入口类必须唯一命名为 **`AgentRuntime`**（对外接口为 `claim`、`run`、`resume`，严禁私造别名），基于官方导出的端口协议（`RuntimeStorePort`、`ModelPort`、`ToolRegistryPort`）进行纯内存高保真断言：

| 用例编号 | 测试名称 | 被测规则与断言目标 | 契约对齐依据 |
| :--- | :--- | :--- | :--- |
| **TC-01** | 原子认领与创建 Run | `claim` 必须在单事务内原子认领 `QUEUED` 任务，生成关联 `Run`，任务与 Run 的 `generation` 单调递增且一致，锁定 30 秒租约。 | AC-RUNTIME-01<br>`taskSchema`, `runSchema` |
| **TC-02** | 先写检查点再执行工具 | `run` 收到大模型工具调用指令时，必须先将 `phase: 'TOOLS'` 及 `pendingCalls` 落盘 Checkpoint，即便工具崩溃也能保持恢复现场完整。 | AC-RUNTIME-03<br>`checkpointSchema.pendingCalls` |
| **TC-03** | 工具执行回执幂等重放 | `run` 执行工具前通过存储接口查验已存在回执（`ToolExecution`），命中时直接复用结果且绝不重复调用底层工具实现。 | AC-RUNTIME-03<br>`toolExecutionSchema` |
| **TC-04** | 等待输入状态一致性提交 | 遇到人机交互阻断卡片时，在单事务内原子提交四项：`checkpoint(WAITING_INPUT)` + `Task/Run(WAITING_INPUT)` + 释放租约（`leaseUntil` 置空，通过 `commitTask` 同事务提交）。 | AC-RUNTIME-04<br>`checkpointSchema.phase` |
| **TC-05** | 按 Checkpoint 阶段精准恢复 | `resume` 恢复执行时按 Phase 精准分流；若检查点已到达 `DONE` 终态，仅校验结果，**绝不重复调用大模型**。 | AC-RUNTIME-06<br>`checkpointSchema.phase` |
| **TC-06** | 代次并发写屏障 | `run` 遭遇代次冲突（当前 Run 的 generation 滞后于数据库任务最新 generation）时，触发写屏障阻断执行，防止过期写入。 | AC-RUNTIME-07<br>`taskSchema.generation` |
| **TC-07** | 预算边界与熔断重排 | 边界值测试：按 `runtimePolicy` 预算硬上限（5 次模型调用、8 次工具调用）推进，超限一次立刻熔断置回 `QUEUED` 并释放租约，Run 状态置为 `INTERRUPTED`。 | AC-RUNTIME-08<br>`taskSchema.status` |
| **TC-08** | 配额策略按需覆盖 | 实例化 `AgentRuntime` 时支持通过 `deps.runtimePolicy` 覆盖最大模型调用数、默认租约时长等策略，未覆盖的字段保持默认基线。 | `runtimePolicy`<br>`AgentRuntimeDependencies` |
| **TC-SEARCH-01** | 核心架构分层守卫：运行时与上下文解耦 | 断言 `packages/agent/src/{runtime.ts,context.ts}` 源码严禁出现任何跨模块深层相对路径（如 `infrastructure`），守护通用内核纯计算边界。允许具体工具集合 (`tools.ts`) 与基础设施适配解耦对齐。 | `docs/spec_contracts.md`<br>规则 2 |
| **TC-SEARCH-02** | SearchAgent 工具自包含开箱规范 | 断言当调用方未显式注入 `tools` 时，`SearchAgent` 内部必须自主装配并注册默认完整搜索工具集（`webSearch`、`getJobPage`、`exportJobs`），实现零样板开箱即用。 | `SearchAgent`<br>`ToolRegistryPort` |
| **TC-SEARCH-03** | 搜索完成终态判定 | 当大模型发起 `exportJobs` 调用且底层存储存在对应执行回执（`status === 'SUCCESS'` 且导出行数 `count > 0`）时，`SearchAgent` 判定业务目标达成并提交终态。 | `exportJobsOutputSchema`<br>`SearchAgent.isTaskComplete` |

### 2.3 浏览器交互工具契约测试集 (`packages/contracts/test/browser-tools.test.ts`)

针对 `browserToolSpecs.getJobPage` 的静态契约、入参鉴别与回执格式进行确定性校验：

| 用例编号 | 测试名称 | 被测规则与断言目标 | 契约对齐依据 |
| :--- | :--- | :--- | :--- |
| **TC-TOOL-01** | 元信息与激活策略 | 断言工具描述精准包含五大原子动作，`write: true` 且激活策略对齐 `ALWAYS_AVAILABLE`。 | `browserToolSpecs.getJobPage` |
| **TC-TOOL-02** | 五类动作入参设防 | 逐一验证 `OPEN`（URL校验）、`OBSERVE`（`pageRef`校验）、`CLICK`/`FILL`/`SET_CHECKED`（`elementRef`与参数强类型）边界。 | `getJobPageInputSchema` |
| **TC-TOOL-03** | 语义快照与异常分支 | 验证 `SUCCESS`（语义元素与文本摘要）及 `NEED_TAKEOVER`/`TIMED_OUT`/`FAILED` 鉴别联合分支。 | `getJobPageOutputSchema` |
| **TC-TOOL-04** | 工具回执包装兼容性 | 验证 `browserToolResultSchema` 能同时承接正常页面快照出参和系统级标准工具失败对象（`toolFailureSchema`）。 | `browserToolResultSchema` |

### 2.4 岗位数据导出契约测试集 (`packages/contracts/test/browser-tools.test.ts`)

针对 `exportJobsInputSchema` 与 `exportJobsOutputSchema` 的静态设防与回执结构进行确定性校验：

| 用例编号 | 测试名称 | 被测规则与断言目标 | 契约对齐依据 |
| :--- | :--- | :--- | :--- |
| **TC-EXP-CONTRACT-01** | 入参设防与默认格式填充 | 验证 `exportJobsInputSchema`：`format` 缺省自动填补为 `'csv'`，支持显式 `'json'`，限制 `fileName` 最大 255 字符，严格拦截缺少 `platformJobId` 的非法数据。 | `exportJobsInputSchema` |
| **TC-EXP-CONTRACT-02** | 出参可辨识联合设防 | 验证 `exportJobsOutputSchema`：`SUCCESS` 分支必须包含 `filePath`、`fileName`、`format` 与 `count`，`FAILED` 分支必须包含非空 `error`。 | `exportJobsOutputSchema` |
| **TC-EXP-CONTRACT-03** | 工具元信息完备与单函数对齐 | 断言 `browserToolSpecs.exportJobs` 描述准确、`write: true`、严格对齐底层单一执行函数入参出参，并能通过 `browserToolResultSchema` 包装。 | `browserToolSpecs.exportJobs`<br>`browserToolResultSchema` |

### 2.5 网页搜索引擎检索契约测试集 (`packages/contracts/test/browser-tools.test.ts`)

针对 `webSearchInputSchema` 与 `webSearchOutputSchema` 的静态设防与回执结构进行确定性校验：

| 用例编号 | 测试名称 | 被测规则与断言目标 | 契约对齐依据 |
| :--- | :--- | :--- | :--- |
| **TC-SEARCH-CONTRACT-01** | 检索入参设防与默认条数填充 | 验证 `webSearchInputSchema`：`limit` 缺省自动填充为 10，支持显式 1~50，严格拦截空字符串 query 与越界 limit。 | `webSearchInputSchema` |
| **TC-SEARCH-CONTRACT-02** | 出参可辨识联合分支与链接安全 | 验证 `webSearchOutputSchema`：`SUCCESS` 分支包含结果数组且 URL 强制 HTTPS，同时支持 `NEED_TAKEOVER`/`TIMED_OUT`/`FAILED` 异常分支。 | `webSearchOutputSchema` |
| **TC-SEARCH-CONTRACT-03** | 工具元信息完备与只读单函数对齐 | 断言 `browserToolSpecs.webSearch` 描述准确、`write: false`（只读查询）、严格对齐底层单一执行函数入参出参，并能通过 `browserToolResultSchema` 包装。 | `browserToolSpecs.webSearch`<br>`browserToolResultSchema` |
| **TC-SEARCH-CONTRACT-04** | 检索领域参数设防默认解析 | 验证 `webSearchInputSchema`：支持目标域名白名单 `siteDomains`（上限20）、中介过滤 `excludeAggregators`、大厅类型 `portalType`（general/job_hub/internship）设防与默认值。 | `webSearchInputSchema` |
| **TC-SEARCH-CONTRACT-05** | 领域结果元数据向前兼容 | 验证 `webSearchResultItemSchema`：支持携带可选的 `domainMatch` 与 `isJobHub` 领域标记，兼容原有基础检索结果。 | `webSearchResultItemSchema` |

### 2.6 真实大模型 Agent 运行时实弹冒烟测试集 (`packages/agent/test/smoke/`)

### 2.7 真实基线

根据生产环境实地验证与截图取证，四大核心企业岗位采集设立如下强制基准线：

| 企业名称 | 真实大厅地址 | 核心机制要求 | 预期岗位基准 |
| :--- | :--- | :--- | :--- |
| **小米** | `https://xiaomi.jobs.f.mioffice.cn/internship/` | 锁定飞书招聘实习门户，识别 `/internship/` 顶级权重，规避仅 7 岗的 `hr.xiaomi.com` | $\ge 500$ 岗位 (实测 566 岗) |
| **百度** | `https://talent.baidu.com/jobs/list` | 识别左侧【实习生招聘】面板并主动激活【日常实习项目】单选，防范未筛选抽取 | $\ge 500$ 岗位 (实测 525 岗) |
| **腾讯** | `https://join.qq.com/post.html?query=p_104` | 惩罚抑制 11 岗的 `land.html`，绑定 `post.html`，识别 Element UI `.btn-next` 翻页器 | $\ge 70$ 岗位 (8 页列表) |

---

独立于日常离线测试，专门用于在真实外网与真实大模型环境下验证 `SearchAgent` 的自主探索、工具调度与岗位抽取交付：

| 用例编号 | 测试名称 | 被测规则与断言目标 | 契约对齐依据 | 执行方式 |
| :--- | :--- | :--- | :--- | :--- |
| **SMOKE-AGENT-VIVO-01** | vivo 校园招聘真实大模型端到端搜索与 CSV 导出 | 遵循全依赖注入（Option A），测试端自行实现并注入轻量 `InMemoryRuntimeStore`（实现契约 `RuntimeStorePort`），向被测类 `SearchAgent`（位于 `packages/agent/src/runtime.ts`）严格按 `AgentRuntimeDependencies` 显式注入存储端口（`store: RuntimeStorePort`）与大模型端口（`model: ModelPort`，基于 `.env` 配置真实连接，一律使用 `TEST_MODEL_API_KEY`, `TEST_MODEL_BASE_URL`, `TEST_MODEL_NAME`, `TEST_MODEL_PROTOCOL`），严禁向 Agent 层泄漏底层浏览器等具体外设。由 `SearchAgent` 自主驱动工具循环访问 vivo 招聘官网（`https://hr-campus.vivo.com/`）探索并提取校招岗位，最终将岗位表格写入 `packages/agent/test/smoke/dev_result/vivo.csv`；严格断言 CSV 文件存在、包含 UTF-8 BOM/标准表头且数据行 $\ge 1$ 条有效岗位数据，同时核验底层 Store 中的任务实体与状态被完整持久化。 | `RuntimeStorePort`<br>`browserToolSpecs.getJobPage`<br>`exportJobs`<br>`SearchAgent` | 独立运行：<br>`pnpm test:smoke` |
| **SMOKE-AGENT-TECH20-01** | 20 家科技公司实习多源检索与独立 CSV 表格导出 (`tech20-live.smoke.test.ts`) | 测试端不依赖注入工具（仅注入 store 与 model），由 `SearchAgent` 自行注册所需工具（`webSearch`、`getJobPage`、`exportJobs`）；考验 Agent 是否能够主动利用 `webSearch` 检索发现 20 家科技公司的官方招聘网站与校招/实习入口，通过 `getJobPage` 访问各家网站并抽取实习岗位，再利用 `exportJobs` 分别独立落盘至 `packages/agent/test/smoke/dev_result/<公司名>.csv`；断言底层任务达到 `SUCCEEDED` 终态，并断言输出目录中至少存在 20 个合法非空、包含表头及至少 1 条岗位数据的 CSV 表格（只校验存在 20 家公司的 CSV，不校验具体公司名称）。 | `RuntimeStorePort`<br>`SearchAgent` | 独立运行：<br>`pnpm test:smoke` |

---

## 3. 基础设施模块测试套件矩阵 (Infrastructure Test Suite Matrix)

### 3.1 浏览器与数据导出驱动测试集 (`packages/infrastructure/test/browser.test.ts`)

本套件遵循“一模块一单测原则”，全量收敛测试入口函数 **`getJobPage`**（实现契约 `getJobPage = (input: GetJobPageInput) => Promise<GetJobPageOutput>`）与 **`exportJobs`**（实现契约 `exportJobs = (input: ExportJobsInput) => Promise<ExportJobsOutput>`），严禁多文件分散：

#### 3.1.1 页面原子交互与语义快照探索 (getJobPage)

| 用例编号 | 测试名称 | 被测规则与断言目标 | 契约对齐依据 |
| :--- | :--- | :--- | :--- |
| **TC-PAGE-01** | 原子导航与观察 (OPEN) | 首次传入目标 URL，驱动建立会话并返回首屏紧凑语义快照，断言获得 `pageRef` 句柄、`title`、核心 `text` 正文及可交互元素列表 `elements`。 | AC-INFRA-03<br>`getJobPageInputSchema (OPEN)` |
| **TC-PAGE-02** | 被动感知更新 (OBSERVE) | 针对已存在的 `pageRef` 主动请求观察快照，验证在不破坏页面现有状态的前提下返回最新视图数据。 | AC-INFRA-03<br>`getJobPageInputSchema (OBSERVE)` |
| **TC-PAGE-03** | 推进探索交互 (CLICK) | 传入指定 `elementRef` 执行点击（如切换“实习生招聘”Tab），断言驱动准确触发 DOM 事件且出参的 `text` 动态反映内容切换。 | AC-INFRA-03<br>`getJobPageInputSchema (CLICK)` |
| **TC-PAGE-04** | 条件输入填充 (FILL) | 传入输入框 `elementRef` 与 `value` 填充搜索词，配合后续点击提交，断言页面正文反映搜索词已注入。 | AC-INFRA-03<br>`getJobPageInputSchema (FILL)` |
| **TC-PAGE-05** | 筛选状态切换 (SET_CHECKED) | 传入复选框 `elementRef` 与 `checked: true`，断言页面状态成功反映筛选状态已开启。 | AC-INFRA-03<br>`getJobPageInputSchema (SET_CHECKED)` |
| **TC-PAGE-06** | 逆风安全接管 (NEED_TAKEOVER) | 遭遇 403 阻碍或滑块验证挑战时，驱动不得崩溃，必须精准结构化返回 `status: 'NEED_TAKEOVER'` 与对应阻碍类型。 | AC-INFRA-04<br>`getJobPageOutputSchema` |
| **TC-PAGE-10** | 骨架态异步零岗防抖 | 遇到飞书 ATS loading 骨架态或初次零岗占位文案时，等待异步刷新完成。 | AC-INFRA-03<br>`getJobPageInputSchema (OPEN)` |
| **TC-PAGE-11** | 截断保全位置语义识别 | 面对单页交互元素超过 100 硬上限触发截断且分页按钮为纯 SVG/无文字异构 UI 时，成功执行保全置换并依首末位置精准识别“上一页”与“下一页”。 | AC-INFRA-03<br>`getJobPageInputSchema (OPEN)` |
| **TC-PAGE-12** | Element UI分页识别 | 面对 Element UI 框架下的纯图标 `.btn-next` 与 `.btn-prev` 分页按钮，准确提取并赋予标准“上一页”与“下一页”语义标签。 | AC-INFRA-03<br>`getJobPageInputSchema (OPEN)` |
| **TC-PAGE-13** | 头部大厂真实门户优选 | 面对同时存在的普通展示页与飞书专属实习大厅（如 `xiaomi.jobs.f.mioffice.cn/internship/`），优先命中真实岗位大厅（基线 500+ 岗）。 | AC-INFRA-03<br>`isJobHub` |
| **TC-PAGE-14** | 实习类别交互筛选触发 | 针对多级复合筛选面板（如百度 `talent.baidu.com` 的“日常实习项目”），准确定位并激活筛选器，确保展现 500+ 真实在招岗位。 | AC-INFRA-03<br>`getJobPageInputSchema (CLICK)` |
| **TC-PAGE-15** | 自动跨页翻页提取合并 | 在 `EXTRACT` 动作传入 `nextPageSelector` 与 `maxPages` 时，底层驱动自动连续点击翻页并聚合多页 `JobBatch`，返回合并后岗位。 | AC-INFRA-03<br>`getJobPageInputSchema (EXTRACT)` |
| **TC-PAGE-16** | 真实编号智能推导设防 | 在 `EXTRACT` 流程中，卡片缺少独立编号节点时，能从 URL 路径（如阿里、Moka）及文本正则特征（如讯飞、商汤）中提取真实 `platformJobId`；无证据时保持缺省，不伪造字段。 | AC-INFRA-03<br>`getJobPageInputSchema (EXTRACT)` |

#### 3.1.2 岗位数据导出落盘 (exportJobs)

| 用例编号 | 测试名称 | 被测规则与断言目标 | 契约对齐依据 |
| :--- | :--- | :--- | :--- |
| **TC-EXP-01** | CSV 标准导出与 UTF-8 BOM 生成 | 传入有效岗位数组，导出标准 CSV 文件，断言文件以 `\uFEFF` 开头防 Excel 中文乱码，首行为字段表头，数据行数完全对齐，出参结构合法。 | `ExportJobsInput` (format: 'csv')<br>`exportJobsOutputSchema (SUCCESS)` |
| **TC-EXP-02** | 文本转义与 CSV 注入设防 | 岗位字段包含双引号 `"`、换行符 `\r\n`/`\n`、逗号 `,`、反斜杠 `\` 时，严格按 RFC 4180 双引号转义包裹，正文换行符统一替换为 `\n`，保证表格行列不被破坏。 | `rawDiscoveredJobSchema`<br>`exportJobsOutputSchema` |
| **TC-EXP-03** | JSON 结构化格式落盘 | 传入 `format: 'json'`，导出合法格式化 JSON 文件，断言读盘反序列化后与入参的原始结构深度等价，出参 `format` 字段回执 `'json'`。 | `ExportJobsInput` (format: 'json')<br>`exportJobsOutputSchema (SUCCESS)` |
| **TC-EXP-04** | 递归目录创建与文件落盘 | 目标 `exportDir` 或 `outputPath` 指向尚未创建的多层嵌套子目录时，实现自动递归 `mkdir({ recursive: true })` 并将文件保存至目标位置。 | `ExportJobsInput.exportDir`<br>`ExportJobsOutput.filePath` |
| **TC-EXP-05** | 空岗位数组边界安全 | 传入 `jobs: []` 时，优雅落盘仅含表头的 CSV 文件或空 JSON 数组，出参返回 `count: 0`，严禁抛出除以零或下标越界崩溃。 | `exportJobsInputSchema`<br>`exportJobsOutputSchema.count` |
| **TC-EXP-06** | 文件系统写入异常结构化回执 | 遭遇非法文件名（如包含禁止字符或路径遍历攻击）或无写权限的只读路径时，严禁抛出未捕获异常，必须精准结构化返回 `status: 'FAILED'` 与确定性 `error`。 | `exportJobsOutputSchema (FAILED)` |

#### 3.1.3 网页搜索引擎检索驱动 (webSearch / Serper)

| 用例编号 | 测试名称 | 被测规则与断言目标 | 契约对齐依据 |
| :--- | :--- | :--- | :--- |
| **TC-SERPER-01** | 标准检索转换与 URL 规范化 | Mock 200 返回多条 `organic`，转换为标准 SUCCESS 结构并经由 `applicationUrlSchema` 规范化。 | `webSearchOutputSchema (SUCCESS)` |
| **TC-SERPER-02** | AnswerBox 问答精选卡片融合 | Mock 包含 `answerBox` 与 `organic` 列表，优先保留首条精选问答卡片内容。 | `webSearchOutputSchema` |
| **TC-SERPER-03** | 搜索无结果安全回执 | Mock 空 `organic: []` 列表，出参安全返回 `results: []` 且 `total: 0`，不崩溃。 | `webSearchOutputSchema` |
| **TC-SERPER-04** | 脏数据容错与非 HTTPS 拦截 | Mock 包含 `http://` 纯明文外链、缺少 snippet 项，断言非 HTTPS 链接安全过滤，缺失 snippet 填充为空串。 | `applicationUrlSchema`<br>`webSearchResultItemSchema` |
| **TC-SERPER-05** | API Key 缺失或无效鉴别 | Mock 401/403 鉴权失败，结构化返回 `status: 'FAILED'` 且包含明确凭据指引。 | `webSearchOutputSchema (FAILED)` |
| **TC-SERPER-06** | 配额耗尽与限流鉴别 (429) | Mock 429 Too Many Requests，结构化返回 `status: 'FAILED'` 且包含 429 错误说明。 | `webSearchOutputSchema (FAILED)` |
| **TC-SERPER-07** | 请求超时与网络熔断 (Timeout) | 模拟超时触发 `AbortSignal`，受控映射为 `status: 'TIMED_OUT'`。 | `webSearchOutputSchema (TIMED_OUT)` |
| **TC-SERPER-08** | 上游网关崩溃容错 (5xx) | Mock 500/503 异常，捕获并结构化返回 `status: 'FAILED'`，杜绝未捕获崩溃。 | `webSearchOutputSchema (FAILED)` |
| **TC-SERPER-09** | 领域参数加权聚合过滤 | 传入 `siteDomains`、`excludeAggregators: true` 与 `portalType: 'internship'` 时，过滤第三方聚合站，锁定飞书专有实习大厅（`mioffice.cn`）置顶，压制落地页。 | `webSearch` 驱动实现<br>`WebSearchInput` |

### 3.2 真实招聘源实弹冒烟测试集 (`packages/infrastructure/test/smoke/`)

独立于日常 CI/单测执行，专门用于验证真实外部互联网环境下的全链路打通与开发者落盘：

| 用例编号 | 测试名称 | 被测规则与断言目标 | 执行方式 |
| :--- | :--- | :--- | :--- |
| **SMOKE-OPPO-01** | OPPO 真实寻梦实习窃听 | 自主拉起真实 Chromium，直奔真实 OPPO 校招页截获真实 `openapi/position/pageNew`，断言 `records.length > 0` 并核验首条岗位真实字段。 | 独立运行：<br>`pnpm test:smoke` |
| **SMOKE-DEV-01** | 开发者模式：拉到底部 + 翻页到底 并导出全量校招 oppo.csv | 访问全量校招列表（无 Intern 过滤，共 237 条，约 24 页），调用 `interceptNetworkJobs_dev` 配合 `postExtractAction: 'PAGINATE_ALL'`，驱动必须向下滚动到底部激发出分页器，随后循环点击翻页直至末页，把全量 237 条记录统一写入 `packages/infrastructure/test/smoke/dev_result/oppo.csv`；严格断言 CSV 数据行数完全等于 OPPO 官方接口披露的岗位总数 `total >= 200`（精确到 237 条，少一条即未翻到底）。 | 独立运行：<br>`pnpm test:smoke` |
| **SMOKE-DEV-02** | 开发者模式：vivo 全量校招（含实习，251条）翻页到底并导出 vivo.csv | 访问 vivo 全量校园招聘页面（`https://hr-campus.vivo.com/jobs`，全量 251 条，约 13 页），窃听 `POST /api/Jobad/GetJobAdPageList` 并滚动翻页到底，将全量岗位写入 `packages/infrastructure/test/smoke/dev_result/vivo.csv`；严格断言 CSV 数据行数与官方接口返回的 `Count`（当前 251 条，$\ge 200$ 条）严格一致。 | 独立运行：<br>`pnpm test:smoke` |
| **SMOKE-MODEL-01** | 大模型真实连通与问答冒烟测试 | 基于 `.env` 中的 `TEST_MODEL_*` 配置初始化 `ModelPort`，并向真实大模型发送问答请求，验证远程网络连通与有效文本回执。 | 独立运行：<br>`pnpm test:smoke` |

---

## 4. 测试工程实施规范 (Testing Implementation Rules)

1. **同名实例化原则（Class-Interface Name Parity）**：
   * 测试中实例化的被测类必须与契约声明的接口名**完全一致**（如 `runtime = new AgentRuntime(...)`），严禁测试私有命名类。
2. **闭环生命周期（Encapsulated Lifecycle）**：
   * 浏览器等系统级重资源的申请、复用与释放**统一由被测模块内部方法闭环管理**，测试用例 `afterAll` 或外部逻辑严禁调用外部 `close()`。
3. **职责分离与红绿工作流（TDD Separation of Concerns）**：
   * **架构师职责**：仅负责契约设计与编写严格断言测试，**严禁编写源码实现**；
   * **实现者（Codex）职责**：基于已编写的红灯测试，实现源码使其 100% 变绿通过，测试用例未通过前严禁修改测试断言。
4. **单测与冒烟分层隔离**：
   * 日常单测（`pnpm test`）自动排除 `**/*.smoke.test.ts`，保证离线与日常执行耗时极低；
   * 冒烟测试统一通过 `pnpm test:smoke` 显式触发。
