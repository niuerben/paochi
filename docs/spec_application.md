# 模块规范：application 应用服务包 (spec_application.md)

## 1. 模块定位与职责
* **物理位置**：`packages/application/`
* **定位**：全系统的**层2用例编排层**。
* **核心职责**：
  * 实现具体的系统用例（Use Cases），协调领域模型与基础设施。
  * 定义依赖倒置端口（Ports / Interfaces），使业务用例与具体的持久化驱动（SQLite）和大模型服务完全解耦。

---

## 2. 内部结构与职责

```text
packages/application/
├── src/
│   ├── ports/            # 依赖抽象端口定义 (依赖倒置)
│   │   ├── store.ts      # 实体仓储接口 (Repository Ports: JobStore, ProfileStore, TaskStore 等)
│   │   ├── model.ts      # 模型驱动接口 (ModelPort: 生成分析、结构化提取能力)
│   │   └── source.ts     # 外部招聘源爬取接口 (SourcePort)
│   ├── services/         # 核心用例编排服务
│   │   ├── career.ts     # 求职主用例服务 (CareerService: 岗位录入、机会确认、投递状态更新)
│   │   ├── agent-tools.ts# 工具用例服务 (AgentToolService: 为 Agent 暴露业务读写用例)
│   │   └── notifications.ts # 通知派发用例 (NotificationService: 调度下发与免打扰过滤)
│   └── index.ts          # 导出公共服务类与端口定义
└── test/                 # 基于 Mock 端口的用例编排与事务测试
```

---

## 3. 设计规范

1. **零具体实现依赖**：本包**绝不直接引用** `better-sqlite3`、`playwright` 或外部大模型 SDK，只引用 `src/ports/` 中定义的抽象 Interface。
2. **命令处理原则**：
   * 所有 Service 方法必须校验入参的 `operationId` 与版本号；
   * 采用 Unit of Work 模式，确保业务修改与领域事件在同一事务边界提交。
