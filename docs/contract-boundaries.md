# 契约边界补全

状态：待冻结候选。本文补充 `docs/contracts.md`，只定义契约，不表示 HTTP、SDK、Agent、来源或平台实现已接入校验。旧实体与请求结构保留；新增边界 schema 应在下一阶段接入。冻结指规范版本稳定，不等同业务验收通过。

## C-INTERACTION-01：用户输入、选项与确认

定义：`contracts/src/interaction/index.ts` 的 intentSchema、cardSchema、newCardSchema、respondInput、responseSchema、interactionSubmissionSchema；`policies/boundaries.ts` 的 interactionPolicy、cardOptionPolicy、confirmationIntents。适用于 interactions/:id/respond。普通聊天使用 api/messageInput，不解释为选项点击。

- optionId 与非空 text 可以同时提交：optionId 决定服务端 intent，text 只是解释、证据或修改要求的补充，不能覆盖 intent。未列入卡片的选项返回 INVALID_OPTION（400）。
- 只有 text 时作为继续对话输入，不能确认材料、申请、画像修改或 Offer 接受／拒绝；即使 confirmed=true 也不产生业务确认。confirmed 只确认本次所选且 requiresConfirmation=true 的选项。
- acceptsText=false 时非空文字一律返回 TEXT_NOT_ALLOWED（400），包括选项附带文字。空白补充视为未填，不拒绝合法选项；纯空白且无选项仍不合法。
- 以服务端提交时刻判断到期，now >= expiresAt 返回 CARD_EXPIRED（409）；无 expiresAt 表示无时间期限。关闭卡返回 CARD_CLOSED（409）。
- 校验顺序固定为卡版本、OPEN 状态、到期、subject 版本、选项和文字、明确确认。业务对象版本冲突沿用 VERSION_CONFLICT；缺少明确确认返回 CONFIRMATION_REQUIRED。所有校验失败均不得保存 Response 或改变卡片／业务状态。
- interactionSubmissionSchema 校验服务端加载的卡片、输入和提交时间；它不是客户端可自报的卡片上下文。卡版本、subject 版本和事务由 application 负责。
- 选项 ID 在同一卡内必须唯一且非空；intent 与 subject/kind 的合法组合由 cardOptionPolicy 固定，确认要求由 confirmationIntents 固定；newCardSchema 验证新卡，违规返回 INVALID_CARD。客户端不得提交任意 intent。历史卡片仍按原实体 schema 读取。

## C-API-03：具体接口的成功数据

定义：`contracts/src/api/outputs.ts` 的 apiOutputs、apiResponseSchema、interactionOutputs。键为“HTTP 方法＋路径模板”，省略 /api/v1。该表覆盖当前 HTTP 应用的全部普通 JSON 路由；列表与详情分别定义，不能将任意对象当作成功 data。

| 接口／类别                                                        | 成功 data                                                                                |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| system/state、system/health、system/model                         | 分别为 stateSchema、health 对象、连接状态及 model/baseUrl；密钥不得返回                  |
| bootstrap、pair、pair-code、presence                              | 设备连接 token/deviceId、配对码及到期时间、`{ updated: true }`                           |
| devices 列表及 revoke                                             | publicDeviceSchema；不返回 tokenHash；仅 bootstrap/pair 可返回连接 token                 |
| profile/import、sessions/messages、work cancel/retry              | WorkItem                                                                                 |
| profile/confirm、proposal undo                                    | Profile                                                                                  |
| jobs/import                                                       | Job                                                                                      |
| opportunity feedback                                              | Opportunity；action=prepare 时为 Task                                                    |
| opportunity prepare、task open                                    | 分别为 Task、`{ task, url }`                                                             |
| artifact edit、application follow-up、offer create、feedback undo | 分别为 Artifact、Application、Offer、Feedback                                            |
| interactions/:id/respond                                          | 按下面的 intent 表返回；interactionRespondOutput 是这些既有结果的联合                    |
| notification policy/read、trigger update                          | 分别为 Policy、Notification、TriggerRule                                                 |
| triggers/scan、system/backup                                      | 成功 Source、`{ path }`；扫描来源失败必须使用失败信封，不得将带 error 的 Source 包成成功 |
| deliveries 领取／回执                                             | `[{ notification, delivery }]`／Delivery                                                 |
| sync                                                              | 按 entityKind 校验 data 的事件数组，device 事件使用公开 DTO                              |
| 各实体列表／详情                                                  | 相应实体数组／单实体，具体路由见 apiOutputs                                              |

