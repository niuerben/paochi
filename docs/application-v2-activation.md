# v2 申请工具运行接入

## 手动邮箱验证与成功核实（运行修订 2.2）

当前申请在 `WAITING_VERIFICATION` 时，产品对话输入框进入验证码模式：只输入验证码本身，发送后直接调用认证本地接口，验证并继续提交。首尾空白移除，格式按实际网页约束校验；发送、切换事项或挑战变化时清空验证码，独立临时状态不进入对话历史或草稿缓存。原申请面板入口保留，与对话发送及只读核实轮询共用请求互斥；发送遇到正在执行的轮询时等待其结束，不丢弃验证码请求。验证码不经过模型或通用命令回执；失败响应不回显验证码。不集成邮箱监听。

2026-10-07 对话验证码验收：真实 Chrome＋本地 HTTPS 通过产品对话输入框完成错误码重输、正确码续提、网站成功确认、仅一条 APPLIED 记录和任务 COMPLETED；覆盖首尾空白、重复发送、切换事项清空以及发送等待进行中的核实轮询。验证码请求未进入普通聊天接口，持久化记录和事件未包含验证码。相关 application／browser／契约回归为 21 个文件、131 项通过；类型检查、构建通过。既有测试仅补充 ApplicationPanel 的共享互斥参数，断言未修改。新增测试及脚本会话支持沿用现有依赖与 schema。

实站脚本增加 `--conversation`（须同时使用 `--submit --interactive`）：临时本地产品入口为 `http://127.0.0.1:4321`，等待验证期间只观察保存的提交状态，不与产品浏览器请求争用；用户在产品对话发送验证码后保存最终结果和数据库备份。未获网站成功证据、APPLIED 与任务完成三项实证前，实站验收仍为待完成。

本轮实站获用户明确授权继续使用 Anduril `4802146007`、显著标注虚构的 `mork.pdf` 与此前提供的 Outlook 邮箱。首次打开旧域名超时，未授权或提交；改用岗位最终域名后，`artifacts/application-v2/real-greenhouse/2026-10-07T09-27-06-183Z/report.json` 保存实际审阅 READY，22 项必填 MATCHED、简历 UPLOADED、issues=[]。绑定 reviewId `8eaff345-a153-4e41-8b48-b468352a7ef6` 的授权后，首次提交与只读核实均识别 WAITING_VERIFICATION；本地服务及原 Chrome 会话保留，等待用户在产品对话发送收到的验证码。当前不能记为实站提交成功。

本轮连接补救：项目 `.env` 固定允许 4317／5173 来源，导致 4321 验收界面的 bootstrap 被 ORIGIN_DENIED 拒绝。验收脚本在 conversation 模式显式设置本次 4321 的精确回环来源，避免继承生产配置。已运行的会话通过临时 `http://[::1]:5173/` 前端接回 4321 API，代理将 Origin 规范化为已允许的 `http://localhost:5173`；仅绑定 IPv6 回环，不停止既有 IPv4 开发实例，不重启 Greenhouse 会话。浏览器已显示当前验收任务、个人实例已连接及对话验证码模式。

随后实际验证码续提在 2026-10-07T09:44:42.183Z 返回 APPLICATION_REVIEW_STALE，verification 记录进入 UNKNOWN；09:45:42.503Z 的核实结果为 UNKNOWN。当前报告只观察到首次申请 POST（HTTP 428），没有第二次申请 POST，未写入 APPLIED。现有记录不足以确定实际控件差异，不将其归因于模型配置。现场数据库已在线备份到该实站目录的 `interrupted-verification.sqlite`，integrity_check=ok。当前实站验收仍未通过。

状态补救：当前任务处于 WAITING_VERIFICATION／UNKNOWN 时不显示模型排队或配置提示；UNKNOWN 的对话输入和发送禁用，只提供网站核实，避免验证码流入普通聊天。脚本将等待验证／核实的工作项置为 WAITING_INPUT。新增真实 Chrome UI 回归覆盖中断续提后不显示模型排队、禁用聊天和保留核实入口；service／HTTP／UI 定向回归 3 个文件、16 项通过，类型检查、构建及脚本语法通过。原授权不重用，UNKNOWN 不自动点击。

