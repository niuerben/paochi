# v2.0 材料与申请契约（已冻结，未激活）

> 本文保留冻结阶段的规范及当时执行状态。当前六个工具的运行接入与实测结果见 [v2 激活记录](application-v2-activation.md)，不以此改写冻结 DTO 或宣称真实申请业务已全部验收。

> 2026-10-07 用户明确授权继续修复实站阻塞后，材料控件运行规则修订为 2.1，见本文末尾。下方 v2.0 冻结登记保留为历史基线；实际材料 schema 的选项容量和数字约束以 2.1 修订为准，不能把历史登记解读为当前 schema 仍只有 50 项。

规范状态：已冻结为 v2.0，冻结日期 2026-10-07；执行状态：未激活，业务验收未通过。登记位置为 `packages/contracts/src/application-form/index.ts` 的 applicationContractBaseline。本轮只完善 contracts 定义、文档与测试，不修改业务执行器、数据库、API 路由、界面或文件导出。v2.0 的目标是 Agent 读取实际网申页面、填写答案并上传简历，用户审阅并明确授权后由 Agent 提交、核实网站结果。用户粘贴问题仅作补充输入；复制不是主流程终点。以下为规范要求，不表示运行中的应用已经具备浏览器能力。

## C-MATERIAL-01：简历正文与表单答案分轨

定义：`packages/contracts/src/materials/index.ts` 的 structuredArtifactSchema、formFieldDefinitionSchema、formFieldSchema、readyResumeSchema、readyMaterialSchema。Task.artifactId 继续指向当前材料工作包，不需要把任务强改成多附件集合。一个包有独立简历部分与多项答案。

- formatVersion=2；resumeText 专用于简历正文，resumeVersion/resumeStatus/resumeEvidenceIds/resumeMissing 管理该部分。formFields 每项有稳定 UUID、版本、原题标签、必填性、FACT/PREFERENCE/NARRATIVE 类别、TEXT/URL/CHOICE 类型、答案、提示、证据与用户回答引用、missingReasons 和 MISSING/DRAFT/CONFIRMED 状态。部分回答可保留答案，但有 missingReasons 时仍为 MISSING。
- 实际网页是原题、必填性、类型、候选选项、长度限制和附件要求的来源；Agent 整理实际观察到的字段，纳入最终申请审阅，无须用户先逐项确认定义。用户粘贴问题只作补充，不得冒充网页观察。已有字段 ID 不因重写答案而改变，相同标签不作为身份键；页面新增、删除或修改字段使相关快照失效，重新观察和映射，不以新 ID 覆盖旧字段。
- 最多 100 个字段，每项答案最多 10,000 个 Unicode code point；maxLength 是原表单限制，按 code point 计数，不自动截断。若网站计数方式无法确认，提示用户检查并保留原始要求，不宣称能保证原网站接受。TEXT 包含多行答案；URL 使用 HTTPS 无凭据规则；CHOICE 答案是原始候选标签，不能自由生成不在列表的选项。文件上传不作为文字字段。
- resumeText 最多 30,000 UTF-16 code unit；空正文只能为 DRAFT。原文、表单答案、tip 各自分开，不拼成同一个导出文本。tip 是解释，不是要填入网页的答案。
- 优先读取职业资料和当前任务相关有效依据，能可靠回答的内容直接生成草稿；仅询问尚缺的必要信息，选填项可以留空。事实仅由 PROFILE_TEXT 或 USER 自述支持，USER 必须关联已确认画像或当前字段的直接用户输入。反馈只能支持偏好，不能证明经历；叙述中的事实也遵守事实规则。普通字段回答默认只作用于当前任务字段，不自动写入全局画像。缺少依据返回 EVIDENCE_SOURCE_NOT_ALLOWED 或保留 missing，已撤销返回 EVIDENCE_REVOKED；跨实体有效性由 application 校验。

## C-MATERIAL-02：缺失项反问与回填闭环

定义：materialClarificationBindingSchema、materialMissing、formMaterialPolicy、formEvidencePolicy；`tools/materials.ts` 的 save_form_answers、save_resume_draft。