交互成功结果按 intent 固定：机会 prepare 返回 Task；like/later 在结果未归档时返回新 Card，仍为 ARCHIVED 时返回 Opportunity；dislike 返回归档 Opportunity；confirm*material/cancel_task 返回 Task；confirm_applied/confirm_follow_up 返回 Application；offer*\* 返回 Offer；confirm_proposal 返回 Profile，reject_proposal 返回 Proposal；dismiss 返回 `{ dismissed: true }`；解释、修改、澄清或纯文字返回排队 WorkItem。该对应关系适用于服务端默认卡片组合，非法 intent/subject 组合拒绝，不得依靠联合 schema 容忍任意返回。

输出必须经对应 schema 解析后序列化，移除未知字段与 tokenHash；输入允许的字段、内部存储字段和公开字段不能混为一谈。查询不到资源返回 NOT_FOUND 失败信封，不能返回 null 成功。sync 仍保留现有游标和分页协议；事件数据按实体 DTO 验证，card.payload、workItem.payload 等已有扩展字段保留。

SSE 的 GET runs/:id/events 不属于普通 JSON 信封，使用 AG-UI 事件以及既有 persisted-step/message-snapshot CUSTOM 事件；不纳入 apiOutputs。OPTIONS 预检也不要求 JSON 成功 data。

## C-TOOL-01：工具成功、失败与运行控制

定义：`contracts/src/tools/index.ts` 的 toolSpecs、toolFailureSchema、toolResultSchema；`policies/boundaries.ts` 的 toolFailureActions、toolFailureAction。

工具成功仍直接返回对应 output DTO，不新增 ok:true/data 包装。可返回模型的失败为 `{ ok: false, error: { code, message } }`，不使用 HTTP 的 requestId、状态码或 retryable。模型能纠正的错误不保存为成功工具回执；失败调用仍计入工具预算，已有其他调用的已提交效果不撤销。

| 类别                          | 处理规则                                                                                                                                                                           |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MODEL_CORRECT                 | 输入、对象／版本、证据、卡片参数、已结束任务等可纠正错误，以及 TOOL_TIMEOUT、SOURCE_UNAVAILABLE、来源正文缺失／过长；保存失败 Step，返回失败结果给模型，在剩余预算内重新读取或调整 |
| FAIL_RUN                      | 不允许工具、callId 内容冲突、关系歧义、未知异常、预算耗尽或 Run 超时；失败本次 Run，不把它当普通工具结果继续模型                                                                   |
| STOP_REVOKED / STOP_CANCELLED | 失去租约／代次所有权或用户取消；立即停止旧执行，不复活 WorkItem，不再调用模型或提交业务                                                                                            |
| RECOVER_SHUTDOWN              | 服务关闭；保留检查点，按既有恢复协议重新排队，不消耗一次业务失败重试资格                                                                                                           |

错误码到类别的唯一映射为 toolFailureActions，未知码默认 FAIL_RUN。Zod 参数错误映射 INVALID_INPUT；非来源错误的未知异常映射 TOOL_FAILED；来源网络错误映射 SOURCE_UNAVAILABLE；工具局部超时映射 TOOL_TIMEOUT；父 Run 超时／取消／关闭优先，不得误归类为局部工具超时。仅 MODEL_CORRECT 会作为 toolFailureSchema 返回模型；其他类别由运行时控制，不允许模型决定是否停止。

### C-EVIDENCE-02：工作关联对象解析路径

定义：policies/boundaries.ts 的 relatedSubjectPaths。每种工作都可读取当前职业画像；以下集合只用于确定证据归属的候选对象，不能替代来源、scope 和用途校验，也不扩大写工具各自的目标权限。