等待验证时面板每 5 秒只读核实一次，请求不重叠；成功、明确失败、会话失效、未知结果或离开面板后停止。用户也可点击“我已在浏览器完成，核实结果”。成功识别支持 Greenhouse 实站 `/confirmation` 页的可见标题与申请已收到文本，不能仅凭跳转或 HTTP 200 标记成功。

验证续提要求原申请答案与附件未变，且原会话、挑战仍有效。普通 UNKNOWN、执行中断及重启后未决认领不会再次点击。用户在浏览器完成的提交保存实际网站证据；没有自动尝试时记录 BROWSER_MANUAL 核实，不补造授权和尝试。

新增验证覆盖 service、HTTP／SDK、本地界面及 HTTPS + 真实 Chrome 夹具。测试使用本地数据和夹具，不再次投递真实岗位，也不导入此前临时验收记录。

本次修改清单：

- 契约：`packages/contracts/src/application-form/index.ts`、新增 `verification.ts`、`packages/contracts/src/api/application-v2.ts`、`packages/contracts/src/tools/application-form.ts`。
- Application：`packages/application/src/ports/browser.ts`、`packages/application/src/ports/application-v2.ts`、`packages/application/src/services/application-v2.ts`。
- Infrastructure：`packages/infrastructure/src/browser/playwright.ts`、`packages/infrastructure/src/sqlite/repositories/application-v2.ts`。
- HTTP／SDK／界面：`apps/server/src/http/application-v2.ts`、`packages/sdk/src/index.ts`、`apps/web/src/cards/ApplicationPanel.tsx`。
- 文档：本文件、`docs/form-material-contracts.md`、`docs/browser-driver.md`。
- 新增测试：`tests/application-v2/verification.test.ts`、`verification-http.test.ts`、`verification-browser.test.ts`、`verification-ui.test.ts`（均位于同一测试目录）。

验证结果：`pnpm exec vitest run tests/application-v2 tests/browser tests/contracts/application-form.test.ts tests/contracts/application-freeze.test.ts --maxWorkers=1` 为 21 个文件、129 项通过。随后新增人工提交与续提竞态用例，service／HTTP 定向复测 14 项通过；增加成功回执回显验证码的隐私断言后，真实 Chrome 定向复测 2 项通过。`pnpm typecheck`、`pnpm build`、`git diff --check` 通过。已有测试断言未修改。

当前材料控件规则为用户授权的运行修订 2.1（选项容量、数字约束、辅助 iframe 与验证码状态识别），详见 `docs/form-material-contracts.md` 末尾。下方 v2.0 冻结登记及早期失败结果保留为历史记录，不能据此推断当前规则仍为 50 项上限。

v2.0 契约冻结快照保持不变。实际运行注册表由 `ApplicationV2Service` 和 `ToolRegistry` 按任务启用，包含六个申请工具及四个材料工具；规范中的 `NEXT_IMPLEMENTATION_STAGE_ONLY` 不是当前运行开关。旧任务仍使用 v1，新任务创建独立的 v2 材料。真实网站申请业务的整体验收尚未通过，不能仅凭工具注册或夹具测试宣称已完成。

## 运行与持久化

- 首次启动新增 migration 002 前，在线备份至 `DATA_DIR/backups/before-v2-*.sqlite`。三个新增表保存 v2 记录、真实文件字节和提交尝试，保留原表和旧材料。
- 材料内容版本只在内容、字段定义或答案变更时递增；确认状态变更使用记录内部 revision，不使已审阅内容和文件源版本失效。事务中的当前版本读取与写入由 SQLite `BEGIN IMMEDIATE` 串行化。
- 观察使用 observationId 独立保存，保留稳定映射 ID。字段语义尚未建立时，公共表单字段显示 `UNMAPPED`；Agent 从服务端实际 controls 整理类别及字段，application 复验全套网页定义后建立映射。类别不由驱动猜测。
- 真实交互补缺绑定材料、字段及版本，保存仅属于对应字段／简历的 USER 依据和 Response。纯聊天文本不冒充提交授权；模型保存始终为草稿。
- 记录适配器自己的字段和附件回读。接管后即使重新读取，也不覆盖与这些回读不一致的用户修改。
- 默认只允许 `boards.greenhouse.io`、`job-boards.greenhouse.io`；额外站点和 iframe 主机通过 `APPLICATION_ALLOWED_HOSTS` 的逗号分隔精确主机名配置。配置域仍需符合 Greenhouse 表单识别条件，不能提供任意选择器。

