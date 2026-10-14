# 模块规范：contracts 契约包 (spec_contracts.md)

## 1. 模块定位与职责
* **物理位置**：`packages/contracts/`
* **定位**：全系统单一事实来源（SSOT），零业务副作用、零 IO 依赖。
* **核心职责**：定义业务实体模型、API 交互、模型工具调用与外部端口的 Zod Schema 及 TypeScript 类型。

---

## 2. 目录结构与契约归属

```text
packages/contracts/src/
├── foundations/      # 基础标量 (common)、安全策略 (policies)、实体注册表 (registry)
├── career/           # 求职业务实体 (Profile, Job, Opportunity, Application 等) 与材料针对性定制
├── agent/            # Agent 运行态 (Session, Task, Run, Checkpoint)、上下文装配与工具注册 (ToolRegistryPort)
├── infrastructure/   # 外部基础设施与自动化端口契约 (RuntimeStorePort, ModelPort, JobSearchPort, automation/)
├── system/           # 持久化消息 (Message)、领域事件 (events) 与 API 路由结构
└── index.ts          # 统一 Barrel Export 入口
```

---

## 3. 核心接口与函数签名约束

杜绝别名，核心操作与端口函数严格对齐如下标准签名：

| 契约归属 | 核心类型 / 函数名 | 输入契约 | 输出契约 | 核心语义 |
| :--- | :--- | :--- | :--- | :--- |
| **上下文装配** | `buildContext` | `ContextInput` | `ContextOutput` | 上下文快照装配与体积控制 |
| **运行时认领** | `claim` | `ClaimInput` | `ClaimOutput` | 原子认领任务并分配 Run 与租约 |
| **运行时执行** | `run` | `RunInput` | `RunOutput` | 驱动执行循环与检查点推进 |
| **运行时恢复** | `resume` | `ResumeInput` | `ResumeOutput` | 基于最新 Checkpoint 恢复执行 |
| **运行时中枢** | `AgentRuntime` | `store`, `model?`, `tools?` | - | 运行时核心依赖注入容器契约 |
| **模型接口** | `ModelPort` | `messages`, `tools?` | `text?`, `tool_calls?` | 大模型调用抽象端口契约 (`infrastructure/model.ts`) |
| **工具注册** | `ToolRegistryPort` | `workflow`, `call`, `task` | `execute` 结果 | 工具注册与执行端口契约 (`agent/tools.ts`) |
| **存储接口** | `RuntimeStorePort` | 10 个确定方法 | - | 承接 Task/Run/Checkpoint/ToolExecution 持久化 |
| **快照接口** | `SnapshotStorePort` | 4 个确定方法 | - | 提供画像/证据/会话/消息业务数据快照 |
| **浏览器交互函数** | `getJobPage` | `GetJobPageInput` | `GetJobPageOutput` | 页面原子交互与语义快照探索唯一契约函数 (供 Agent Tool 直接接通) (`infrastructure/browser.ts`) |
| **浏览器搜索端口** | `JobSearchPort` | `JobSearchInput` | `JobSearchOutput` | 岗位复合搜索外部端口契约 (`searchJobs`) (`infrastructure/browser.ts`) |

---

## 4. 全局设计规范与质量约束

1. **命名一致性（Schema 命名法则）**：
   * **函数与接口入参 Schema 一律使用 `InputSchema` 后缀**（对应类型为 `Input` 后缀），如 `jobSearchInputSchema` / `JobSearchInput`、`getJobPageInputSchema` / `GetJobPageInput`、`contextInputSchema` / `ContextInput`；
   * **函数与接口出参 Schema 一律使用 `OutputSchema` 后缀**（对应类型为 `Output` 后缀），如 `jobSearchOutputSchema` / `JobSearchOutput`、`getJobPageOutputSchema` / `GetJobPageOutput`、`contextOutputSchema` / `ContextOutput`；
   * 杜绝使用 `ParamsSchema`、`ResultSchema`、`ArgsSchema` 等混淆别名。
2. **统一出口**：外部模块统一通过 `import { ... } from '@paochi/contracts'` 引用，严禁跨模块深层相对路径。
3. **入参设防**：所有文本字段强制 `.trim()` 并设长度上下限；外部 URL 强制校验 HTTPS。
4. **幂等与版本**：写操作命令统一包含 `operationId`，更新命令统一包含 `expectedVersion`。
5. **同名实现与内聚生命周期（Class-Interface Name Parity & Encapsulated Lifecycle）**：
   * 所有实现层导出的类名**必须与契约声明的接口名一字不差完全一致**（如 `JobSearchPort` 实现类的导出名即为 `JobSearchPort`，`AgentRuntime` 实现类的导出名即为 `AgentRuntime`），严禁私造 `PlaywrightBrowserDriver`、`AgentRuntimeImpl` 等别名；
   * 外部端口接口不扩展非必需的生命周期控制方法（如不追加外部 `close()`），资源申请、复用与释放关闭逻辑统一由模块内部闭环管理。
