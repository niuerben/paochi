# 模块规范：sdk 客户端包 (spec_sdk.md)

## 1. 模块定位与职责
* **物理位置**：`packages/sdk/`
* **定位**：前端 UI 与后端 Server 通信的**强类型桥梁客户端**。
* **核心职责**：
  * 封装针对后端 Hono API 的所有 HTTP 请求（Fetch），返回完全符合 Zod Schema 的类型安全响应。
  * 提供 SSE (Server-Sent Events) 执行事件流订阅与数据增量同步客户端。

---

## 2. 内部结构与职责

```text
packages/sdk/
├── src/
│   ├── client.ts         # 类型安全 API 客户端 (包含配对、业务指令、状态轮询)
│   ├── sync.ts           # SSE 实体同步通道订阅器
│   └── index.ts          # 统一 SDK 导出
└── test/                 # SDK 接口请求 Mock 与错误处理单测
```

---

## 3. 设计规范

1. **类型闭环**：SDK 内部直接基于 `@paochi/contracts` 中的 `apiOutputs` 进行输出数据解析，确保服务端返回不合法数据时在 SDK 边界立即捕获，绝不污染前端状态。
2. **连接健壮性**：SSE 客户端必须具备指数退避自动重连机制，并在重连后携带最后接收事件游标（`cursor`）实现增量补齐。
