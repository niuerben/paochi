# Playwright 浏览器驱动

## 邮箱验证码入口

Security code / verification code / one-time-code 控件从普通材料观察中排除，验证页面的原始错误文本不返回模型。可见邮件验证提示与唯一输入框共同形成本地挑战；可见 CAPTCHA 仍要求人工接管。

验证时按网页长度／pattern 约束填写，不限定为纯数字。原申请控件与附件回读必须仍匹配审阅快照，验证码控件不参与材料版本比较。挑战认领后只允许一次续提点击；网站明确返回验证拒绝才允许新的输入挑战，网络不确定性只核实。适配器不会为验证码操作启动截图或 trace，浏览器异常返回固定说明。

成功核实限定原申请 URL、实际观察到的表单提交目标或原岗位 `/confirmation` 路径，要求明确网站成功文本。仅状态码或 URL 变化不是成功证据。

内部 BrowserPort 与 Playwright 适配器已接入 v2 材料、文件、授权及六个申请工具。当前运行状态和业务验收边界见 [v2 激活记录](application-v2-activation.md)；下方驱动阶段的实测记录保留为历史记录。

运行依赖为 playwright-core 1.63.0，控制本机 Chrome。首次 open 才启动可见窗口，启用浏览器沙箱，使用 DATA_DIR/browser/chrome 独立持久化资料目录。服务实例共享一个 context，申请会话各有独立页面，同一会话操作串行。Chrome 缺失、资料目录占用、页面关闭及目标拒绝分别返回可识别的错误；没有浏览器安装、备用驱动或已有浏览器连接逻辑。

BrowserPort 提供 open、observe、fill、upload、closeSession、close，并增加由 application 专用的 prepareSubmission、submitPrepared、submissionEvidence。原始观察记录控件、选项、值、附件摘要和网页校验信息，不赋予字段事实／偏好／叙述类别。Task／Job 归属、材料依据、授权和文件认证由 application 验证；端口验证已建立会话的绑定。服务启动入口组装适配器并负责关闭，不向模型或 HTTP 暴露任意操作能力。

允许域为调用方显式提供的精确 hostname。HTTPS 导航、重定向各跳及 iframe 都校验允许域；需要重放非 GET 请求的 307／308 重定向交给用户处理。支持原生文本输入、textarea、URL、单选 select、radio 和单文件输入；其余控件返回 UNSUPPORTED。登录以可见密码控件、验证码以明确控件标记识别；未知页面或受阻页面要求接管，不保证识别所有招聘平台的认证流程。

控件引用绑定实际元素及 frame，替换元素或重新导航会失效。稳定映射 ID 与每次读取的 observationId 分开；revision 包含实际值、控件、约束、文件内容摘要和网站校验，不包含时间及无关动画。原生 maxlength 按网站的 UTF-16 计数执行，不改写冻结材料契约的 Unicode code point 规则。字段值回读不 trim；FILLED 表示已实际写入并回读，匹配判断仍属于后续审阅。

上传仅由受信任的文件解析器提供实际字节，检查源版本、元数据、UTF-8／PDF 文件签名、MIME 和网页大小要求，比较浏览器 File 对象的文件名、类型、长度及 SHA-256。导出阶段另外通过 pdf-lib 验证 PDF 可解析。浏览器文件控件回读也不等于招聘网站服务器已接受附件；网站确认仍须业务审阅和提交核实。生产实例已注入按 fileId、源版本及字节摘要验证的文件解析器。

Greenhouse 的 `.file-upload` 在上传后会移除原生 input。驱动以同一个实际上传容器保持附件引用，在 change 捕获阶段保存浏览器实际选中的 File 对象；等待可见附件卡片完成（最长 10 秒），仅当原容器仍连接、当前可见附件卡片的文件名吻合时，读取该 File 的字节与 SHA-256。删除附件后回到空控件；同名文件重新选择仍按新 File 字节核对。没有实际 input 的已上传状态不能再次写入，需先移除附件。该回读不证明远端存储的字节摘要。

当前材料控件运行修订 2.1 支持数字 TEXT 约束、最多 1000 个实际加载的单选标签及 Greenhouse 异步菜单；国家完整标签优先从唯一 aria-selected 选项回读，不能从共享电话区号推断。辅助框架及可见验证码规则见 [材料控件运行修订](form-material-contracts.md#用户授权的材料控件运行修订-21)。

写入前复验当前快照和原值，拒绝覆盖用户修改。部分失败逐项返回；页面中途关闭时保留已有结果，observationState=LAST_KNOWN，要求重新核对，不冒充新观察。取消停止后续动作并关闭当前会话页面，已发生的网页变化不回滚或自动重试。启动／导航超时 30 秒，原生控件操作及文件解析超时 10 秒。

## 验证入口

- `pnpm browser:smoke`：独立运行适配器测试，使用本地 HTTPS 表单和真实、可见 Chrome，不调用模型或注册候选工具。
- `pnpm package:win`：构建 Windows NSIS 安装包。
- `pnpm browser:smoke:packaged`：使用 win-unpacked 中的实际 Electron 可执行文件和 app.asar，验证生产依赖解析、懒启动、Chrome 操作、精确回读及关闭。可追加参数指定可执行文件路径。

HTTPS 夹具证书及私钥仅供 localhost 测试；测试进程对该夹具关闭证书校验，不安装系统证书，生产适配器保持证书校验。验收创建和清理 OS 临时目录，不使用现有用户数据。打包验收不安装或覆盖系统已有应用。

## 实测记录（2026-10-07）

- 本机 Windows，Chrome 154.0.8037.98；真实浏览器验收 18 项通过，无未处理异常。上传元数据比较和登录密码脱敏另做定向回归，2 项通过。
- `pnpm typecheck`、`pnpm build`、`git diff --check` 通过。
- 其余回归测试 157 项通过，1 项失败：既有 `tests/architecture/dependencies.test.ts:18` 用子串匹配判断依赖，将 contracts 内部的 `../application-form/index.js` 误认为 application 层导入。该路径在本轮实施前已存在；没有修改该测试断言或冻结契约。
- Windows NSIS 构建及包内浏览器验收由 `pnpm browser:smoke:packaged` 执行；记录包含 app.asar 内 playwright-core 的实际解析路径、懒启动及填写回读结果，夹具提交请求为 0。此验收覆盖打包运行时，没有进行系统安装或真实招聘网站投递。
