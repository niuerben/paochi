# 接口契约

唯一 schema 来源：`packages/contracts/src/`。时间是 UTC ISO 8601，版本是正整数，实体 ID 和 operationId 使用 UUID。

写请求：`{ operationId, expectedVersion?, input }`。成功返回 `{ ok: true, data, requestId }`，失败返回 `{ ok: false, error: { code, message, retryable, currentVersion? }, requestId }`。重复 operationId 复用保存的结果，同 ID 不同内容返回 OPERATION_CONFLICT。

## 路由

| 方法与路径（前缀 /api/v1）            | 输入                                           |
| ------------------------------------- | ---------------------------------------------- |
| POST /devices/bootstrap               | 本机客户端 kind                                |
| POST /devices/pair-code               | 创建五分钟有效配对码                           |
| POST /devices/pair                    | code、name、kind                               |
| POST /devices/:id/revoke              | 命令                                           |
| GET /system/state                     | 全量公开 DTO，SDK 校验                         |
| POST /profile/import                  | text                                           |
| POST /profile/confirm                 | entries + expectedVersion                      |
| POST /jobs/import                     | title、company、text、可选 url/location/salary |
| POST /opportunities/:id/feedback      | action、text、reasons、scope                   |
| POST /opportunities/:id/prepare       | 当前 opportunity 版本                          |
| POST /interactions/:id/respond        | optionId 或 text、scope、confirmed             |
| POST /artifacts/:id/edit              | text、missing                                  |
| POST /tasks/:id/open                  | 当前 task 版本                                 |
| POST /applications/:id/follow-up      | status、evidence                               |
| POST /applications/:id/offers         | title、conditions、evidence                    |
| POST /sessions/messages               | text、可选 subject                             |
| POST /work-items/:id/cancel           | 当前 WorkItem 版本                             |
| GET /runs/:id/events                  | AG-UI SSE 与步骤重放                           |
| POST /profile/proposals/:id/undo      | 当前 Proposal 版本                             |
| POST /opportunities/feedback/:id/undo | 当前 Feedback 版本                             |
| POST /notifications/policy            | timezone、免打扰、配额、paused                 |
| POST /notifications/:id/read          | 记录已查看                                     |
| GET /notifications/deliveries         | Windows 设备领取通知                           |
| POST /notifications/deliveries/:id    | sent 回执                                      |
| POST /triggers/:id/update             | enabled、intervalMs                            |
| POST /triggers/scan                   | 手动检查来源                                   |
| GET /sync?after=cursor                | 分页读取已提交事件                             |
| POST /system/backup                   | 一致性快照                                     |

各主要资源支持列表和详情读取。业务命令与工具均保存版本和证据引用；schema 中的 unknown 对象与空字符串分别表示。

`POST /system/model` 接收 `{ key, model, baseUrl }`，保存后使后续 Run 使用新连接。返回连接状态与模型名称，不返回密钥；当前模型请求使用调用开始时的配置快照。`POST /work-items/:id/retry` 使用命令信封，将失败工作重新排队并重新建立上下文；进程中断的自动恢复沿用完整检查点。

## 交互和通知

卡片绑定 subject 及版本，选项绑定服务端 intent。提交记录为 Response；查看通知只更新 seenAt，处理卡片更新 handledAt。卡片或业务对象变化后旧卡失效。

岗位兴趣与处理状态分开，Offer 态度与决定分开。scope 默认为 SUBJECT，扩大范围生成待确认画像提案。

通知有逻辑 Notification 和通道 Delivery。领取时预留配额与 30 秒投递租约，收到系统发送回执后记录 SENT。当前事项可见时只更新窗口。免打扰、配额和期限规则保存在 SQLite。

## 工具

`get_profile`、`get_job`、`get_application_context`、`list_evidence`、`read_public_source`、`save_assessment`、`save_draft`、`propose_profile_change`、`present_interaction`、`save_follow_up`。

每个工具在 contracts/tools 定义输入输出 schema、说明、读写类别、所属工作流、超时和幂等策略。公开来源读取超时为 15 秒，本地工具为 5 秒；同步事务依赖数据库的 5 秒锁等待上限。Agent 注入工作上下文，application 的 AgentToolService 验证对象版本并提交业务操作，infrastructure 完成外部访问。回执按 WorkItem、callId 和输入摘要保存，恢复时复用已提交结果。