| WorkItem.subject      | 可关联对象（除自身和 Profile 外）                                  |
| --------------------- | ------------------------------------------------------------------ |
| profile、conversation | 无其他业务对象                                                     |
| job                   | jobId 等于该岗位的唯一 Opportunity（若存在）                       |
| opportunity           | 其 jobId 指向的 Job                                                |
| task                  | 其 Job、Opportunity；taskId 等于该任务的唯一 Application（若存在） |
| application           | 其 Job、Task、Task 对应 Opportunity                                |
| offer                 | 其 Application，以及该申请的 Job、Task、Task 对应 Opportunity      |

不遍历其他任务、其他申请、兄弟 Offer 或会话内全部事项。反向查询无结果则忽略可选对象；多结果返回 RELATION_CONFLICT。已声明的必需外键找不到对象返回 NOT_FOUND，不降级为全局读取。候选对象以 kind/id 区分；FEEDBACK 证据先解析 Feedback.subject 再匹配候选，不匹配 Feedback 自身 ID。

同一链中的 Job 必须一致：Application.jobId 等于 Task.jobId，Task.jobId 等于 Opportunity.jobId；关系不一致返回 RELATION_CONFLICT，不任择一个岗位继续。

## C-LINK-01：来源 URL 与岗位链接

定义：`contracts/src/sources/index.ts` 的 applicationUrlSchema、linkPolicy。适用于新增／更新岗位链接、task open、Web／Windows openUrl 和 read_public_source 返回的岗位链接。历史 jobSchema.url 保持可读取，不代表历史链接可打开。

- 新边界只接受绝对 HTTPS URL，不允许 URL 内用户名／密码；HTTPS 规则对 Web、Windows 一致。无协议相对路径、HTTP、javascript、file 等拒绝；错误分别为 INVALID_INPUT、LINK_PROTOCOL_NOT_ALLOWED、LINK_CREDENTIALS_NOT_ALLOWED。旧链接打开前复验，不做 HTTP 自动升级。
- 合法 URL 只说明可作为链接打开。手工导入表示 USER_SUPPLIED，配置来源返回表示 CONFIGURED_SOURCE_SUPPLIED；两者均不自动证明雇主域名所有权。产品不得仅凭 URL 或来源将其标为“已认证招聘官网”。本版本不建立任意雇主域名白名单，也不做联网官网认证。
- 来源抓取与打开申请链接分开：Greenhouse 抓取只允许 `https://boards-api.greenhouse.io/v1/boards/` 下由合法 board 和数字 resourceId 组成的既定路径，拒绝 HTTP 重定向。application URL 是返回数据，不得直接当作来源抓取目标；新增来源先定义独立适配契约。
- 仅修剪链接两端空白，不重排查询参数、不删除参数或 fragment、不解析短链，避免改变申请页语义。手工去重使用修剪后的原始 URL 字符串，不按“推测同一官网”合并岗位。

applicationUrlSchema 负责形状校验；HTTP／平台适配器按 linkPolicy 将形状与协议／凭据问题映射为规定错误码。本轮不改变已被业务使用的 importJobInput 或 jobSchema；jobSubmissionInput 是下一阶段统一接入的新写入边界，旧输入解析器仍保留兼容。

## C-JD-01：JD 内容、归一化、身份与版本

定义：`contracts/src/sources/index.ts` 的 jobSubmissionInput、sourceJobOutput、sourceReadOutput、jobIngestionPolicy；持久化 DTO 仍为 domain/career/jobSchema。适用于手工导入、来源扫描与读取、岗位入库。

