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
├── automation/       # 自动化表单快照 (form) 与人机协同卡片 (interaction)
├── infrastructure/   # 外部存储与基础设施端口契约 (RuntimeStorePort, ModelPort)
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
| **工具注册** | `ToolRegistryPort` | `workflow`, `call`, `task` | `execute` 结果 | 工具注册与执行端口契约 (`agent/tool.ts`) |
| **存储接口** | `RuntimeStorePort` | 10 个确定方法 | - | 承接 Task/Run/Checkpoint/ToolExecution 持久化 |
| **快照接口** | `SnapshotStorePort` | 4 个确定方法 | - | 提供画像/证据/会话/消息业务数据快照 |

---

## 4. 全局设计规范与质量约束

1. **统一出口**：外部模块统一通过 `import { ... } from '@paochi/contracts'` 引用，严禁跨模块深层相对路径。
2. **入参设防**：所有文本字段强制 `.trim()` 并设长度上下限；外部 URL 强制校验 HTTPS。
3. **幂等与版本**：写操作命令统一包含 `operationId`，更新命令统一包含 `expectedVersion`。
