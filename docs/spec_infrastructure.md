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

### 3.2 大模型协议驱动与连接管理 (`model.ts`)

* **接口实现与协议映射**：实现 `ModelPort` 抽象契约，将领域 `ModelMessage[]` 映射为底层 SDK 支持的标准请求格式；
* **错误重试与超时控制**：封装网络波动与限流（Rate Limit）的指数退避重试，向运行时透传确定的可重试标记。

### 3.3 浏览器自动化与网络请求窃听 (`browser.ts`)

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