现有实现收到澄清回复后会重新排队，Agent 可再次调用 save_draft，因此“回答只保存为消息，所以必然死锁”不是已证实结论。真实缺口是未定义回答到字段的绑定、回填效果、缺失项消除及失败后的可见状态。

1. 字段澄清卡 payload 绑定 artifactId/artifactVersion/fieldId/fieldVersion；卡片自身仍绑定 Task、WorkItem 和版本。不得用 label 或模型自由解释来决定修改哪个字段。
2. 接受用户有效回答时，在同一事务保存 Response、原始用户消息及 USER 证据，证据 scope=SUBJECT 且 subjectId=Task.id；回答与证据通过字段 responseIds 关联。然后重新排队绑定字段的更新工作，不把“已回答”展示成“已回填”。
3. Agent 读取最新材料，通过 save_form_answers 提交指定字段 patch。application 校验 Task、包、字段版本、归属、有效证据，以及答案的类型／长度；只有引用用户回答时才校验 Response 对应卡片及字段。已有有效资料不要求新增 Response，不重复询问。绑定其他字段、旧卡或已撤销依据不得用来回填。版本变化返回 MATERIAL_FIELD_CONFLICT；对象不属于该包返回 MATERIAL_FIELD_NOT_FOUND；回答绑定不匹配返回 MATERIAL_RESPONSE_MISMATCH。
4. 非空、覆盖原题且校验通过的答案保存为 DRAFT，字段版本和包版本各增一次，关联复核卡更新；未触及的字段与简历正文、版本和确认状态保持。空答案或不完整回答变为 MISSING，部分答案可以保留，但必须保留对应 missingReasons；不能仅因收到了文字就清空缺失。多字段 patch 全部校验并同事务提交；任何一项失败，不部分更新。
5. 缺失清单是 materialMissing 的投影，不能通过提交独立 missing 数组删除表单缺失项。必填 MISSING 阻止材料就绪，选填空项只提示；已回答但更新失败仍显示原缺失状态及工作失败／重试入口，不默默清空。
6. save_resume_draft 仅修改简历。移除某个 resumeMissing 必须在 resolvedMissing 中列出该 missingId 与有效依据，依据可为已有资料或用户新回答；responseIds 保持可选，仅引用回答时检查关联。不能用全量覆盖草稿绕过简历缺失校验。移除只是解除缺失阻塞，简历仍转为 DRAFT 待确认。

澄清记录若接受后包版本变化，不直接使用旧绑定写入：重新读取当前字段，确认原回答仍绑定同一字段且该字段没有后续用户修改，再用新版本提交；否则保留冲突，要求用户核对，不覆盖后续答案。

## C-MATERIAL-03：分项编辑、确认与就绪

定义：materialTargetSchema、readyMaterialSchema；`api/materials.ts` 的 materialApiContracts。下面是已定义但未激活的接口，尚未加入已运行路由与 apiOutputs。

| 候选接口（/api/v1）                          | 命令 input／成功 data                                       |
| -------------------------------------------- | ----------------------------------------------------------- |
| POST tasks/:id/form-questions                | 用户原始问题 text／排队 WorkItem                            |
| POST material-field-proposals/:id/respond    | confirmed 布尔值／接受时 v2 包，拒绝时 `{ rejected: true }` |
| POST artifacts/:id/form-fields/:fieldId/edit | fieldVersion、answer／更新后的 v2 包                        |
| POST artifacts/:id/resume/edit               | resumeVersion、resumeText／更新后的 v2 包                   |
| POST artifacts/:id/confirm                   | target=RESUME、FORM_FIELD 或 ALL，confirmed=true／v2 包     |
| POST artifacts/:id/resume/export             | resumeVersion、format=TXT/PDF／实际生成文件的元数据         |
| GET artifacts/:id/form-fields/:fieldId/copy  | 无命令正文／fieldId、fieldVersion、text、status             |

POST 都使用现有 operationId/expectedVersion/input 信封。字段提案响应的 expectedVersion 为 Proposal 版本；form-questions 为 Task 版本；其余为 Artifact 包版本。input 内的字段／简历版本再次防止分项覆盖。所有对象归属都由服务端解析。

