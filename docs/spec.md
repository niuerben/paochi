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
$$\text{contracts (契约)} \longrightarrow \text{agent / infrastructure (引擎/外设)} \longrightarrow \text{server (调度宿主)} \longrightarrow \text{apps (端应用)}$$

```mermaid
graph TD
    Contracts[packages/contracts] --> Agent[packages/agent]
    Contracts --> Infra[packages/infrastructure]
    Contracts --> SDK[packages/sdk]
    Contracts --> Server[apps/server]

    Agent --> Server
    Infra --> Server
    Server --> UI[apps/web / apps/desktop]
    SDK --> UI
```

---

### 1.3 分模块技术规范文档编写标准 (Specification Layout Standard)

所有分模块规范文档（`docs/spec_*.md`）必须严格遵循标准化的结构布局，严禁随意增设或删减二级标题关键词。

#### 1. 二级标题固定标准 (Canonical H2 Headings)
二级标题是系统级关键字，全仓必须严格统一，名称不能自由发挥：
1. **`## 1. 模块定位与职责`**：明确物理位置、系统分层定位与 2~4 条核心职责要点。
2. **`## 2. 内部结构划分`**：提供源码树形目录展示（文件级扁平化，除特殊子包外杜绝虚浮的深层目录划分）。
3. **`## 3. 核心协作架构`**：**（特例保留）** 目前**仅限 `spec_agent.md`** 编写，阐述复杂的五大模块协同流转；其他单体内聚模块**严禁自作主张编写该章节**。
4. **`## 4. 核心机制`**（无协作架构时为 `## 3. 核心机制`）：按子模块或文件职责划分三级标题（如 `### 3.1 xxx.ts`），正向陈述机制逻辑。
5. **`## 5. 验收准则`**（无协作架构时为 `## 4. 验收准则`）：下设标准化三级标题（如 `### 4.1 某某验收准则 (Acceptance Criteria)`），列出不可妥协的确定性验收项（AC 编码）。

#### 2. 层级约束法则
* **禁止将机制平铺为二级标题**：所有机制必须收敛在“核心机制”下的三级标题（`###`）展开；
* **验收准则作为专职章节**：所有验收准则（如运行时验收准则）统一作为“验收准则”下的三级标题展开。

---

## 3. 子模块规范索引

| 模块目录 | 类型 | 核心职责 | 对应分模块规范 |
| :--- | :--- | :--- | :--- |
| **`packages/contracts`** | 共享包 | 全局唯一事实标准，五大主题目录分层（Foundations, Career, Agent, Infrastructure, System） | [`docs/spec_contracts.md`](file:///D:/2_program/paochi/docs/spec_contracts.md) |
| **`packages/agent`** | 共享包 | Agent 运行时循环、检查点快照恢复、记忆与工具网关 | [`docs/spec_agent.md`](file:///D:/2_program/paochi/docs/spec_agent.md) |
| **`packages/infrastructure`** | 共享包 | 外部基础设施实现：SQLite 仓储、大模型连接、Playwright 驱动与网络窃听 | [`docs/spec_infrastructure.md`](file:///D:/2_program/paochi/docs/spec_infrastructure.md) |
| **`packages/sdk`** | 共享包 | 类型安全的前后端 API Client 与 SSE 数据流订阅通道 | [`docs/spec_sdk.md`](file:///D:/2_program/paochi/docs/spec_sdk.md) |
| **`apps/server`** | 端应用 | Hono HTTP 进程、任务调度引擎、单实例锁与日志轮转 | [`docs/spec_server.md`](file:///D:/2_program/paochi/docs/spec_server.md) |
| **`apps/desktop`** | 端应用 | Electron 桌面宿主、后台常驻托盘、守护 Server 子进程、受限 IPC | [`docs/spec_desktop.md`](file:///D:/2_program/paochi/docs/spec_desktop.md) |
| **`apps/web`** | 端应用 | React 前端界面（应用外壳、决策面板、卡片容器） | [`docs/spec_web.md`](file:///D:/2_program/paochi/docs/spec_web.md) |

---

## 4. 全局核心技术约定

1. **契约至上 (Contract-Driven)**：
   * 所有内部通信、持久化 DTO、前后端交互、大模型工具传参必须从 `@paochi/contracts` 导入类型并由 Zod 解析校验。
   * 入参 Schema 统一命名为 `InputSchema`（类型为 `Input`），出参 Schema 统一命名为 `OutputSchema`（类型为 `Output`）。
   * 修改命令强制要求 `operationId`（幂等控制）与 `expectedVersion`（乐观并发控制）。
2. **测试就近放置 (Colocated Tests)**：
   * 单元测试与包集成测试统一位于各自子包的 `test/` 目录下（如 `packages/contracts/test/`）。
   * 根目录 `tests/` 仅保留系统级 `tests/architecture`（架构防腐）与 `tests/e2e`（端到端测试）。
3. **数据一致性与崩溃安全 (Crash-Safe)**：
   * SQLite 使用 WAL 模式，所有业务写操作使用短事务。
   * Agent 执行以 Checkpoint 与 ToolExecution 为依据，崩溃重启后自动续租重放，杜绝重复产生外部副作用。
