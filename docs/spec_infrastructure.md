# 模块规范：infrastructure 基础设施包 (spec_infrastructure.md)

## 1. 模块定位与职责

* **物理位置**：`packages/infrastructure/`
* **定位**：全系统的**层3外设适配器**。
* **核心职责**：
  * 实现 `@paochi/contracts` 声明的所有基础设施抽象端口（`RuntimeStorePort`、`ModelPort` 等）与独立驱动函数（`getJobPage`、`exportJobs` 等）。
  * 封装所有具体的底层第三方驱动（SQLite、TanStack AI、Playwright 浏览器自动化、外部招聘网站 API）。

---

## 2. 内部结构划分

```text
packages/infrastructure/
├── src/
│   ├── store.ts          # SQLite 数据库仓储实现：短事务、WAL 模式配置、Task/Run/Checkpoint 持久化
│   ├── model.ts          # 大模型技术适配：TanStack AI 协议集成、连接池重试与流式转换
│   ├── browser.ts        # 浏览器自动化驱动：Playwright 页面操作、网络请求窃听 (interceptNetworkJobs)、接管判定
│   ├── sources.ts        # 招聘源平台适配器：Greenhouse Boards API 接入与 HTML 清洗
│   ├── index.ts          # 仓储与外设工厂导出入口
│   └── automation/       # 复杂表单自动化子规范 (对齐 contracts 移植)
└── test/                 # SQLite 实体读写、模型 Mock 调用、浏览器驱动隔离单测
```

---

## 3. 核心机制

### 3.1 数据库单实例与短事务 (`store.ts`)

* **WAL 模式并发安全**：启用 SQLite WAL 模式，确保并发读写不发生阻塞；
* **短事务写锁约束**：所有读写操作严禁长期持有事务锁，写操作完成后立即释放连接；
* **四项同事务原子提交**：在处理任务挂起或认领时，必须在单事务内保证 `Checkpoint` + `Task` + `Run` + 租约释放的一致性落盘。
* **当前实现**：`SqliteRuntimeStore` 使用 Node 内置 `node:sqlite`，默认写入 `data/app.sqlite` 的 `entities` 表。Task、Run、Checkpoint、ToolExecution 按当前契约持久化；旧 `workItemId` 数据不自动解释为新 `taskId`。
* **批次与文件恢复**：`JobBatchStorePort` 保存任务隔离的完整岗位批次和 `JobExport` 文件记录。导出前保存 PREPARED（新摘要及上一份文件摘要），原子替换文件后保存 COMMITTED；重放核对文件摘要，拒绝跨任务覆盖及覆盖外部改动。
* **运行时翻新**：先使用 SQLite 一致性备份并执行完整性检查，再在事务中清理旧运行轨迹；保留画像、证据、会话、消息及旧业务 Task，不清空整库。存在 RUNNING 任务时不执行翻新。

### 3.2 大模型协议驱动与连接管理 (`model.ts`)

* **接口实现与协议映射**：实现 `ModelPort` 抽象契约，将领域 `ModelMessage[]` 映射为底层 SDK 支持的标准请求格式；
* **错误重试与超时控制**：封装网络波动与限流（Rate Limit）的指数退避重试，向运行时透传确定的可重试标记。`timeout` 仍为整次调用总时限（默认 90 秒，含内部重试及退避）；`firstByteTimeoutMs` 为每次 HTTP 请求等待首段非空正文的时限（默认 60 秒），响应头不算首包；`idleTimeoutMs` 为正文读取空闲时限（默认 30 秒），任何非空数据块均刷新，包括 SSE 心跳和推理事件。总时限不刷新。三种协议及非流式正文均遵守这些限制，失败不交付残缺输出。当前 tech20 配置为总计 180 秒、首包 60 秒、空闲 30 秒。
* **取消与失败诊断**：`callModel` 接受可选 `signal`；Runtime 在 Run 到期或身份/租约检查失败时取消实际请求。外部取消不重试；超时由 Runtime 沿用现有三次尝试处理。错误通过 `cause` 保留底层异常，通过 `diagnostic` 提供超时类别、HTTP 尝试序号、总/单次耗时、首包耗时、距最后接收数据时长、接收字节数、已解析文本/工具参数字符数、HTTP 状态及异常名称/错误码。接收统计按 HTTP 尝试重置。Runtime 逐次记录安全诊断，耗尽时记录最后一次失败；不记录密钥、正文或完整模型输出。Task/Run 保留原错误码，数据库结构不变。请求结束须清理 reader、计时器及取消监听。

### 3.3 浏览器自动化与网络请求窃听 (`browser.ts`)