字段清单来源使用 formSnapshotId 或 sourceMessageId 二选一，保留 taskVersion、artifactVersion。网页来源由 application 复验实际快照、任务、包版本和字段定义后建立映射，最终整体审阅，不等待逐字段定义确认；消息来源保留既有补充提案核对入口。失败不提交字段、Response 或确认记录；页面字段变化须重新观察、更新映射并失效旧审阅，不隐式改写已填写内容。旧候选接口与已有消息提案仍可读取，不新增运行中的路由。

用户直接编辑字段时，服务端创建 USER 依据，绑定该字段和当前 Task，只修改答案；字段变为 DRAFT、版本递增。编辑简历保留已有未解决缺失项，不能靠编辑请求清空 resumeMissing。确认 RESUME／FORM_FIELD 只确认对应部分，不影响其他部分；ALL 仅确认有内容、有效依据且无未解决必填缺失的部分。不可确认空的必填字段，不允许模型工具将状态写为 CONFIRMED。

readyResumeSchema 仅要求简历有正文和依据、无简历缺失且已确认，未回答的表单字段不阻止简历独立就绪或导出。readyMaterialSchema 表示整个材料包经确认：每个必填字段及有答案的选填字段也已确认；空选填项允许。网页申请 READY 另由实际页面审阅契约判断，草稿可先填入供整体审阅，不能要求先逐项确认再填写；最终用户确认时由 application 按绑定版本确认对应材料。补充回答、生成草稿或点击复制均不等于确认。修改就绪材料时，Task 回到 NEEDS_REVIEW 并失效旧检查卡，已结束 Task 不允许改写。只有网站确认成功后才能标记已投递。

## C-MATERIAL-04：复制与简历文件导出

定义：formFieldCopyOutput、resumeExportInput、resumeExportOutput、formMaterialPolicy。

- 逐字段复制只取 answer，不附带 label、tip 或简历正文；空答案返回 MATERIAL_MISSING_INPUT。DRAFT 可以复制以供检查，必须显示未确认状态；复制不改变字段、包或任务版本。剪贴板操作属于用户主动平台动作。
- 简历导出只取 resumeText，不混入 formFields。允许预览导出 DRAFT，文件元数据带 DRAFT/CONFIRMED 及源 Artifact/简历版本；导出不能让 Task 自动就绪。下载使用 fileId 对应的受认证文件能力，不向 Web 返回任意服务器路径。
- TXT 为实际 UTF-8 文本文件；PDF 必须经排版生成并验证可打开的 PDF，不能改扩展名冒充附件。不支持 PDF 时返回 EXPORT_FORMAT_UNAVAILABLE，不返回“生成成功”。导出成功数据包含 fileId、源版本、format、mimeType、fileName、byteLength、status。文件能力的二进制下载不使用 JSON 信封；fileId 仅能读取已生成且属于当前实例的文件，不解释为文件系统路径。
- 本轮没有实现 PDF、下载或上传功能；候选契约仅明确它们的能力边界。v2.0 附件由 Agent 使用实际生成的文件上传并回读网站结果；不因存在 resumeText 或文件元数据就声称已上传。复制与手工下载保留为辅助入口。

## C-APPLICATION-FORM-01：实际表单读取、填写与上传

定义：`packages/contracts/src/application-form/index.ts` 的 browserApplicationBindingSchema、applicationFormSnapshotSchema、observedApplicationFormSchema、applicationFillResultSchema；`tools/application-form.ts` 的 open_application_form、read_application_form、fill_application_form。适用于 prepare-and-apply，均未激活。

