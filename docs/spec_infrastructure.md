# 外设规范

## 模块定位

* **物理位置**：`packages/infrastructure/`
* **系统定位**：全系统外设适配器。
* **核心职责**：
  * 实现 `@paochi/contracts` 声明的所有基础设施抽象端口（`RuntimeStorePort`、`JobBatchStorePort`、`JobStorePort`、`CompanyStorePort`、`RecommendationStorePort`、`ModelPort` 等）与独立驱动函数（`getJobPage`、`exportJobs` 等）；
  * 封装所有底层第三方驱动（SQLite、TanStack AI、Playwright 浏览器自动化、外部招聘网站 API）。

---

## 目录结构

```text
packages/infrastructure/
├── src/
│   ├── store.ts          # SQLite 统一门面仓储实现 (SqliteStore)：实现 RuntimeStorePort、JobBatchStorePort、JobStorePort、CompanyStorePort、RecommendationStorePort
│   ├── model.ts          # 大模型技术适配：TanStack AI 协议集成、连接池重试、流式转换
│   ├── browser.ts        # 浏览器自动化驱动：Playwright 页面操作、网络请求窃听 (interceptNetworkJobs)、接管判定
│   ├── seeds/            # 预置种子目录：200 家科技大厂权威官方招聘入口 (companies.json)
│   └── automation/       # 复杂表单自动化子规范 (对齐 contracts 移植)
└── test/                 # SQLite 实体读写、模型 Mock 调用、浏览器驱动隔离单测
```

---

## 核心机制

### 持久存储

* **统一门面设计**：采用统一仓储类 `SqliteStore`（兼容别名 `SqliteRuntimeStore`）实现全量存储端口，单实例持有 SQLite 数据库句柄，杜绝跨连接抢占写锁。

#### 并发原则
* **WAL 模式并发**：启用 SQLite WAL 模式，确保并发读写互不阻塞；
* **短事务硬约束**：读写操作严禁长期持有事务锁，写操作完成后立即释放；
* **四项原子提交**：任务认领或挂起时，单事务内保障 `Checkpoint` + `Task` + `Run` + 租约释放一致落盘。

#### 存储分治
数据库按生命周期划分为七大领域物理表，实现冷热物理隔离：

| 领域划分 | 物理表名 | 归属实体 | 核心索引约束 | 职责定位 |
| :--- | :--- | :--- | :--- | :--- |
| **偏好意向域** | `preferences` | 动态偏好提示词（`Preference`） | 主键 `id`，`version` 排序索引 | 存储随对话/反馈高频调整的求职偏好提示词（目标岗位、城市、排斥规则）。 |
| **个人简历域** | `resumes` | 客观个人简历（`Resume`） | 主键 `id`，`version` 排序索引 | 存储相对稳定的客观经历、学历、项目与技能事实。 |
| **长期资产域** | `companies` | 科技企业权威招聘门户实体（`CompanyDirectory`） | 主键 `id`，主名称唯一索引 `name`，`last_searched_at` 轮询索引 | 承载企业别名、校招/社招官方入口、认证状态与探索频次时间戳。 |
| **岗位检索域** | `jobs` | 结构化岗位实体（`Job`） | 唯一索引 `(company, platform_job_id)`、`content_hash`，检索复合索引 | 支撑多维条件筛选、去重及 hash 路由直达投递。 |
| **推荐结果域** | `recommendations` | 岗位推荐实体（`Recommendation`） | 主键 `id`，`(status, score DESC)` 索引，`job_id` 外键索引 | 承载重排匹配分、推荐理由及状态机（`PENDING`、`VIEWED`、`ACHIEVED`）。 |
| **运行调度域** | `runtime_records` | `task`, `run`, `checkpoint`, `toolExecution` | 主键 `(kind, id)`，`task_id` 独立索引，`task_type` 生成列索引 | 热数据高频写；支持双队列任务调度、单事务提交与毫秒级清理。 |
| **抓取采集域** | `collection_batches` | `jobBatch`, `jobExport` | 主键 `(kind, id)`，加 `(task_id, company)` 复合索引 | 爬取中间快照与两阶段导出日志，防整库空间膨胀。 |