- 统一写入形状为 title/company/text、可选 url/location/salary；来源扫描另带 sourceKey，来源读取返回 text/url/fetchedAt。手工和来源输出均修剪字段两端空白，title 为 1–200 字符，company 最多 200，正文为 1–50,000 字符；空公司表示尚未知，不推测雇主名称。
- 手工正文保留内部换行和空白，不做 HTML 清理；用户明确只提供短正文可接收，但只能基于已提供内容判断，不能宣称 JD 完整。来源缺失或清理后空正文返回 SOURCE_CONTENT_MISSING；超过上限返回 SOURCE_CONTENT_TOO_LARGE，不截断并冒充完整正文，也不用 title 代替正文。
- Greenhouse 归一化版本 GREENHOUSE_PLAIN_TEXT_V1：按当前 plain 转换顺序最多两次解码 lt/gt/amp、移除 script 块、去除标签、解码 nbsp/39/quot、连续空白压成一个空格、修剪；按归一化后的长度验证，取消旧实现末尾的截断。不把 HTML 直接注入界面。来源 company=board 是来源标识，不是已验证雇主法定名称。
- location/salary 缺失或修剪后为空均为 unknown；非空为 known，保存原始提供值，不推断。指纹前将空白可选字段归一为缺失；缺失 location/salary/url 在 JSON 数组中为 null。原始字段内容不足不等于已通过完整性验证。
- 岗位身份为 `(sourceId, sourceKey)`。配置来源使用 Source.id 和来源岗位 ID；手工有 URL 使用 manual 与修剪后的 URL，无 URL 的新命令生成新 UUID sourceKey；同 operationId 重放使用原回执，不能再生成岗位。跨来源相同 URL 不自动合并。
- contentHash 保留现有编码：`JSON.stringify([title, company, text, location, salary, url])`，它是内容指纹字符串，不是密码学哈希。相同身份且规范化指纹不变，返回原对象，不增版本、不追加岗位事件或重复评估；有变化沿用 ID 并递增版本，失效关联机会卡与未完成任务材料检查卡，再按新版本重新评估。已有申请历史不改写。
- 来源扫描遇到缺失／过长／非法链接或单条字段结构错误，跳过该条并记录运行日志摘要，不将这些摘要写成 Source.error，继续其他合法岗位。按现有工程／研究／实习优先顺序最多返回 30 条合法岗位；jobCount 计本次合法返回数量。整次来源网络或 jobs 外层结构失败返回 SOURCE_UNAVAILABLE，保留 lastSuccessAt、上次 jobCount 和历史岗位，更新 lastCheckedAt/error；手动扫描使用 API 失败信封，不保存成功回执。
- 原始 HTML、完整原文存档、官网认证、多来源实体合并与逐句事实核验不属于现有 DTO 能保证的内容，本轮不新增必填持久化字段。

## 下一阶段接入与验收

| 契约             | 当前尚未接入的边界                                          | 必须验证的场景                                                                                   |
| ---------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| C-INTERACTION-01 | 到期、禁用文字、组合输入及新卡选项唯一性校验                | 选项＋文字只执行选项；纯文字不能确认；禁用文字拒绝；到期边界拒绝；失败无 Response                |
| C-API-03         | 各路由输出验证／序列化，设备 revoke/sync 脱敏，扫描失败信封 | 所有 JSON 路由有输出契约；错误数据不能成功返回；公开设备无 tokenHash；交互各 intent 返回对应 DTO |
| C-TOOL-01        | 统一失败归类及终止规则                                      | 可纠正错误交给模型；未知／预算／权限错误失败 Run；取消和关闭不作为普通工具错误                   |
| C-EVIDENCE-02    | 精确关联路径与唯一性                                        | 每种 subject 的对象集合正确；兄弟 Offer 和同岗位其他任务不进入集合；歧义拒绝                     |
| C-LINK-01        | Web／桌面及输入／工具输出统一链接校验                       | HTTPS 两端一致；HTTP／凭据拒绝；不冒充官网认证；岗位 URL 不触发任意来源抓取                      |
| C-JD-01          | 统一新写入边界、空正文／过长处理和依赖失效                  | 空来源正文不回退标题；过长不截断；缺失字段 unknown；同内容无版本变化；变更后旧卡失效             |

本轮契约测试只验证 schema、规则和接口清单；不将未修复业务实现写成已通过。冻结前按上述定义检查文档与代码一致，冻结后任何语义或结构变更必须先说明兼容性影响并更新契约版本。