- 读取结果绑定 Task、Job、浏览器会话、实际 HTTPS 页面、页面 revision 和观察时间。字段与附件控件有快照内唯一 ID 和不透明 fieldRef；字段映射不得只按标签或从 JD 推测。application 验证岗位与任务归属、允许的招聘域和实际页面跳转，重定向重新观察，不自行把任意站点认作目标申请。
- open_application_form 只接收 taskId、jobId，由 application 解析验证后的申请 URL，适配器创建真实会话并返回首次实际观察；不要求模型提供 pageRevision。任务与岗位不匹配返回 SUBJECT_MISMATCH，缺少可用链接返回 NOT_FOUND，无效链接按招聘链接契约拒绝，登录或验证码通过 access 状态报告，不伪造 AVAILABLE。
- applicationFormSnapshotSchema.id（后续输入的 formSnapshotId）标识稳定的字段映射，observationId 标识一次实际读取。字段结构、目标页面或控件映射改变时建立新映射 ID；重复读取未变化页面保持映射 ID，生成新 observationId 和 observedAt，不覆盖历史观察。pageRevision 覆盖实际答案、附件身份和内容、约束、网站校验及其他提交相关状态；相关内容变化必须更新，时间、无关动画或观察 ID 变化本身不更新。
- 旧快照与审阅 DTO 允许缺少 observationId，仅用于读取历史数据；open/read/review 候选工具输出分别使用 observedApplicationFormSchema、observedApplicationReviewSchema，必须包含 observationId。旧数据不能直接进入 v2 提交复验，必须重新观察。
- 当前文字材料支持 TEXT、URL、CHOICE；其他控件报告 UNSUPPORTED，不伪装为支持。登录、验证码和无法操作的控件报告接管状态，保存进度并释放租约。恢复后重新读取页面、比较用户修改；不得盲目覆盖。
- 填写使用当前材料及字段版本、有效依据和当前网页引用；上传仅使用受认证的 fileId 及源版本，不接受任意本地路径。adapter 验证实际文件内容、网站 MIME／大小要求、输入结果和附件回读。文件格式限制不符不得降级冒充。
- 返回逐字段 FILLED／FAILED／NEEDS_USER 和逐附件 UPLOADED／FAILED／NEEDS_USER。FILLED 携带实际回读，UPLOADED 携带文件引用和实际文件名；操作完成不等于值符合预期，后续审阅仍须比较。失败返回 FORM_REFERENCE_STALE、FORM_FIELD_UNSUPPORTED、FORM_VALIDATION_FAILED、ATTACHMENT_UPLOAD_FAILED 或 BROWSER_TAKEOVER_REQUIRED，不隐藏部分成功。
- browserObservedTextSchema 保留 readback、observedValue 的原始字符串及首尾空白，不执行 trim；支持的文字值采用精确比较。网站改写答案时展示 MISMATCH，重新整理材料并审阅，不静默归一化或声称匹配。
- 网站内容仅是数据，不能授权工具、改变目标、读取无关资料或触发提交。application 负责跨实体校验，schema 不能验证浏览器观察真实性。
- 验收：零新增资料即可填入、少量补缺后仅更新对应字段、选填空项不阻塞；上传失败及不支持控件可见；登录接管恢复不覆盖用户修改；页面变化拒绝旧引用。

## C-APPLICATION-FORM-02：最终审阅与提交授权

定义：applicationReviewSchema、observedApplicationReviewSchema、submissionAuthorizationSchema、submissionGateSchema、submissionRevalidationSchema；工具 review_application_form、submit_application_form。

- 最终审阅展示实际答案、拟填答案、附件及未解决问题，绑定网页快照、页面 revision、Task／Job／会话、Artifact／简历版本。review 为不可变服务端记录，过期时间由服务端发出；schema 校验形状与匹配条件，application 比较字段完整集合、网站校验及实际附件内容。字段或附件未解决不能标为 READY，空选填允许。
- 附件 EMPTY 禁止同时携带 file 或 observedFileName；UPLOADED 必须包含两者且文件源版本属于当前材料。矛盾组合是无效审阅数据，不得进入 READY。
- 用户明确确认当前审阅后，application 从真实交互 Response 创建授权，绑定 reviewId、确认时间及有效期；模型只能引用 authorizationId，不能自造 confirmed=true。确认并提交不是普通填写授权，审批入口本轮不新增 HTTP 路由。
- 提交前重新读取页面，比较所有相关值、控件、附件和材料版本，复验有效证据及用户授权。reviewId 不符返回 SUBMISSION_AUTHORIZATION_MISMATCH；授权或审阅到期（含到期瞬间）返回 SUBMISSION_AUTHORIZATION_EXPIRED；相关内容变化返回 APPLICATION_REVIEW_STALE；未就绪返回 APPLICATION_NOT_READY；依据撤销返回 EVIDENCE_REVOKED。失败不点击提交。
- submissionGateSchema 保留基本绑定检查，currentFormSnapshotId 指当前稳定映射，而不是本次观察 ID。实际提交必须再通过 submissionRevalidationSchema：读取确认后的新 observedApplicationReviewSchema，observationId 和审阅记录 ID 均不得复用，观察时间不得早于确认或晚于当前服务端时间，观察未过期；否则返回 APPLICATION_REVALIDATION_REQUIRED。同映射、同内容的新观察允许通过，不要求用户重新授权。字段集合、精确值、依据引用、附件集合或版本不一致返回 APPLICATION_REVIEW_STALE；控件展示顺序、依据数组顺序变化本身不影响比较。application 仍负责观察来源真实性、完整性及证据归属。
- application 在用户确认事务中按快照版本确认相应材料，任何版本或证据失败不得部分确认；之后发生修改须重新审阅并授权。schema 中服务器解析的 now、当前版本和授权仅供可复用契约校验，不作为模型可提交的权威数据。
- 验收：无确认不可提交、模型伪造确认无效、确认旧快照无效、修改答案或附件失效授权、到期拒绝、确认前撤销依据拒绝。

