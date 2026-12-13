# 契约规范

## 模块定位

* **物理位置**：`packages/contracts/`
* **系统定位**：全系统单一事实标准（SSOT），零业务副作用、零 IO 依赖。
* **核心职责**：
  * 定义实体模型、API 交互、模型工具调用与外部端口的 Zod Schema 及 TypeScript 类型；
  * 提供强校验规则与单元设防测试。

---

## 目录结构

```text
packages/contracts/src/
├── foundations/      # 基础标量 (common)、安全策略 (policies)、实体注册表 (registry)
├── career/           # 画像实体 (index.ts)、企业目录 (company.ts)、岗位模型 (jobs.ts)、推荐实体 (recommendations.ts)、材料定制 (materials.ts)
├── agent/            # 任务调度 (runtime.ts)、工具矩阵 (tools.ts)、上下文管理 (context.ts)
├── infrastructure/   # 仓储端口 (store.ts)、模型端口 (model.ts)、浏览器驱动 (browser.ts)、自动化 (automation/)
├── system/           # 持久化消息 (Message)、领域事件 (events)、API 路由结构
└── index.ts          # 统一导出入口
```

---

## 核心契约

### 实体定义

| 契约归属 | 实体 / 类型 | 核心枚举或字段 | 语义约束 |
| :--- | :--- | :--- | :--- |
| **任务类型** | `TaskType` | `'MAIN' \| 'SEARCH_JOB' \| 'RECOMMEND_JOB'` | 队列分流依据：`mainQueue` 调度 `MAIN`，`backgroundQueue` 调度 `SEARCH_JOB` 与 `RECOMMEND_JOB` |
| **调度任务** | `Task` | `type`, `status`, `sessionId`, `reason`, `payload` | 状态机唯一持有者，持久化存储于 `runtime_records` |
| **执行快照** | `Run` | `generation`, `modelCalls`, `toolCalls`, `finishedAt`, `error` | 单次执行度量快照，不持有状态机（彻底移除 `status`） |
| **个人偏好** | `Preference` | `id`, `promptText`, `version`, `updatedAt` | 动态求职偏好提示词，持久化于独立物理表 `preferences` |
| **个人简历** | `Resume` | `id`, `content`, `version`, `updatedAt` | 客观个人经历与技能事实，持久化于独立物理表 `resumes` |
| **岗位推荐** | `Recommendation` | `jobId`, `score`, `reason`, `status` | 推荐结果实体，持久化于独立物理表 `recommendations` |
| **推荐状态** | `RecommendationStatus` | `'PENDING' \| 'VIEWED' \| 'ACHIEVED'` | `VIEWED` 为已阅划走，`ACHIEVED` 为用户已投递闭环 |
| **企业目录** | `CompanyDirectory` | `name`, `aliases`, `urls`, `status`, `lastSearchedAt` | 权威招聘入口实体，持久化于独立物理表 `companies` |

---

### 工具矩阵

系统设立三大 Agent 最小工具集矩阵常量，保障权限物理收敛：

| 智能体类型 | 工具矩阵常量 | 授权工具清单 | 职责范围 |
| :--- | :--- | :--- | :--- |
| `MainAgent` | `MAIN_AGENT_TOOLS` | `['create_task', 'get_jobs', 'update_preference']` | 响应用户前台交互、意向检索、动态更新求职偏好、按需投递后台任务 |
| `SearchAgent` | `SEARCH_AGENT_TOOLS` | `['webSearch', 'getJobPage', 'exportJobs']` | 网页在线检索、官方招聘门户解析、岗位批量采集落库 |
| `RecommendAgent` | `RECOMMEND_AGENT_TOOLS` | `['rerank_jobs', 'push_jobs']` | 结合偏好与简历执行重排评分、达标候选结果落库 |

---

### 端口契约

| 端口类型 | 核心方法 | 职责定义 |
| :--- | :--- | :--- |
| **`RuntimeStorePort`** | `createTask`, `claimNextTask`, `getQueueDepth`, `claimTask`, `commitTask`, `renewLease`, `saveCheckpoint`, `getLatestCheckpoint`, `saveToolExecution`, `getToolExecution` | 承接任务双队列认领、执行提交、检查点快照与工具幂等回执 |
| **`RecommendationStorePort`** | `saveRecommendations`, `listRecommendations`, `updateRecommendationStatus` | 承接算法推荐条目批量保存、状态更新与列表查询 |
| **`CompanyStorePort`** | `lookupCompany`, `registerCompany`, `listCompanies` | 承接企业别名召回、动态注册与分页目录查询 |
| **`JobStorePort`** | `upsertJob`, `recallJobs`, `getJobById` | 承接结构化岗位物理去重更新与多维条件召回 |
| **`ModelPort`** | `callModel` | 大模型调用抽象端口，支持消息流与工具元数据输入 |
| **`ToolRegistryPort`** | `registryTool`, `getDefinitions`, `execute` | 工具注册与受限执行端口 |

---

## 设计约束

1. **Schema 命名规范**：
   * 函数与接口入参一律使用 `InputSchema` 后缀（对应类型为 `Input` 后缀）；
   * 函数与接口出参一律使用 `OutputSchema` 后缀（对应类型为 `Output` 后缀）；
   * 杜绝使用 `ParamsSchema`、`ResultSchema`、`ArgsSchema` 等混淆别名。
2. **统一出口**：外部模块统一通过 `import { ... } from '@paochi/contracts'` 引用，严禁跨模块深层相对路径。
3. **入参设防**：所有文本字段强制 `.trim()` 并设长度上下限；外部 URL 强制校验 HTTPS。
4. **幂等控制**：写操作命令统一包含 `operationId`，更新命令统一包含 `expectedVersion`。
5. **同名实现**：实现层导出的类名与契约声明的接口名一字不差完全一致（如 `AgentRuntime`），杜绝 `*Impl` 别名。
6. **内嵌签名**：当接口契约代表一个可实例化的类时，构造函数签名直接内联在接口中。

---

## 验收准则

### 契约验收

1. **AC-CONTRACTS-01 (单一事实来源)**：全系统实体定义与类型校验必须唯一源自 `packages/contracts`，100% 具备对应 Zod 校验器；
2. **AC-CONTRACTS-02 (矩阵工具对齐)**：三大 Agent 导出的工具矩阵常量包含且仅包含指定工具集；
3. **AC-CONTRACTS-03 (状态机唯一性)**：`Task` 为全系统唯一持有 `status` 的运行实体，`Run` 杜绝持有 `status`；
4. **AC-CONTRACTS-04 (偏好简历分离)**：`Preference`（动态偏好提示词）与 `Resume`（客观简历事实）契约严格分离，`RecommendationStatus` 仅保留 `'PENDING' | 'VIEWED' | 'ACHIEVED'`。
