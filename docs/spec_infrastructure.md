# 模块规范：infrastructure 基础设施包 (spec_infrastructure.md)

## 1. 模块定位与职责
* **物理位置**：`packages/infrastructure/`
* **定位**：全系统的**层3外设适配器**。
* **核心职责**：
  * 实现 `packages/application` 声明的所有抽象端口（Ports）。
  * 封装所有具体的底层第三方驱动（SQLite、TanStack AI、Playwright 浏览器自动化、外部招聘网站 API）。

---

## 2. 内部结构与职责

```text
packages/infrastructure/
├── src/
│   ├── sqlite/           # SQLite 数据库仓储实现、短事务、WAL 模式配置与备份
│   ├── model/            # 大模型技术适配：TanStack AI 协议集成与连接池重试
│   ├── browser/          # 浏览器自动化驱动：Playwright 填报、验证码识别接入与回读核验
│   ├── sources/          # 招聘源平台适配器：Greenhouse Boards API 接入与 HTML 清洗
│   ├── ag-ui/            # AG-UI 协议事件适配器
│   └── index.ts          # 仓储与外设工厂导出
└── test/                 # SQLite 实体读写、模型 Mock 调用、浏览器驱动隔离单测
```

---

## 3. 设计规范

1. **数据库单实例与短事务**：
   * 采用 SQLite WAL 模式，所有查询读写严禁长期持有事务锁；写操作完成后立即释放。
2. **持久化模型与入库职责划分**：
   * `Message`（会话消息 DTO，含 `sessionId`、`role`、`text`、`workItemId`）由业务服务（`CareerService`）组装并通过 SQLite 仓储进行持久化入库，界面负责展示；
   * **Agent 运行时引擎绝不负责 Message 的入库存储**，Agent 仅与 `Checkpoint` 内的 `ModelMessage`（大模型协议消息数组）交互。
3. **浏览器驱动隔离**：
   * 页面操作只允许读取 DOM 结构与执行安全控件操作，严格禁止在页面上下文注入未授权的动态执行脚本；
   * 填报操作后必须进行全量真实值回读核验，回读数据大小上限设防（不超过 10,000 Unicode 字符）。