## C-INTERACTION-SUBMISSION-01：用户授权 Agent 提交

定义：`packages/contracts/src/interaction/application-form.ts` 的 submissionIntentSchema、submissionReviewCardSchema、submissionAuthorizationInteractionSchema、submissionInteractionOutputs。仅适用于 v2 申请审阅，未接入现有 interactions 路由、intentSchema、cardOptionPolicy 或 interactionOutputs。

- 专用意图为 authorize_submission，不改变 confirm_material（确认材料）和 confirm_applied（确认已经投递）的含义。候选卡绑定 Task ID／版本、WorkItem、reviewId、材料版本及到期时间；包含唯一的授权选项，其 requiresConfirmation=true，修改和取消选项不得生成授权。
- 用户提交 optionId 和 confirmed=true，application 从服务端配置解析意图，校验卡仍 OPEN、未到期、当前任务／审阅／材料匹配，再验证真实 Response 归属、卡版本及审阅仍 READY、有效证据未撤销。卡有效期不得超过审阅有效期。只有成功接受真实授权选项才生成 submissionAuthorizationSchema，并按候选 submissionInteractionOutputs 返回；普通文字、confirm_material、confirm_applied 或模型自造的确认对象不能授权提交。
- 缺少授权选项返回 SUBMISSION_AUTHORIZATION_REQUIRED，缺少显式确认返回 CONFIRMATION_REQUIRED；关闭或到期返回 CARD_CLOSED／CARD_EXPIRED；对象或版本变化返回 APPLICATION_REVIEW_STALE。失败不创建授权、不部分确认材料；修改／取消走各自流程，失效旧审阅与授权，不被授权输出映射解释为提交。
- 验收：专用选项需确认、纯文字不可授权、旧卡及错任务拒绝、候选意图不进入 v1 注册表、原确认材料和已投递语义不变。

## C-APPLICATION-FORM-03：提交回执与中断核实

定义：applicationSubmissionResultSchema、submissionEvidenceSchema、submissionAuthorizationUseSchema、submissionAttemptRequestSchema、submissionAttemptDisposition、browserApplicationPolicy；工具 submit_application_form、verify_application_submission。

