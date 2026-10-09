# 泡池求职 Agent (Paochi) 总技术规范书 (spec.md)

## 1. 系统概述与愿景

Paochi 是一个面向个人的、可独立本地部署的自主求职协同智能体（Job Application Agent）。系统以保护求职者隐私与掌控权为底线，基于真实岗位 JD 与用户求职画像，实现**机会发现与匹配度评估**、**针对性材料定制与预览**、**自动化网页填报与回读核验**，以及**投递全流程异步跟进**。

---

## 2. 总体架构与模块全景

### 1.1 顶层规范依赖链条与变更同步原则

系统的工程推进与演进遵循严格的**自顶向下设计、自底向上追溯**规范链条：
$$\text{项目计划 (Plan)} \stackrel{\text{派生}}{\longrightarrow} \text{总规范 (spec.md)} \stackrel{\text{拆解}}{\longrightarrow} \text{分模块规范 (spec\_*.md)} \stackrel{\text{固化}}{\longrightarrow} \text{代码契约 (contracts)} \stackrel{\text{落地}}{\longrightarrow} \text{领域与实现代码}$$

> [!IMPORTANT] **节点变更向父节点层层同步原则（Upward Synchronization Invariant）**
> 任何实现层、工具层或底层代码节点发生结构调整或语义变更时，**必须逆向向上层父节点层层同步修改，直至根节点（项目计划）**：
> 1. **代码与契约层变更**：先同步更新对应的 `packages/contracts/` Schema 与单元测试；
> 2. **契约层变更**：立即向上同步修改对应的分模块技术规范（`docs/spec_*.md`）；
> 3. **分规范变更**：向上级联更新总技术规范（`docs/spec.md`）；
> 4. **总规范变更**：最终同步核对并更新根节点《项目计划》（`docs/求职个人Agent项目计划_v1.0.md`）。
> 
> **严禁在未同步更新父规范节点的情况下发生下层代码的隐式漂移。**

---

### 1.2 运行时单向依赖链条

代码工程层面遵循严格的单向依赖链条：
$$\text{contracts (契约)} \longrightarrow \text{domain (领域)} \longrightarrow \text{application (用例)} \longrightarrow \text{agent / infrastructure (引擎/外设)} \longrightarrow \text{apps (端应用)}$$

```mermaid
graph TD
    UI[apps/web / apps/desktop] --> SDK[packages/sdk]
    Server[apps/server] --> Infra[packages/infrastructure]
    Server --> Agent[packages/agent]
    Server --> App[packages/application]

    Agent --> App
    Agent --> Domain[packages/domain]
    Infra --> App
    Infra --> Domain

    App --> Domain
    App --> Contracts[packages/contracts]
    Domain --> Contracts
    SDK --> Contracts
```

---

## 3. 子模块规范索引

| 模块目录 | 类型 | 核心职责 | 对应分模块规范 |
| :--- | :--- | :--- | :--- |
| **`packages/contracts`** | 共享包 | 全局唯一事实标准，五大主题目录分层（Foundations, Career Domain, Agent System, Automation, System） | [`docs/spec_contracts.md`](file:///D:/2_program/paochi/docs/spec_contracts.md) |
| **`packages/domain`** | 共享包 | 纯业务领域模型 Career Domain、状态机（画像、机会、投递、Offer决策） | [`docs/spec_domain.md`](file:///D:/2_program/paochi/docs/spec_domain.md) |
| **`packages/application`** | 共享包 | 业务用例服务编排（CareerService 等）与依赖倒置端口（Ports） | [`docs/spec_application.md`](file:///D:/2_program/paochi/docs/spec_application.md) |
| **`packages/agent`** | 共享包 | Agent 运行时循环、检查点快照恢复、记忆与工具网关 | [`docs/spec_agent.md`](file:///D:/2_program/paochi/docs/spec_agent.md) |
| **`packages/infrastructure`** | 共享包 | 外部基础设施实现：SQLite 仓储、TanStack AI 模型、Playwright 驱动 | [`docs/spec_infrastructure.md`](file:///D:/2_program/paochi/docs/spec_infrastructure.md) |
| **`packages/sdk`** | 共享包 | 类型安全的前后端 API Client 与 SSE 数据流订阅通道 | [`docs/spec_sdk.md`](file:///D:/2_program/paochi/docs/spec_sdk.md) |
| **`apps/server`** | 端应用 | Hono HTTP 进程、任务调度引擎、单实例锁与日志轮转 | [`docs/spec_server.md`](file:///D:/2_program/paochi/docs/spec_server.md) |
| **`apps/desktop`** | 端应用 | Electron 桌面宿主、后台常驻托盘、守护 Server 子进程、受限 IPC | [`docs/spec_desktop.md`](file:///D:/2_program/paochi/docs/spec_desktop.md) |
| **`apps/web`** | 端应用 | React 前端界面（应用外壳、决策面板、卡片容器） | [`docs/spec_web.md`](file:///D:/2_program/paochi/docs/spec_web.md) |

---

## 4. 全局核心技术约定

1. **契约至上 (Contract-Driven)**：
   * 所有内部通信、持久化 DTO、前后端交互、大模型工具传参必须从 `@paochi/contracts` 导入类型并由 Zod 解析校验。
   * 修改命令强制要求 `operationId`（幂等控制）与 `expectedVersion`（乐观并发控制）。
2. **测试就近放置 (Colocated Tests)**：
   * 单元测试与包集成测试统一位于各自子包的 `test/` 目录下（如 `packages/contracts/test/`）。
   * 根目录 `tests/` 仅保留系统级 `tests/architecture`（架构防腐）与 `tests/e2e`（端到端测试）。
3. **数据一致性与崩溃安全 (Crash-Safe)**：
   * SQLite 使用 WAL 模式，所有业务写操作使用短事务。
   * Agent 执行以 Checkpoint 与 ToolExecution 为依据，崩溃重启后自动续租重放，杜绝重复产生外部副作用。