#### 生命周期
* **物理隔离清理**：运行轨迹重置仅清空 `runtime_records` 与 `collection_batches`，严禁触碰 `preferences`、`resumes`、`companies`、`jobs` 与 `recommendations`；
* **安全热备翻新**：先执行一致性热备并核验完整性，再执行事务清理；
* **运行互斥防护**：存在处于 `RUNNING` 状态的任务时强行阻断数据翻新。

---

### 目录机制

#### 结构定义

企业招聘目录表 `companies` 独立物理建表，严格约束类型与索引：

```sql
CREATE TABLE IF NOT EXISTS companies (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL UNIQUE,
  aliases_json TEXT NOT NULL DEFAULT '[]',
  campus_url TEXT,
  social_url TEXT,
  status TEXT NOT NULL DEFAULT 'VERIFIED',
  last_searched_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_companies_name ON companies(name);
CREATE INDEX IF NOT EXISTS idx_companies_search_schedule ON companies(last_searched_at ASC, status);
```

#### 别名检索

为支持用户和 Agent 使用简称、缩写命中权威入口（如输入“阿里”或“淘宝”均能召回“阿里巴巴”），检索层结合 SQLite `json_each` 实现索引化查询：

```sql
SELECT * FROM companies 
WHERE name = ? 
   OR EXISTS (SELECT 1 FROM json_each(companies.aliases_json) WHERE value = ?);
```

#### 种子预置
* 仓储初始化或检测到 `companies` 空表时，自动从预置种子源（200 家核心科技大厂基础数据）执行幂等批量灌库；
* 预置数据标定 `status = 'VERIFIED'`，附带权威校招/社招直达链接。

#### 动态扩充
* 当 SearchAgent 通过 `webSearch` 在线探索发现未知企业官方门户且验证有效时，由工具内部调用 `CompanyStorePort.registerCompany` 自动回写；
* 支持幂等更新：若企业已存在，则合并别名列表并更新招聘入口与时间戳，实现目录自成长。

---

### 推荐机制

#### 结构定义

推荐结果表 `recommendations` 独立物理建表，严格管理匹配分值与状态：

```sql
CREATE TABLE IF NOT EXISTS recommendations (
  id TEXT PRIMARY KEY NOT NULL,
  job_id TEXT NOT NULL,
  task_id TEXT,
  score REAL NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY(job_id) REFERENCES jobs(id)
);

CREATE INDEX IF NOT EXISTS idx_recommendations_query ON recommendations(status, score DESC);
CREATE INDEX IF NOT EXISTS idx_recommendations_job_id ON recommendations(job_id);
```

#### 状态流转
* **`PENDING`**：算法评估推荐入库，等待前台用户审阅；
* **`VIEWED`**：前台用户已查阅或划走该推荐（不再于当前批次重复推荐）；
* **`ACHIEVED`**：**用户已经投了简历**（正向闭环达成，避免同岗位重复推荐）。

#### 记忆过滤
* 调度器在执行记忆重写与推荐过滤时，提取已标记为 `ACHIEVED` 的岗位拼入已投排除名单；用户对推荐岗位表达不满或排斥时，通过更新 `preferences` 偏好提示词实现泛化过滤，而非给单条岗位打硬排斥标签。

#### 记忆分层
仓储层对应记忆系统的四层拓扑结构：
* **长期资产记忆**：`preferences`（动态求职偏好提示词）与 `resumes`（客观个人简历）；
* **决策反馈记忆**：`recommendations`（`ACHIEVED` 已投闭环、`VIEWED` 已阅划走）；
* **探索轮询记忆**：`companies`（`last_searched_at` 时间戳）与 `jobs`（`content_hash` 指纹去重）；
* **短期工作记忆**：`runtime_records`（`Checkpoint` 会话快照与 `ToolExecution` 幂等回执）。

---

### 调度存储

`runtime_records` 表承载双队列（`mainQueue` 与 `backgroundQueue`）的高性能分流调度：

```sql
CREATE TABLE IF NOT EXISTS runtime_records (
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  payload TEXT NOT NULL,
  task_id TEXT GENERATED ALWAYS AS
    (CASE WHEN kind = 'task' THEN id ELSE json_extract(payload, '$.taskId') END) STORED,
  task_type TEXT GENERATED ALWAYS AS
    (CASE WHEN kind = 'task' THEN json_extract(payload, '$.type') ELSE NULL END) STORED,
  PRIMARY KEY (kind, id)
);

CREATE INDEX IF NOT EXISTS runtime_records_task ON runtime_records(task_id);
CREATE INDEX IF NOT EXISTS idx_runtime_records_queue ON runtime_records(task_type, version, id) WHERE kind = 'task';
```

