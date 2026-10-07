# 接口契约

唯一 schema 来源：`packages/contracts/src/`。时间是 UTC ISO 8601，版本是正整数，实体 ID 和 operationId 使用 UUID。跨实体和状态规则定义在 `packages/contracts/src/policies/index.ts`，由相应服务执行；schema 解析不能替代这些校验。

业务写命令：`{ operationId, expectedVersion?, input }`。连接、配置、备份、presence 和投递回执保留各自的请求结构。成功返回 `{ ok: true, data, requestId }`，失败返回 `{ ok: false, error: { code, message, retryable, currentVersion? }, requestId }`。重复 operationId 复用保存的结果，同 ID 不同内容返回 OPERATION_CONFLICT。

**实现状态**：本次补全的是规范要求；新增 schema 和 policy 导出不代表运行中的服务已遵守。业务修复属于下一阶段，未落实项及验收场景列在文末。

本文与 `docs/contract-boundaries.md` 共同定义契约：后者补齐用户输入／选项、各 API 成功数据、工具失败、招聘链接和 JD 来源边界。当前状态为**待冻结候选**，本轮不自动标记已冻结。

“辅助填写网申表单”的材料 v2 候选另见 `docs/form-material-contracts.md`：简历正文、逐字段答案、缺失回填、复制及文件导出分轨。候选 schema、工具与 API 尚未激活，不能将本文既有 v1 材料接口误认为已支持结构化填表。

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

### 请求类别

| 类别           | 适用接口                                                                                        | 请求契约                                                |
| -------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| 业务命令       | 路由表中除设备连接、投递回执和备份外的 POST；含设备 revoke、triggers/scan、work-items/:id/retry | common/command；幂等回执                                |
| 设备连接       | devices/bootstrap、devices/pair-code、devices/pair                                              | api/bootstrapInput、pairInput；pair-code 无正文要求     |
| 配置与连接状态 | system/model、devices/presence                                                                  | modelConfigurationInput；presence 保留 `{ subjectId? }` |
| 投递回执       | notifications/deliveries/:id                                                                    | api/deliveryAcknowledgeInput：`{ sent: boolean }`       |
| 备份           | system/backup                                                                                   | 无正文要求；返回 `{ path }`，不承诺 operationId 幂等    |
| 读取           | 所有 GET                                                                                        | 无命令信封；投递领取 GET 保留现有租约副作用             |

### C-API-01：业务命令幂等

定义：`common/command`、`policies/apiPolicy`。适用于业务命令，包括 `POST /triggers/scan`。

operationId 在实例内全局唯一；摘要包含 action、target、expectedVersion、input。业务效果与成功回执一致提交后才算成功；重复相同命令返回原 data，requestId 可重新生成。并发相同命令只执行一次，同 ID 不同内容返回 `OPERATION_CONFLICT`（409），不得产生新效果。失败不得保存为成功回执，同 ID 同内容可以重试。摘要保持现有 JSON 序列化语义，本轮不引入键顺序规范化。

### C-API-02：响应信封与正文上限

定义：`common/apiResultSchema`、`policies/apiPolicy`。适用于全部普通 JSON API 响应；SSE 使用自身事件契约。

HTTP 2xx 必须使用成功信封，HTTP 4xx/5xx 必须使用失败信封。requestId 为 UUID。正文最多 1,000,000 字节，按实际读取字节累计；无 Content-Length、分块传输和虚报长度均不能绕过上限。超限在执行业务前返回 413、`REQUEST_TOO_LARGE`、retryable=false。HTTP 适配器负责状态码与信封一致性，客户端不得把非 2xx 识别为成功。

### C-DEVICE-01：配对代次、有效期与尝试限制

定义：`api/bootstrapInput`、`pairInput`、`deviceConnectionOutput`、`pairCodeOutput`、`policies/pairingPolicy`。

保留请求中的 code 字符串、name 与默认 WEB kind；服务端生成六位配对码，输出 UTC expiresAt。每个配对码代次五分钟有效，now >= expiresAt 时失效。生成新码使旧码失效，并为新代次建立新计数；计数键为代次与服务端识别的 IP。每次进入配对处理均计一次尝试，包括输入错误；前十次允许校验，第十一次返回 `PAIR_LIMIT`（429）。新代次或旧代次到期解除旧计数影响，到期计数可清理。错误或过期码返回 `PAIR_EXPIRED`（400）；成功消费该码，不得再次配对。限流 retryable=false 表示不应原样盲重试，生成新码后可重新尝试。

