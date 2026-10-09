# 模块规范：server 后端服务应用 (spec_server.md)

## 1. 模块定位与职责
* **物理位置**：`apps/server/`
* **定位**：后端常驻独立进程，系统运行的装配中枢与调度器宿主。
* **核心职责**：
  * 装配 Application、Agent 与 Infrastructure，对外暴露标准 HTTP API。
  * 运行定时后台调度器（Scheduler），负责招聘源定时爬取、任务分发与心跳续租。
  * 保证本地 SQLite 单实例锁（Instance Lock）与安全运行环境。

---

## 2. 内部结构与职责

```text
apps/server/
├── src/
│   ├── bootstrap/        # 服务启动引导、Lockfile 单实例锁、环境变量加载与轮转日志配置
│   ├── http/             # Hono HTTP 路由分发、请求体防爆校验 (Max Body)、SSE 事件广播端点
│   └── scheduler/        # 调度引擎：定时机会扫描、WorkItem 领取、租约续期与异常崩溃巡检
└── test/                 # HTTP 接口契约校验、SSE 流推送与调度器生命周期测试
```

---

## 3. 设计规范

1. **单实例排他性**：通过 `data/instance.lock` 确保同一时刻本地只有一个 Node.js 后端进程拥有 SQLite 数据库写入权。
2. **请求保护**：强制限制请求 Body 上限（默认 1MB，`REQUEST_TOO_LARGE` 413），所有接口统一使用标准 `apiResultSchema` 响应封装。
