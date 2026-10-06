# 项目架构

目录先表达应用与 Agent，再展开 contracts、domain、application 与基础设施。代码遵循相反的依赖落地顺序：契约→领域→用例→存储→运行时→界面。

## 当前代码入口

```text
apps/
  server/src/bootstrap/       启动、单实例锁、配置、轮转日志
  server/src/http/            请求校验、设备连接、业务命令、SSE
  server/src/scheduler/       来源、期限、领取、续租与恢复
  web/src/shell/              当前事项、辅助输入、资料和设置
  web/src/cards/              结构化决策卡
  web/src/platform/           Web 与桌面平台调用
  desktop/src/main/          后端子进程、窗口、托盘、通知与文件
  desktop/src/preload/       四个受限 IPC 能力
packages/
  agent/src/runtime/         Run、Step、预算、检查点、取消与恢复
  agent/src/workflows/       两条工作流的行为定义
  agent/src/context/         版本快照、证据检索、上下文裁剪
  agent/src/memory/          会话摘要与覆盖范围
  agent/src/tools/           工具权限、超时、回执与执行代次
  application/src/services/ career、agent-tools、notifications
  application/src/ports/    store、model、source
  contracts/src/            公共类型、领域、API、事件、交互、工具
  domain/src/               画像、机会、准备、Offer、通知规则
  infrastructure/src/      SQLite、模型、来源、AG-UI 事件
  sdk/src/                  校验后的 API 客户端、同步、订阅
  ui/src/                   Modal 与状态展示组件
```

Session 绑定与消息命令在 CareerService 中，准备、申请和 Offer 共享准备 Session；检查点暂由 runtime 内部函数组织。工具的业务写入在 AgentToolService 中，Agent 不直接修改画像、材料、申请和 Offer。材料文本保存在 SQLite 的 Artifact 中，用户通过平台能力另存文件。上述入口对应当前实现，计划中的更细目录在模块扩大时拆分。

| 模块           | 对外能力                             | 依赖                           |
| -------------- | ------------------------------------ | ------------------------------ |
| contracts      | schema、DTO、命令、工具参数          | Zod                            |
| domain         | 状态转换、兴趣与决定、通知时区       | contracts                      |
| application    | 命令处理、版本、幂等、事务           | domain、contracts、端口        |
| agent          | 工作流、Run 循环、检查点、上下文     | application、contracts、domain |
| infrastructure | SQLite、TanStack、Greenhouse、事件流 | 各端口及 contracts             |
| server         | Hono、Scheduler、依赖组装            | 上述模块                       |
| sdk            | 请求、同步与执行订阅                 | contracts                      |
| ui             | 展示组件                             | React                          |
| Web／Windows   | 单窗口与平台能力                     | sdk、ui、contracts             |

SQLite 的实体 Repository 将结构化 DTO 存为独立 kind 的 JSON 行，schema 在读写时验证。版本、操作回执与事件序号使用独立列／表；业务 DTO 与数据库 Row 分开。现阶段按 kind/id 查询，单人数据量下便于保持清晰类型。需要扩大数据量时再为筛选字段增加索引列。

同一实例只有一个数据库拥有者和两个最多并发的 Run。调度器与 API 位于一个进程，事务只包括本地状态提交。日志不承担业务持久化。Heartbeat 更新租约，不追加业务事件。

窗口通过 SDK 查询 schema 校验后的 state；执行文本通过 SSE 展示。Electron preload 提供四类平台能力：选择文本、保存材料、打开 HTTPS 页面、发送通知。

模块依赖检查见 `tests/architecture/dependencies.test.ts`。实际工作区 package manifest 和锁文件统一依赖版本，日常检查使用 `pnpm check`。