`POST /system/model` 接收 `{ key, model, baseUrl }`，保存后使后续 Run 使用新连接。返回连接状态与模型名称，不返回密钥；当前模型请求使用调用开始时的配置快照。`POST /work-items/:id/retry` 使用命令信封，将失败工作重新排队并重新建立上下文；进程中断的自动恢复沿用完整检查点。

## 交互和通知

卡片绑定 subject 及版本，选项绑定服务端 intent。提交记录为 Response；查看通知只更新 seenAt，处理卡片更新 handledAt。卡片或业务对象变化后旧卡失效。

岗位兴趣与处理状态分开，Offer 态度与决定分开。scope 默认为 SUBJECT，扩大范围生成待确认画像提案。

通知有逻辑 Notification 和通道 Delivery。领取时预留配额与 30 秒投递租约，收到系统发送回执后记录 SENT。当前事项可见时只更新窗口。免打扰、配额和期限规则保存在 SQLite。

## 工具

`get_profile`、`get_job`、`get_application_context`、`list_evidence`、`read_public_source`、`save_assessment`、`save_draft`、`propose_profile_change`、`present_interaction`、`save_follow_up`。

每个工具在 contracts/tools 定义输入输出 schema、说明、读写类别、所属工作流、超时和幂等策略。公开来源读取超时为 15 秒，本地工具为 5 秒；同步事务依赖数据库的 5 秒锁等待上限。Agent 注入工作上下文，application 的 AgentToolService 验证对象版本并提交业务操作，infrastructure 完成外部访问。回执按 WorkItem、callId 和输入摘要保存，恢复时复用已提交结果。

### C-EVIDENCE-01：证据归属、范围与用途

定义：`domain/career/evidenceSchema`、`tools/toolSpecs`、`policies/evidencePolicy` 与 `evidenceUsePolicy`。适用于 get_profile、list_evidence、save_assessment、save_draft、propose_profile_change 和画像确认。

读取时省略 subjectId 使用当前 WorkItem 上下文，不表示读取全部。显式对象只能属于当前工作关联集合：当前 subject、职业画像及沿业务外键可达的岗位、机会、准备任务、申请；Offer 工作还包括当前 Offer。不包括其他任务、申请或同一申请下的其他 Offer。关联集合由 application 解析，不能由模型传入对象自行扩大。无关显式对象返回 `SUBJECT_MISMATCH`。

“沿业务外键可达”只限 `policies/boundaries.ts` 的 relatedSubjectPaths 所列路径，逐种 subject 的表见 `docs/contract-boundaries.md`；不得遍历整个关系图或按共同岗位扩大集合。

SUBJECT 证据仅作用于绑定事项；JOB_SEARCH 证据作用于当前求职过程；LONG_TERM 证据作用于长期资料。当前实例只有一个求职过程，未来多求职过程必须先扩展归属契约。反馈证据的 subjectId 指向 Feedback，必须通过 Feedback.subject 解析实际事项；缺失绑定或关联对象时不能当作全局证据。非反馈的 SUBJECT 证据使用现有 subjectId 绑定业务对象。本轮不新增必填字段、不迁移历史数据。

| 用途                      | 可引用来源                   | 附加约束                                                                       |
| ------------------------- | ---------------------------- | ------------------------------------------------------------------------------ |
| ASSESSMENT 岗位判断       | USER、PROFILE_TEXT、FEEDBACK | 相关且未撤销，偏好与职业事实分开；反馈不能证明经历                             |
| DRAFT_FACT 材料职业事实   | PROFILE_TEXT；USER           | 用户原文需确实支持事实；USER 必须是已确认画像中 fact/capability 条目引用的依据 |
| PROFILE_PROPOSAL 画像提案 | USER、PROFILE_TEXT、FEEDBACK | 反馈可支持偏好提案，不能转换为经历事实；扩大 scope 等待明确确认                |

MODEL 来源不可作为上述用途的事实或偏好依据。通过来源矩阵只是必要条件，仍须检查语义用途、归属和 scope。无效来源返回 `EVIDENCE_SOURCE_NOT_ALLOWED`，跨范围返回 `EVIDENCE_SCOPE_MISMATCH`，撤销证据返回 `EVIDENCE_REVOKED`；未知 ID 沿用 `NOT_FOUND`。事实依据不足时写入 missing，不编造事实或证据。本轮不引入逐句引用字段，不能声称仅凭 evidenceIds 已完成事实核验。

### C-PROFILE-01：画像提案的确认边界

定义：`domain/career/proposalSchema`、`interaction/respondInput`、`tools/propose_profile_change`、`policies/evidencePolicy`。

提出修改及确认提交均校验证据有效性、归属和目标 scope。提案阶段允许提出范围扩大，但不能提前将 SUBJECT 证据当作全局偏好；只有用户明确确认这份提案后才可写入目标范围的画像条目，原证据绑定保留。扩大范围只授权提案中列出的条目，不授权其他工具泛用该原始证据。