## 导出、审阅和提交

TXT 为真实 UTF-8，PDF 使用独立 headless Chrome 排版并用 pdf-lib 解析验证；申请 Chrome 保持可见。两种导出都只包含简历正文。文件按 fileId 受认证下载，上传解析同一字节仓库，不接受服务器路径。

审阅逐项展示原始实际值、拟填值、依据和附件，从实际观察时间起 24 小时到期。不支持控件、网站问题、未观察到的材料字段、未匹配文件均阻塞 READY。最终确认通过专用选项及二次确认，从实际 Response 原子创建授权、确认材料并进入 AWAITING_CONFIRMATION。

提交在确认后生成新观察和不可变审阅，按冻结规则复验；消费授权与保存尝试在点击之前同事务完成。数据库对 operationId 和 authorizationId 各设唯一性。适配器提交能力只使用已识别的 Greenhouse 表单按钮，不提供模型可调用的任意点击、脚本或选择器。

2026-10-07 经用户确认调整到期安全策略：服务组装显式采用 `REVALIDATE_UNCHANGED`。授权过期时按需只读复验，原会话、页面结构与约束、精确值、附件字节身份、材料版本和依据均未变且仍为 READY，才续用原授权；续期为复验成功时间起 24 小时，无额外累计期限，无后台定时器。每次首次提交仍须取得确认后的新观察。

新增独立复验凭据与策略，原冻结 gate 继续严格拒绝过期，服务默认严格策略也保留；实际启动入口选择新策略。原审阅、授权 ID、responseId、confirmedAt 及内容版本均不修改。凭据存入既有 records 表，不新增 migration；与授权消费、尝试创建同事务保存，点击前再次检查。未知／已消费尝试仅核实，不续期或重试点击。会话丢失、验证码、取消、断线或任何变更都不能自动续用原授权。

未授权的过期卡通过既有 `resume-browser` 入口直接只读刷新；保持等待，不调用模型、导出、填写或上传，READY 时产生新的首次授权卡，旧卡失效。状态 API 独立提供 `revalidations`、`reviewValidity`（CURRENT／RENEWED／REVALIDATION_REQUIRED 与 effectiveExpiresAt），界面展示完整日期时间，复验时间与用户确认时间分别保存。

审阅同时保存独立、不可变的依据摘要和岗位版本基线；依据正文或已确认画像条目变化不能仅凭相同 evidenceId 续期。升级前缺少该基线的旧审阅需重新审阅并确认，不推测其原始依据。记录仍使用现有 v2 records 表。

重复终态重放结果；进行中和 UNKNOWN 只核实。网站确认才创建 APPLIED，明确网站拒绝才返回 FAILED；其余结果为 UNKNOWN，保留授权已消费状态，等待核实。服务重启不恢复旧 Page 或控件引用，丢失浏览器会话的尝试不重新点击。

## 验收入口与边界

```powershell
pnpm typecheck
pnpm exec vitest run --maxWorkers=1
pnpm build
pnpm package:win
pnpm browser:smoke:packaged
node scripts/application-v2-real-smoke.mjs
git diff --check
```

真实 Chrome 测试按单 worker 执行，避免多个可见窗口争用。HTTPS Greenhouse 夹具记录实际提交请求次数；HTTP 和浏览器界面测试覆盖二次确认，业务测试覆盖原子消费、到期、撤销依据、部分失败、用户修改和中断重放，恢复测试验证迁移前备份、文件及消费状态保留。