当前 `getJobPage` 的 EXTRACT 操作基于实际 DOM，不依赖下述网络窃听接口。模型以最新 `snapshotRef` 和声明式 `rowSelector/fields` 映射指定整页岗位读取，工具验证快照、提取全部匹配记录并先落盘，再返回 `batchRef`、计数和最多三条预览。映射不接受脚本；无效记录单独计数，不伪造必填字段。

`exportJobs` 支持互斥的 `jobs` 与 `batchRefs` 入参。引用模式累计同任务同公司批次：有真实岗位编号时按公司、来源 origin 和编号去重；缺编号时使用公司与完整详情 URL；两者都缺失时使用公司与规范化标题摘要。兜底标识不写入 `platformJobId`。以临时文件原子替换导出；成功回执返回累计条数、新增条数和批次引用，不回传完整文件内容。`collectionStatus=PARTIAL` 表示已有页交付，`COMPLETE` 只能在确认分页遍历结束后使用。

#### 3.3.1 编号推导

在 `getJobPage(EXTRACT)` 执行链路中，针对列表页卡片缺少独立编号节点的场景，抽取器执行严格防伪且确定性的真实编号推导：
* **URL 路径识别**：当映射未配置 `platformJobId` 或提取值为空时，优先从岗位的详情 `url` 中解析标准 ATS 编号模式，包括但不限于 `/position/(\d+)`（如阿里等）、`/(?:job|jobs)/([a-fA-F0-9-]{36}|[A-Za-z0-9]+)`（如 Moka、飞书等）以及查询参数 `(?:jobId|id)=(\w+)`；
* **文本特征识别**：次优从标题或卡片摘要中解析显式编号标记，包括末尾括号编号 `\((?:J|REQ-)?(\d+)\)`（如讯飞等）及特征前缀 `职位\s*ID[：:]\s*([A-Za-z0-9]+)`（如商汤等）；
* **无伪造设防**：提取结果必须剥离多余符号并进行纯净字符串校验；若上述两层特征均未命中，`platformJobId` 必须严格保持省略/为空，严禁截取标题或编造伪造编号。

任务绑定的页面不设 60 秒闲置回收；公司处理结束可按其 pageRef 释放，任务终态释放剩余页面。独立调用仍保留闲置回收。快照在一次浏览器求值中读取正文、元素元数据和节点引用，不等待整个 DOM 静止；EXTRACT 校验任务归属、最新 snapshotRef 和导航状态后批量读取当前列表，容忍无关动画，不接受过期快照或跨任务引用。

* **网络请求窃听 (Network Interception)**：针对 SPA 单页应用与动态反爬页面，通过 `page.waitForResponse` 在网络层直接拦截目标 API 结构化 JSON 响应，绕过脆弱冗余的 DOM 解析；
* **泥泞环境接管感知**：在页面加载或交互中感知扫码、滑块拦截、短信接码或风控拦截，返回标准 `NEED_TAKEOVER` 状态及原因，绝不盲目重试或卡死进程；
* **会话与 Profile 持久化**：支持挂载本地用户 Chrome Profile 与 Cookie 池，实现免重复扫码与会话自愈。

### 3.4 公开招聘源适配 (`sources.ts`)

* **受信任数据源清洗**：对接合法公开渠道（如 Greenhouse Boards API），执行结构化字段提取与内容清洗，输出标准化 `SourceReadOutput`。

---

## 4. 验收准则

### 4.1 基础设施验收准则 (Infrastructure Acceptance Criteria)

1. **AC-INFRA-01 (存储端口契约遵从性)**：
   * `store.ts` 导出的仓储实现必须完整覆盖 `RuntimeStorePort` 声明的所有持久化方法，且通过纯内存/独立 SQLite 单测套件。
2. **AC-INFRA-02 (四项原子提交保障)**：
   * 验证任务挂起与终态提交时，`checkpoint`、`task`、`run` 和租约释放必须处于单个 SQLite 事务中，崩溃恢复时无孤儿数据。
3. **AC-INFRA-03 (网络窃听精准提取)**：
   * `interceptNetworkJobs` 必须能根据 `urlPattern` 准确定位 XHR/Fetch 响应，并在指定超时前返回反序列化合法的 JSON 载荷；超时安全返回 `TIMED_OUT`。
4. **AC-INFRA-04 (阻碍与接管感知)**：
   * 遭遇 403 重定向、验证码挑战或风控页面时，浏览器驱动必须识别阻碍并向端口输出 `NEED_TAKEOVER` 及对应原因枚举，禁止抛出未捕获异常。
5. **AC-INFRA-05 (双层消息物理隔离)**：
   * 运行时 Checkpoint 的 `ModelMessage` 专属于运行态表，界面 `Message` 专属于展示表，二者物理隔离，遵循双层消息职责边界。