确认时复验画像版本、OPEN 提案状态和全部引用依据。证据被撤销返回 `EVIDENCE_REVOKED`（409）；校验失败不提交画像、提案状态、Response 或卡片状态，卡片保持可处理。直接 profile/confirm 的用户自述仍允许按既有方式生成 USER 依据，不因本轮新增规则拒绝空 evidenceIds；Agent 提案的事实和能力条目必须提供实际用户依据。

### C-RUNTIME-01：等待输入与恢复一致性

定义：`domain/runtime/checkpointSchema`、`policies/recoveryPolicy`；完整恢复顺序见 `docs/agent-runtime.md`。

阻塞卡必须绑定当前 WorkItem、状态 OPEN、未过期、subject 仍有效且版本匹配；普通未绑定 WorkItem 的机会展示卡不阻塞。恢复优先处理取消和代次失效，再复用回执完成待执行工具，在模型调用或完成工作前检查阻塞卡。存在阻塞卡时进入 WAITING_INPUT，保存检查点与工作／Run 状态并释放租约；上述本地状态一致提交。旧 MODEL/DONE 检查点也不能跳过检查。

### C-DELIVERY-01：投递租约与终态回执

定义：`events/deliverySchema`、`api/deliveryAcknowledgeInput`、`policies/deliveryPolicy`。

首次回执只允许所属设备、仍处于 CLAIMED 且 now < leaseUntil 的 Delivery 转为 SENT 或 FAILED。检查顺序：设备归属 → 终态重放／冲突 → 租约 → 通知当前状态 → 一致提交。错误设备返回 `DELIVERY_DEVICE_MISMATCH`（403）；到期或过期的首次回执返回 `DELIVERY_LEASE_EXPIRED`（409），不改变记录。

SENT 与 FAILED 为终态。相同结果重复回执即使租约已过期，也返回保存的 Delivery，不更新版本、通知或配额；相反结果返回 `DELIVERY_STATE_CONFLICT`（409）。配额由有效 CLAIMED 与 SENT 记录计算，回执不得额外重复计数。

通知已 CANCELLED 或 handledAt 已设置时，有效回执仍可记录实际 SENT/FAILED，但不得恢复为 DELIVERED、清除 handledAt 或再次触发提醒。新领取使用新 Delivery ID，旧 ID 不能确认新租约；成功回执与通知更新同事务提交。

## 下一阶段实现与验收

下表均为待落实要求，不是已通过的业务验证。本轮仅验证 schema 和规则定义。

| 契约          | 尚未落实的实现                                   | 下一阶段验收条件                                                                                                 |
| ------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| C-API-01      | HTTP 扫描入口未保存命令回执                      | 同命令在扫描完成后重放不再扫描；并发只一次；同 ID 改输入冲突；失败后同内容可重试                                 |
| C-API-02      | 413 成功信封、只依赖长度头；SDK 未核对 HTTP 成败 | 实际字节恰好上限允许，多一字节拒绝；无长度头及分块请求同样拒绝；413 为失败信封且 SDK 抛错                        |
| C-DEVICE-01   | IP 计数无代次与过期机制                          | 十次后拒绝；新码恢复同 IP；旧码失效；到期边界拒绝；不同 IP 计数隔离                                              |
| C-EVIDENCE-01 | 读取范围和写入用途／归属未完整校验               | 省略对象不读取无关证据；解析 Feedback.subject；另一事项 SUBJECT 反馈不能作为草稿事实；MODEL 来源拒绝             |
| C-PROFILE-01  | 确认时未复验证据                                 | 提案后撤销依据，确认失败且画像、提案、Response、卡片均未提交；明确范围扩大只作用于确认条目                       |
| C-RUNTIME-01  | MODEL 检查点至 WAITING_INPUT 之间有中断窗口      | 工具提交后、等待状态提交前中断，恢复不调用模型、不误标成功；检查旧 MODEL/DONE；取消优先；普通机会卡不阻塞        |
| C-DELIVERY-01 | 回执缺少租约与终态约束                           | 到期首次回执拒绝；相同终态重复无副作用；相反回执冲突；错误设备拒绝；取消通知不复活；重新领取后旧回执不影响新租约 |

错误的状态码与 retryable 值以 `policies/contractErrors` 为准。retryable=false 表示原请求不能直接盲重试，用户刷新版本、生成新配对码或重新领取后可提交新请求。

新增边界的待实现项见 `docs/contract-boundaries.md` 文末；两份验收表都属于下一阶段工作。