实站验收使用明确的虚构测试标记，不创建授权、不调用提交工具，结果保存在 `artifacts/application-v2-real-smoke.json`。已观察到真实页面的国家选择有 244 个选项，超过冻结 CHOICE 的 50 项上限；该控件报告 UNSUPPORTED，不能通过缩减选项或擅改冻结定义绕过。实站填写、上传和审阅结果以该记录为准。

中文、多页 PDF 验收输出在 `artifacts/application-v2/resume-preview.pdf`；渲染检查确认中文字形和分页可读。

原架构测试的字符串正则将契约目录 `application-form` 误判为 application 层，已有断言保留；新增架构测试按实际包路径验证依赖边界。冻结测试和旧注册表测试继续验证历史规范与 v1 隔离，实际激活另由 v2 注册表及端到端测试验证。

## 本轮改动清单

- application：新增 `src/ports/application-v2.ts`、`src/services/application-v2.ts`；扩展 `src/ports/browser.ts`、`src/ports/store.ts`、`src/services/career.ts`。
- infrastructure：新增 `src/sqlite/migrations/002.ts`、`src/sqlite/repositories/application-v2.ts`、`src/browser/resume-renderer.ts`；扩展 `src/sqlite/repositories/store.ts` 和已有 Playwright 浏览器实现。
- Agent：修改 `src/tools/index.ts`、`src/runtime/index.ts`、`src/context/index.ts`、`src/workflows/index.ts`，按 v2 任务注册与续跑。
- 服务端：新增 `apps/server/src/http/application-v2.ts`；修改 `http/app.ts`、`bootstrap/main.ts` 组装、受认证 API 和真实交互派发。
- contracts／SDK／界面：新增 `packages/contracts/src/api/application-v2.ts` 和 `apps/web/src/cards/ApplicationPanel.tsx`；修改 `packages/sdk/src/index.ts`、`apps/web/src/shell/App.tsx`。原冻结候选 DTO、v1 注册表与既有测试断言未改写。
- 依赖：`package.json`、`pnpm-lock.yaml` 新增精确运行依赖 `pdf-lib@1.17.1`；沿用既有 `playwright-core@1.63.0` external 打包配置。
- 验收：新增 `tests/application-v2/helpers.ts`、`https-fixture.ts` 及 `{service,browser,http,recovery,ui,architecture}.test.ts`、`scripts/application-v2-real-smoke.mjs`；扩展 `scripts/browser-packaged-smoke.mjs`。
- 记录：本文件、`docs/browser-driver.md`、`docs/form-material-contracts.md`；`artifacts/application-v2-real-smoke.json`、`artifacts/application-v2/resume-preview.pdf` 和首张页面预览。

工作区已有未提交的冻结契约及驱动改动，未清理或覆盖。migration 和备份流程已在临时文件数据库验收；实际用户数据库将在使用新版服务首次启动时先备份再增量升级，没有为了验收提前升级用户数据。

## 2026-10-07 实测记录

- `pnpm typecheck`：通过。
- `pnpm exec vitest run --maxWorkers=1`：200 项通过、1 项失败；唯一失败为上述已有架构测试，未修改断言。
- 最后补充相同 operationId 并发重放与真实包依赖边界测试：22 项通过；提交争用不产生第二次点击。随后浏览器、HTTP、恢复和界面复测共 5 项通过。
- HTTPS Greenhouse 夹具通过真实 ToolRegistry 调用六个工具，审阅 READY，二次用户确认后提交成功；首次及所有重放／核实合计实际 POST 为 1 次。浏览器界面单独验证点击首次确认不产生授权，专用确认 Modal 才保存授权。
- `pnpm build` 和 `pnpm package:win`：通过；Windows 包内解析 playwright-core／pdf-lib、懒启动本机 Chrome、字段实际回读和 TXT／PDF 导出通过。安装包探针实际提交请求为 0，未覆盖当前系统安装。
- 实际 Greenhouse 页面：识别到文本、URL、附件和单选控件，以及超过冻结上限的 244 项国家选择；随后出现 CAPTCHA_REQUIRED 和未许可 iframe，操作拒绝。完整实站填写／上传／审阅未通过，未授权、未调用提交工具。该缺口保留，不放宽域名或绕过验证码。
- `git diff --check`：通过；既有测试断言未修改。

