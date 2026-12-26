# 总技术规范

## 系统概述

泡池（Paochi）是一款本地优先的个人求职智能体桌面工作台。系统根据求职偏好持续搜岗，结合简历与岗位要求进行 AI 深度匹配，支持单话题对话和面试真题整理。面试题从公开面经中提取，按轮次和考点分类并保留来源。

---

## 总体架构

### 规范链条

系统的工程推进遵循严格的自顶向下设计、自底向上追溯规范链条：
$$\text{项目计划} \stackrel{\text{派生}}{\longrightarrow} \text{总规范} \stackrel{\text{拆解}}{\longrightarrow} \text{分模块规范} \stackrel{\text{固化}}{\longrightarrow} \text{代码契约} \stackrel{\text{落地}}{\longrightarrow} \text{实现代码}$$

> [!IMPORTANT] **层级同步约束**
> 任何实现层、工具层或底层代码节点发生结构调整或语义变更时，必须逆向向上层父节点层层同步修改，直至根节点：
> 1. **契约层变更**：先同步更新 `packages/contracts/` Schema 与单元测试；
> 2. **分规范变更**：立即向上同步修改对应的分模块技术规范（`docs/spec_*.md`）；
> 3. **总规范变更**：向上级联更新总技术规范（`docs/spec.md`）；
> 4. **计划变更**：最终同步核对并更新根节点《项目计划》（`docs/求职个人Agent项目计划_v1.0.md`）。

---

### 依赖链条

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

### 编写标准

所有分模块规范文档（`docs/spec_*.md`）严格遵循标准结构布局，各级标题符合 2~4 字、无连词规范。

#### 标题标准
二级标题全仓统一：
1. **`## 模块定位`**：明确物理位置、系统分层定位与核心职责。
2. **`## 目录结构`**：提供源码树形目录展示。
3. **`## 协作架构`**：目前仅限 `spec_agent.md` 编写核心协作流转。
4. **`## 核心机制`**：按子模块或职责划分三级标题展开。
5. **`## 验收准则`**：下设标准化三级标题列出不可妥协的验收项。

#### 层级约束
* 禁止将具体机制平铺为二级标题，统一收敛在“核心机制”下的三级标题展开；
* 验收准则统一收敛在“验收准则”下的三级标题展开。

---

## 规范索引

| 模块目录 | 类型 | 核心职责 | 对应分模块规范 |
| :--- | :--- | :--- | :--- |
| **`packages/contracts`** | 共享包 | 全局唯一事实标准，五大主题目录分层（Foundations, Career, Agent, Infrastructure, System） | [`docs/spec_contracts.md`](file:///D:/2_program/paochi/docs/spec_contracts.md) |
| **`packages/agent`** | 共享包 | 三大 Agent 运行时矩阵、检查点快照恢复、记忆重写与工具网关 | [`docs/spec_agent.md`](file:///D:/2_program/paochi/docs/spec_agent.md) |
| **`packages/infrastructure`** | 共享包 | 外部基础设施实现：SQLite 七表仓储、大模型连接、Playwright 驱动 | [`docs/spec_infrastructure.md`](file:///D:/2_program/paochi/docs/spec_infrastructure.md) |
| **`packages/sdk`** | 共享包 | 类型安全的前后端 API Client 与 SSE 数据流订阅通道 | [`docs/spec_sdk.md`](file:///D:/2_program/paochi/docs/spec_sdk.md) |
| **`apps/server`** | 端应用 | Hono HTTP 进程、双调度器独立子进程、单实例锁与日志轮转 | [`docs/spec_server.md`](file:///D:/2_program/paochi/docs/spec_server.md) |
| **`apps/desktop`** | 端应用 | Electron 桌面宿主、后台常驻托盘、守护 Server 子进程、受限 IPC | [`docs/spec_desktop.md`](file:///D:/2_program/paochi/docs/spec_desktop.md) |
| **`apps/web`** | 端应用 | React 前端界面（应用外壳、决策面板、卡片容器） | [`docs/spec_web.md`](file:///D:/2_program/paochi/docs/spec_web.md) |
| **系统架构** | 核心机制 | 四层记忆拓扑、记忆提取重写、意图注入及负向硬排除过滤 | [`docs/spec_memory.md`](file:///D:/2_program/paochi/docs/spec_memory.md) |

---

## 技术约定

1. **契约至上**：
   * 所有通信、持久化 DTO、前后端交互、大模型工具传参必须从 `@paochi/contracts` 导入类型并由 Zod 解析校验。
   * 入参 Schema 统一命名为 `InputSchema`（类型为 `Input`），出参 Schema 统一命名为 `OutputSchema`（类型为 `Output`）。
   * 修改命令强制要求 `operationId`（幂等控制）与 `expectedVersion`（乐观并发控制）。
2. **测试就近**：
   * 单元测试与包集成测试统一位于各自子包的 `test/` 目录下（如 `packages/contracts/test/`）。
   * 根目录 `tests/` 仅保留系统级 `tests/architecture`（架构防腐）与 `tests/e2e`（端到端测试）。
3. **崩溃安全**：
   * SQLite 采用 WAL 模式与七表物理分治（`preferences`、`resumes`、`jobs`、`companies`、`recommendations`、`runtime_records`、`collection_batches`），实现冷热隔离。
   * Agent 执行以 Checkpoint 与 ToolExecution 为依据，崩溃重启后自动续租重放，杜绝重复产生外部副作用。
4. **记忆闭环**：
   * 建立四层记忆拓扑（事实层 `preferences` / `resumes`、反馈层 `recommendations`、探索层 `companies` / `jobs`、运行层 `runtime_records`）；
   * 后台调度器通过偏好提示词提取与已投递去重 Rewrite 机制注入 `task.reason`，实现无需多跳查询的精准过滤闭环。
