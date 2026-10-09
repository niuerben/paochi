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

---

## 3. 测试运行与检验标准

运行当前 Agent 模块测试命令：
```bash
npx vitest run packages/agent/test/context.test.ts
```

* **准入指标**：全部 5 项测试用例必须 100% 亮绿通过；
* **测试耗时**：纯内存契约断言，单套件执行耗时要求在 100ms 以内（不依赖真实数据库与外部网络）。