验收结论：六个工具已进入 v2 实际运行注册表，本地真实浏览器链路和包内运行已验证；真实网站提交和整套自动申请业务尚未验收。

## 真实投递验收补测：Anduril

2026-10-07 用户授权选择公开岗位、生成虚构测试简历并尝试真实投递。目标为 Anduril 的 2026 Early Career Software Engineer（Greenhouse jobId `4802146007`），不是 Greenhouse 公司岗位。

- `artifacts/application-v2/mork.pdf` 由现有服务 PDF 导出生成，同一字节以 `mork.pdf` 注册到临时文件仓库。单页 A4，14,155 字节，正文显著标注虚构测试申请；页面渲染检查通过。
- 实站脚本改用实际 ToolRegistry，保存每阶段结果、观察、截图和写请求 URL；新增显式交互接管与绑定实际 reviewId 的提交确认入口。默认仍不提交，`--submit` 必须同时指定 `--interactive`。不自动生成专用确认输入。
- 实际运行通过保存简历、导出 PDF、打开申请页面和读取表单。读取到 30 个控件；国家 244 项、学校 100 项、学科 100 项超过冻结 CHOICE 的 50 项上限，毕业年份为未支持的 `input:number`，四项均为必填。
- 适配器同时报告 `CAPTCHA_REQUIRED`、未许可 iframe 和导航阻塞。该状态是适配器检测结果，不代表已证实用户可见的验证码挑战。仅人工接管不能消除上述必填控件的契约限制；验收进程在接管等待时主动停止。
- 实站报告及截图位于 `artifacts/application-v2/real-greenhouse/2026-10-07T05-04-30-115Z/`。原 Anthropic 报告保留。授权记录、提交尝试、已投递记录均为 0；观测到的写请求为 Greenhouse Snowplow 遥测，不是申请提交。

本次实站结果为阻塞，未进行填写、上传或真实提交，不能宣称真实投递验收通过。继续需要另行确认契约与驱动变更，或另选兼容的目标表单；本轮未放宽契约、域名、iframe 或提交校验，未新增依赖或 migration。

复现命令：`node scripts/application-v2-real-smoke.mjs "https://boards.greenhouse.io/andurilindustries/jobs/4802146007?gh_jid=4802146007" --submit --interactive`。补充必填不支持控件预检后，后续运行会在人工接管之前明确返回 `FORM_FIELD_UNSUPPORTED`。

验证：`pnpm typecheck`、`pnpm build` 通过；`pnpm exec vitest run tests/application-v2/browser.test.ts tests/application-v2/ui.test.ts tests/browser --maxWorkers=1` 共 4 个文件、20 项通过。脚本语法与 `git diff --check` 通过。必填预检为本次实测后的脚本补充，未再做第二次实站运行，不将其记作已实站复测。

## 一天 TTL 与到期复验交付记录

本次修改：新增 `packages/contracts/src/application-form/revalidation.ts`；修改 application v2 端口与服务、SQLite v2 记录解析、启动组装、既有继续核对路由、v2 状态 schema、Agent 工作流提示和 ApplicationPanel。新增 `tests/application-v2/revalidation{,-browser,-http,-recovery,-ui}.test.ts`；测试 helpers 增加显式策略选择，原测试断言保持不变。没有新增依赖或 migration，没有修改配对码时限。

