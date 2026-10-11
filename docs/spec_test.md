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

---

## 2. Agent 模块测试套件矩阵 (Agent Test Suite Matrix)

### 2.1 上下文装配与保真测试集 (`packages/agent/test/context.test.ts`)

本套件严格对齐 `docs/spec_agent.md` 中的 **AC-RUNTIME-13** 验收准则，测试入口函数必须唯一命名为 **`buildContext`**（实现契约 `buildContext = (input: ContextInput) => ContextOutput`，严禁出现 `ContextBuilder` 等别名），覆盖大模型上下文装配时的硬性边界防护：

| 用例编号 | 测试名称 | 被测规则与断言目标 | 契约对齐依据 |
| :--- | :--- | :--- | :--- |
| **TC-01** | 超限整条淘汰 | 当总长度严重超出 26,000 字符硬性上限时，按优先级从最旧的证据开始整条移除，直至 $\le 26,000$ 字符，且确保产出的 Context 序列化结构合法完整。 | AC-RUNTIME-13<br>`checkpoint.context: string` |
| **TC-02** | 撤销证据硬隔离 | 数据库中软标记为 `revoked: true`（已失效/废弃）的证据，在组装上下文时必须被物理过滤，绝对不能进入送给大模型的 Context 中，从根源杜绝幻觉。 | `evidenceSchema.revoked`<br>AC-RUNTIME-13 |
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

---

## 3. 基础设施模块测试套件矩阵 (Infrastructure Test Suite Matrix)

### 3.1 浏览器网络请求窃听与接管测试集 (`packages/infrastructure/test/browser.test.ts`)

本套件严格对齐 `docs/spec_infrastructure.md` 中的 **AC-INFRA-03 与 AC-INFRA-04** 验收准则，测试入口类必须与接口同名唯一命名为 **`JobSearchPort`**（实现契约 `JobSearchPort`，严禁私造别名），基于本地受控 HTTP 靶场服务进行零外部网络依赖的确定性断言：

| 用例编号 | 测试名称 | 被测规则与断言目标 | 契约对齐依据 |
| :--- | :--- | :--- | :--- |
| **TC-INTERCEPT-01** | 顺风局·神偷探囊 | 页面导航加载 SPA 过程中，驱动自主启动浏览器并在网络层精准截获目标 API 响应（`/api/jobs/list`），断言 HTTP 200 与完整 JSON 岗位载荷。 | AC-INFRA-03<br>`networkInterceptionInputSchema` |
| **TC-INTERCEPT-02** | 翻山局·滑到底线 | 针对懒加载页面，当 `postExtractAction: 'SCROLL_DOWN'` 时，驱动自主执行向下滚动，激发出第二页接口（`/api/jobs/page2`）并成功截获。 | AC-INFRA-03<br>`postExtractAction` |
| **TC-INTERCEPT-03** | 逆风局·泥泞报警 | 遭遇 403 重定向、验证码挑战或扫码阻碍时，驱动不得崩溃或抛出未捕获异常，必须精准返回 `status: 'NEED_TAKEOVER'` 与 `QR_LOGIN_REQUIRED`。 | AC-INFRA-04<br>`networkInterceptionOutputSchema` |
| **TC-INTERCEPT-04** | 耐力局·超时熔断 | 目标接口未触发时，在指定 `timeoutMs` 内安全熔断，返回 `status: 'TIMED_OUT'`，且不挂起后台进程。 | AC-INFRA-03<br>`networkInterceptionOutputSchema` |
| **TC-INTERCEPT-05** | 会话隔离守门人 | 连续多次调用时，各 Page 生命周期独立，旧监听器不得串扰，验证零监听器残留与会话隔离。 | AC-INFRA-03<br>`JobSearchPort` |
| **TC-INTERCEPT-06** | 资源释放自闭环 | 无论调用是正常命中还是超时熔断，底层拉起的浏览器与上下文实例必须在内部 `finally` 中被可靠 `close()` 释放，测试通过 Spy 严格核验调用计数。 | AC-INFRA-03<br>Encapsulated Lifecycle |

### 3.2 真实招聘源实弹冒烟测试集 (`packages/infrastructure/test/smoke/oppo-live.smoke.test.ts`)

独立于日常 CI/单测执行，专门用于验证真实外部互联网环境下的全链路打通：

| 用例编号 | 测试名称 | 被测规则与断言目标 | 执行方式 |
| :--- | :--- | :--- | :--- |
| **SMOKE-OPPO-01** | OPPO 真实寻梦实习窃听 | 自主拉起真实 Chromium，直奔真实 OPPO 校招页截获真实 `openapi/position/pageNew`，断言 `records.length > 0` 并核验首条岗位真实字段。 | 独立运行：<br>`pnpm test:smoke` |

---

## 4. 测试工程实施规范 (Testing Implementation Rules)

1. **同名实例化原则（Class-Interface Name Parity）**：
   * 测试中实例化的被测类必须与契约声明的接口名**完全一致**（如 `driver = new JobSearchPort()`），严禁测试私有命名类。
2. **闭环生命周期（Encapsulated Lifecycle）**：
   * 浏览器等系统级重资源的申请、复用与释放**统一由被测模块内部方法闭环管理**，测试用例 `afterAll` 或外部逻辑严禁调用外部 `close()`。
3. **职责分离与红绿工作流（TDD Separation of Concerns）**：
   * **架构师职责**：仅负责契约设计与编写严格断言测试，**严禁编写源码实现**；
   * **实现者（Codex）职责**：基于已编写的红灯测试，实现源码使其 100% 变绿通过，测试用例未通过前严禁修改测试断言。
4. **单测与冒烟分层隔离**：
   * 日常单测（`pnpm test`）自动排除 `**/*.smoke.test.ts`，保证离线与日常执行耗时极低；
   * 冒烟测试统一通过 `pnpm test:smoke` 显式触发。