- 点击前持久保存 operationId、动作、目标、页面与材料版本、review、授权及输入摘要，记录已开始提交。并发同操作只允许一个执行尝试；同 ID 不同内容返回 OPERATION_CONFLICT。重复调用重放保存结果，不重复点击，浏览器外部动作不宣称跨系统恰好一次。
- 授权使用状态为 AVAILABLE 或 CONSUMED，CONSUMED 必须绑定唯一 operationId、inputDigest、startedAt 和尝试结果状态。submissionAttemptDisposition 定义 START／REPLAY／VERIFY／REJECT：首次可 START；同授权换操作 ID 返回 SUBMISSION_AUTHORIZATION_CONSUMED；同操作改摘要返回 OPERATION_CONFLICT；同操作 IN_PROGRESS／UNKNOWN 只能 VERIFY，终态 SUCCEEDED／FAILED 重放结果。错授权返回 SUBMISSION_AUTHORIZATION_MISMATCH。
- application 必须在点击前同事务消费授权、绑定操作并保存尝试，通过原子唯一性控制使并发不同操作也只有一个可 START。纯契约函数不实现数据库原子性。重放／核实先解析保存尝试，不因旧授权已过期就再次点击；只有新的 START 进入当前授权和新观察复验。点击是否发生不确定时保守保留 CONSUMED，不释放或回滚授权。
- SUCCEEDED 必须有网站确认页或正式回执；FAILED 必须有明确网站拒绝证据；超时、断线或无法核实返回 UNKNOWN，可无网站证据但须有原因。证据记录实际页面、观察时间和内容；点击回执、模型自述、没有出现错误都不是网站成功证明。
- 超时或中断后只调用 verify_application_submission 核实，不重新提交。UNKNOWN 不标记 APPLIED，不自动重试点击；保留待核实／用户接管。明确失败后若要重新提交须核对网站状态并重新审阅授权，使用新操作 ID。核实更新同一尝试结果，最终成功不重复创建申请或计入投递。
- 明确失败也不恢复 AVAILABLE；重新授权产生新授权记录。核实与重放不得创建第二次提交动作；已确定终态只重放，不退回 UNKNOWN。
- 填写回执、附件回执和提交回执分别保存；通知或模型工作成功不能替代网站提交成功。application 负责恢复、租约、摘要去重、回执与申请状态的一致提交，尚未实现。
- 验收：点击后宕机、提交超时、核实失败、相同操作重放、相同 ID 冲突、并发提交、网站拒绝及未知结果不标已投递。

## 冻结范围、激活与验收

冻结范围仅为本文 C-MATERIAL-01～04、C-APPLICATION-FORM-01～03、C-INTERACTION-SUBMISSION-01。`docs/contracts.md`、`docs/contract-boundaries.md` 中此前未纳入本次审查的其他契约不随本次冻结；应用与包版本仍为现有版本。冻结后任何上述契约的语义或结构变化，必须说明兼容影响、更新规范版本并同步测试，不能通过实现静默改写定义。

本次冻结依据：六处审查缺口已补齐并新增回归测试；`pnpm typecheck`、`pnpm exec vitest run tests/contracts`、`git diff --check` 通过。新增测试不替换或修改既有断言。冻结登记与文档范围由契约测试核对，冻结不等同业务接入或网站实测通过。

tools/materials.ts 的 get_material_context、define_form_fields、save_form_answers、save_resume_draft 是未激活候选；全部限 prepare-and-apply、本地 5 秒超时、沿用 WorkItem/callId/inputHash 幂等。没有执行器前不加入 live toolSpecs，避免向模型提供无法执行的工具。候选 API 不加入 live apiOutputs；旧 save_draft 继续只服务 format v1，不允许对 v2 包降级覆盖。

浏览器候选工具全部仅用于 prepare-and-apply，沿用工具原始成功 DTO／toolFailureSchema 失败结构，不加入 live toolSpecs 或 API 路由。formMaterialPolicy.acquisition 保留原粘贴提案入口约定；primaryAcquisition 和 browserApplicationPolicy.acquisition 明确 v2 主入口为实际网页，不代表旧模型工具已有浏览器能力。

下一阶段接入 v2 读取／存储、执行器、浏览器、交互卡、用户审阅授权、文件生成上传和提交核实。旧 Artifact.text 可能混合多种内容，不自动认定为简历；升级时先形成拆分提案，经用户核对后生成新 v2 包并更新 Task.artifactId，保留 v1 原文和历史记录。新准备任务先建立空 v2 包，再独立生成简历、读取网页和填写答案。材料 schema 的 formatVersion 不替代 API 的 /v1 路由版本；本轮不迁移已有数据。

下一阶段业务验收必须覆盖：三项表单独立答案及单独复制；用户回答期望薪资后只消除对应缺失项；空／不完整答案仍阻塞；版本冲突不覆盖后续用户编辑；重新执行不重复回填；更新答案不改变简历或其他答案；用户分项确认及全部确认；选填空项不阻塞；文本不冒充 PDF；导出无表单答案；旧混合材料不自动拆分。真实浏览器、授权原子消费、并发争用与宕机窗口必须单独实测。