- `pnpm typecheck`：通过。
- 完整回归 `pnpm exec vitest run --maxWorkers=1`：225 项通过、1 项失败，仍为原有架构正则误判。完整回归后补充恢复及界面测试，并复测最终续期计时逻辑；新增五个测试文件共 25 项通过。
- 真实 Chrome＋本地 HTTPS：过期且未变时续用同一授权，首次提交、核实和重放合计 POST 为 1；复验后点击前修改网页值时返回 UNKNOWN，合计 POST 为 0。
- 精确到期、依据撤销／正文变化、字段约束和附件字节变化、会话丢失、取消与执行权丢失均已覆盖；并发消费只保存一份凭据。模拟凭据写盘失败验证授权消费与尝试事务回滚。SQLite 重开保留原确认记录、复验凭据和已消费尝试，schema 版本仍为 1、2。
- 未授权的过期卡只读刷新入口经过认证、幂等重放测试；不调用模型，不填写，不产生授权，保持等待首次确认。界面验证完整日期时间、“已复验续期”及过期卡的复验入口。
- `pnpm build`、`pnpm package:win`：通过；`pnpm browser:smoke:packaged` 在新版 app.asar 中解析运行依赖并懒启动本机 Chrome，真实字段回读、TXT／PDF 导出通过，实际提交请求为 0。没有覆盖系统现有安装。`git diff --check` 通过。

## Greenhouse 阻塞修复与实站重跑（2026-10-07）

用户已明确授权继续修复上述阻塞并重跑真实投递。本次仅修改材料控件策略、BrowserPort 数字约束、application 定义核对、Agent 字段提示、Playwright 驱动、实站验收脚本及相应测试／文档；未新增依赖或 migration，已有测试断言保持原样。

- 材料控件运行修订 2.1：原始单选标签上限为 1000，保留历史 2.0 冻结登记；数字控件仍为字符串 TEXT，实际 min/max/step 参与保存与复验。
- 驱动等待 Greenhouse 异步菜单加载并批量读取选项；国家从实际唯一选中选项读取完整标签，不从 `+1` 猜测国家。仅精确允许已观察到的辅助子框架，排除它们的表单／提交控件；invisible 徽标不误判为可见挑战，真实可见挑战仍需接管。
- 按字段分开真实工具调用，避免整张表单超过单次工具时限。填写结果逐项要求答案与实际回读完全相等；测试资料明确属于虚构申请，真实用户 profile 不修改。
- 实站 `2026-10-07T05-41-57-404Z` 的 22 项必填全部精确回读；上传至 S3 后网页出现 `mork.pdf` 卡片并移除原生 input，导致旧驱动返回 ATTACHMENT_UPLOAD_FAILED。该次未创建授权、未点击申请提交。
- 文件控件改为绑定实际 Greenhouse 上传容器，捕获真实浏览器 File，在原容器的当前可见附件卡片文件名吻合时读取实际字节摘要。删除及同名文件重新选择均重新核对；没有原生 input 时不允许再次写入。浏览器字节回读不冒充远端存储摘要。
- 定向回归：`pnpm exec vitest run tests/browser/greenhouse-controls.test.ts tests/browser/playwright.test.ts --maxWorkers=1` 为 21 项通过；`pnpm exec vitest run tests/application-v2 tests/contracts/greenhouse-controls.test.ts tests/contracts/materials.test.ts tests/contracts/application-freeze.test.ts --maxWorkers=1` 为 89 项通过；`pnpm exec vitest run tests/browser/lifecycle.test.ts tests/contracts/application-form.test.ts --maxWorkers=1` 为 20 项通过。最终 `pnpm typecheck`、`pnpm build` 通过。

`2026-10-07T05-54-43-632Z` 复测揭示附件显示时序：S3 返回 201，最终文件字节吻合，但驱动第一次读发生于附件卡片完成前。驱动新增最长 10 秒的可见附件卡片等待；真实 Chrome 夹具延迟 600 毫秒再展示附件，专项及原浏览器测试再次 21 项通过，application 浏览器提交／复验链路另复测 3 项通过。类型检查、构建、脚本语法检查通过。

最终实站重跑目录为 `artifacts/application-v2/real-greenhouse/2026-10-07T06-04-49-886Z/`；先上传再填字段，实际上传已回读 UPLOADED，文件名、类型、14,155 字节和 SHA-256 匹配。实际后续结果以该目录的 `report.json` 为准。脚本在实际审阅 READY 后等待绑定本次 reviewId 的人类专用确认，不自动制造授权。

