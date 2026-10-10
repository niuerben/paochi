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
| **TC-02** | 先写检查点再执行工具 | `run` 收到大模型工具调用指令时，必须先将 `phase: 'TOOLS'` 及 `pendingCalls` 落盘 Checkpoint，严格在真实工具执行之前（WAL 预写原则）。 | AC-RUNTIME-03<br>`checkpointSchema.pendingCalls` |
| **TC-03** | 工具执行回执幂等重放 | `run` 执行工具前查验已存在回执（`ToolExecution`），命中时直接复用结果，杜绝重复调用底层工具，保障故障恢复幂等性。 | AC-RUNTIME-03<br>`toolExecutionSchema` |
| **TC-04** | 等待输入状态一致性提交 | 遇到人机交互阻断卡片时，原子提交 `checkpoint(WAITING_INPUT)` + `Task/Run(WAITING_INPUT)` 并释放租约（`leaseUntil` 置空）。 | AC-RUNTIME-04<br>`checkpointSchema.phase` |
| **TC-05** | 按 Checkpoint 阶段精准恢复 | `resume` 恢复执行时按 Phase 精准分流；若检查点已到达 `DONE` 终态，仅校验结果，**绝不重复调用大模型**。 | AC-RUNTIME-06<br>`checkpointSchema.phase` |
| **TC-06** | 代次并发写屏障 | `run` 遭遇代次冲突（当前 Run 的 generation 滞后于数据库任务最新 generation）时，触发写屏障阻断执行，防止过期写入。 | AC-RUNTIME-07<br>`taskSchema.generation` |
| **TC-07** | 预算边界与熔断重排 | 边界值测试（设上限为 2 轮）：<br>1. **断言 1（刚好没事）**：第 1、2 轮内正常推进，任务维持 `RUNNING` 且持有租约；<br>2. **断言 2（超限一次立刻出事）**：欲进入第 3 轮时立刻熔断，调用次数卡死在 2，任务置回 `QUEUED` 并释放租约，Run 状态置为 `INTERRUPTED`。 | AC-RUNTIME-08<br>`taskSchema.status` |

---

## 3. 测试运行与检验标准

运行 Agent 模块测试命令：
```bash
# 运行上下文构建测试集
npx vitest run packages/agent/test/context.test.ts

# 运行运行时执行中枢测试集
npx vitest run packages/agent/test/runtime.test.ts
```

* **准入指标**：全部测试用例必须 100% 亮绿通过；
* **测试耗时**：纯内存契约断言，单套件执行耗时要求在 100ms 以内（不依赖真实数据库与外部网络）。