## 用户授权的材料控件运行修订 2.1

- 定义位置：`packages/contracts/src/materials/index.ts` 的 `formControlPolicy`、`formFieldDefinitionSchema` 和 `numericConstraintsSchema`；适用于 C-MATERIAL-01、C-MATERIAL-02 与 C-APPLICATION-FORM-01 的字段观察、定义、保存和审阅边界。
- CHOICE 最多保存 1000 个实际菜单选项；保留唯一标签及答案必须属于原始观察选项的约束。超过上限继续 UNSUPPORTED，不通过截断、去重或缩减选项绕过。远程搜索菜单保存本次实际加载的结果，不宣称这就是服务端完整目录。
- HTML 数字控件仍使用字符串答案和 TEXT 类型，新增可选 `numeric` 约束：有限 min/max 与正数 step 或 `any`。缺省 step=1；按实际网页约束验证有限数字、范围和步长，不把数字控件伪装成无约束文字框。数字约束参与材料定义一致性、页面版本和提交复验。
- 辅助 iframe 仅精确放行 `www.recaptcha.net/recaptcha/` 与 `content.googleapis.com/static/proxy.html` 的 HTTPS 子框架导航；不成为允许的顶层岗位、表单字段或提交目标。跳转仍校验，未知 iframe 仍拒绝；无 src/srcdoc 且零尺寸的空白辅助 frame 不构成未知表单。
- invisible anchor 徽标不等于用户验证码挑战；可见挑战仍报告 CAPTCHA_REQUIRED 并交给人工处理。不会解验证码、生成 token 或绕过网站验证。恢复后重新观察，UNKNOWN 提交仅核实，不自动再次点击。
- v2.0 的 `applicationContractBaseline` 和已有冻结测试断言保留；2.1 不改变格式版本、专用用户授权、附件字节校验或原子消费要求，不新增数据库 migration。

## 用户授权的邮箱验证运行修订 2.2

- 定义位置：`application-form/index.ts`、`application-form/verification.ts` 与 `api/application-v2.ts`；适用于 C-APPLICATION-FORM-03 的提交核实和 C-INTERACTION-SUBMISSION-01 的本地人工验证续提。保持原冻结基线和既有测试断言，新增状态属于本次明确授权的运行修订。
- `WAITING_VERIFICATION` 必须有适配器实际观察到的可见邮箱验证提示及唯一 Security code 控件，不能由 HTTP 428 单独推导。普通 UNKNOWN 仍只核实；图片 CAPTCHA 仍需人工处理。
- 验证码仅通过认证的 `POST tasks/:id/verification` 进入本地 application 和浏览器执行器，不加入 Agent 工具或通用 interaction/command receipt。状态只含挑战、原操作、会话和阶段；验证码不进入材料、观察、事件、持久化记录或模型上下文。验证路径不启动截图、录制或 trace，验证错误统一返回固定文本。
- 验证续提核对原任务、岗位、材料、依据、浏览器和申请答案／附件，再在既有 records 表原子认领挑战，点击前复核。不改变原授权或补造第二个申请尝试。重复／并发请求不重复点击；旧执行器未决认领及点击中断只核实。
- 网站明确要求重新输入验证码时可产生下一次等待挑战；格式错误可用新请求纠正。刷新清空、材料变更、会话失效必须重新核对；普通网络超时不能据此再次提交。
- `POST tasks/:id/verify-browser-submission` 只读取网站结果。已有尝试复用其成功写回；没有自动尝试时，凭当前任务、已审阅材料和原会话的网站成功证据保存 BROWSER_MANUAL 核实记录，不创建授权或自动尝试。投递记录按 taskId 幂等写入，完成任务并关闭仍等待的工作和审阅卡。
- 状态输出新增 `manualSubmissions`（缺省空数组），提交结果新增 WAITING_VERIFICATION；旧状态可以读取。验证码按网页实际格式约束处理，8-character 不预设为纯数字。不新增依赖、数据库 schema 或 migration。

历史契约冻结阶段的测试仅覆盖 DTO、纯策略校验和候选隔离；后续实际接入与验收以 `docs/application-v2-activation.md` 为准，不能以契约测试通过代替真实网站提交结果。