2026-10-07T06:11:44.670Z 实际审阅达到 READY：22 项必填全部 MATCHED，6 项选填 EMPTY，简历 UPLOADED、选填 Cover Letter EMPTY，issues=[]。本次 reviewId 为 `3ef9d345-e7cd-45c5-964e-49e74934de21`，审阅有效期至 2026-10-08T06:11:44.670Z。已保存 `review.png`，浏览器与验收进程停在本次专用确认等待；尚未创建提交授权、未调用提交工具，不能记为真实投递成功。

2026-10-07 用户随后明确确认本次真实提交。专用响应成功创建授权；07:28:02.624Z 实际发送一次 `POST https://boards.greenhouse.io/andurilindustries/jobs/4802146007`，响应为 HTTP 428。提交工具和两次只读核实均为 UNKNOWN，未重复点击。07:29:41.300Z 保存最终报告、`submission-result.png` 与 `submission.sqlite` 并结束验收进程；数据库 integrity_check=ok，授权 1、提交尝试 1、已投递记录 0。

人工检查最终截图发现网页要求输入已发往 `mock-acceptance@example.invalid` 的 8 位邮箱安全码，Submit application 按钮禁用。此前选择的虚构邮箱不能收信，因而本次真实投递仍未完成。该事实记录在报告 `manualInspection`，不修改驱动 UNKNOWN 判定、不伪造拒绝或成功证据。后续完成必须使用用户允许且能收验证码的邮箱，重新核对变更后的表单及审阅；本次授权已消费，不能重用或自动重投。

用户随后提供可收信的测试联系邮箱。验收脚本新增 `PAOCHI_REAL_TEST_EMAIL` 环境变量，仅覆盖表单 Email 答案；简历正文和用户 profile 不改。提交页面文本保存范围从 6000 扩为 24000 字符，并在等待核实前立即保存截图，避免遗漏表单底部的验证提示。`node --check scripts/application-v2-real-smoke.mjs` 及局部 diff 检查通过。本次重跑目录为 `artifacts/application-v2/real-greenhouse/2026-10-07T07-34-27-805Z/`，实际 Email 已精确回读，附件 UPLOADED；最终审阅／提交状态以该次报告为准。

`2026-10-07T07-34-27-805Z` 完成 14 项填写后，CONFLICT OF INTEREST 菜单未读到实际选项，快照变为 UNSUPPORTED 并触发 FORM_REFERENCE_STALE；该次授权和提交尝试均为 0。驱动对菜单观察增加至多一次 Escape 后重新展开重读，仍读取当次 DOM 选项，不缓存或复用旧选项。新增真实 Chrome 测试模拟第一次展开没有选项、第二次异步显示菜单；浏览器 22 项、application 提交／复验 3 项通过，类型检查、构建通过。最终重跑目录改为 `artifacts/application-v2/real-greenhouse/2026-10-07T07-43-25-540Z/`。

2026-10-07T07:50:51.611Z，该次实际审阅 READY，22 项必填全部 MATCHED，用户提供的新表单邮箱已实际回读，简历 UPLOADED，issues=[]。reviewId 为 `1b0cf1b8-0f76-4ed3-9ff4-c89460d0e0af`，有效期至 2026-10-08T07:50:51.611Z；`review.png` 已保存。验收进程与浏览器保留在新审阅的专用确认等待，未创建新授权或发送新申请 POST。用户观察到的反复滚动源于每次完整页面观察都会展开再收起所有自定义菜单；真正填写时点击匹配的菜单项，最终回读证明答案已落到控件。当前驱动保留该全量观察行为，没有以缓存选项替代实时复验。

用户随后通过专用确认选项批准本次真实提交。2026-10-07T07:52:33.961Z 本次实际申请 POST 发出一次，07:52:34.956Z 收到 HTTP 428；初次提交及只读核实均为 UNKNOWN。保存的完整页面文本和 `submission-result.png` 明确显示网站提示验证码已发往用户提供的 Outlook 邮箱，并要求输入 8 位安全码。验收进程（本次只核实等待）和 Chrome 会话保持打开，等待用户在网站完成邮箱验证；不重复点击提交，不提前认定已投递。现有申请工具没有邮箱验证码写入入口，该步需在当前页面人工完成。