---

### 模型驱动

* **接口实现与协议映射**：实现 `ModelPort` 抽象契约，将领域 `ModelMessage[]` 映射为底层 SDK 支持的标准请求格式；
* **错误重试与超时控制**：封装网络波动与限流（Rate Limit）的指数退避重试，向运行时透传确定的可重试标记。`timeout` 仍为整次调用总时限（默认 90 秒，含内部重试及退避）；`firstByteTimeoutMs` 为每次 HTTP 请求等待首段非空正文的时限（默认 60 秒），响应头不算首包；`idleTimeoutMs` 为正文读取空闲时限（默认 30 秒）。当前 tech20 配置为总计 180 秒、首包 60 秒、空闲 30 秒。
* **取消与失败诊断**：`callModel` 接受可选 `signal`；Runtime 在 Run 到期或身份/租约检查失败时取消实际请求。外部取消不重试；超时由 Runtime 沿用现有三次尝试处理。

---

### 页面采集

当前 `getJobPage` 的 EXTRACT 操作基于实际 DOM，不依赖下述网络窃听接口。模型以最新 `snapshotRef` 和声明式 `rowSelector/fields` 映射指定整页岗位读取，工具验证快照、提取全部匹配记录并先落盘，再返回 `batchRef`、计数和最多三条预览。

`exportJobs` 支持互斥的 `jobs` 与 `batchRefs` 入参。引用模式累计同任务同公司批次：有真实岗位编号时按公司、来源 origin 和编号去重；缺编号时使用公司与完整详情 URL；两者都缺失时使用公司与规范化标题摘要。

#### 编号推导
* **URL 路径识别**：当映射未配置 `platformJobId` 或提取值为空时，优先从岗位的详情 `url` 中解析标准 ATS 编号模式；
* **文本特征识别**：次优从标题或卡片摘要中解析显式编号标记；
* **无伪造设防**：提取结果必须剥离多余符号并进行纯净字符串校验；若均未命中，`platformJobId` 严格保持省略，严禁编造伪造编号。

#### 智能检索
`webSearch` 集成本地权威企业目录前置拦截能力：
* **前置拦截**：若查询语句中识别出已收录企业名称或别名，直接从 `CompanyStorePort` 召回其权威官方入口，标记 `domainMatch = true`, `isJobHub = true`，耗时 `<5ms` 且零网络 IO；
* **穿透保底**：若本地未收录，平滑穿透调用底层搜索引擎执行全网在线发现。

---

### 渠道清洗

* **受信任数据源清洗**：对接合法公开渠道（如 Greenhouse Boards API），执行结构化字段提取与内容清洗，输出标准化 `SourceReadOutput`。

---

## 验收准则

### 仓储验收

1. **AC-INFRA-01 (存储端口契约遵从性)**：
   * `store.ts` 导出的仓储实现必须完整覆盖 `RuntimeStorePort`、`CompanyStorePort`、`JobStorePort`、`RecommendationStorePort` 声明的所有持久化方法。
2. **AC-INFRA-02 (原子提交保障)**：
   * 验证任务挂起与终态提交时，`checkpoint`、`task`、`run` 和租约释放处于单个 SQLite 事务中，崩溃恢复时无孤儿数据。
3. **AC-INFRA-03 (七表分治隔离)**：
   * 仓储层基于 `preferences`、`resumes`、`companies`、`jobs`、`recommendations`、`runtime_records`、`collection_batches` 实行物理分治；运行时清理仅限流水与批次表，严禁波及偏好表、简历表与企业表。
4. **AC-INFRA-04 (推荐状态流转)**：
   * `recommendations` 表精确区分 `PENDING`、`VIEWED` 与 `ACHIEVED`（已投递），支持基于索引的高速已投排除提取。
5. **AC-INFRA-05 (企业目录轮询调度)**：
   * `companies` 表支持通过 `last_searched_at` 时间戳追踪探索历史，支撑后台调度器以最久未探索优先策略进行轮询探测。
