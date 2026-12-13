# 测试规范

## 模块定位

系统测试体系遵循**契约驱动**、**三层隔离**、**逆向设防**准则，按“包内单测 ➔ 端内组件 ➔ 全局总装”三层架构组织，由 Antigravity 全权设计与验收。

---

## 目录结构

```text
paochi/
├── packages/
│   ├── contracts/test/       # 契约包：实体、工具、Web 状态契约单测
│   ├── agent/test/           # 智能体包：Context、AgentRuntime、推荐质量、包级 smoke/
│   ├── infrastructure/test/  # 基础设施：SqliteStore、ModelPort、BrowserPort、包级 smoke/
│   └── sdk/test/             # 客户端包：PaochiClient、SyncSubscriber 单测
├── apps/
│   ├── server/test/          # 服务端：调度进程、任务生成、HTTP 路由单测
│   └── web/test/             # 前端：组件结构、视觉令牌、零冗余文案校验
└── tests/
    ├── architecture/         # 架构守卫：全仓依赖边界校验
    ├── cases/                # 剧本层：给 Agent 顺序阅读并用 Browser-Use 实操的 MD 用例
    ├── integration/          # 集成层：多包串联闭环集成与重启持久化
    ├── e2e/                  # 端到端：Playwright 真实浏览器交互
    └── smoke/                # 实弹冒烟：真实大模型 API 全链路验证
```

---

## 核心机制

### 契约包

| 文件 | 覆盖重点 | 依据 |
| :--- | :--- | :--- |
| `web-contracts.test.ts` | 雾蓝晴空令牌、底舱状态、批量队列、设置契约 | `MISTY_SKY_THEME_TOKENS` |
| `browser-tools.test.ts` | `getJobPage`、`exportJobs`、`webSearch` 入参出参设防 | `browserToolSpecs` |
| `boundaries.test.ts` | 交互卡片、策略常数、路由信封与实体版本约束 | `interactionPolicy` |

### 智能体包

| 文件 | 覆盖重点 | 依据 |
| :--- | :--- | :--- |
| `context.test.ts` | 26,000 字符淘汰、`revoked` 过滤、12 条窗口、`summaryThrough` 单调递增 | `Context` / AC-RUNTIME-13 |
| `runtime.test.ts` | 原子认领、先写检查点后调工具、幂等重放、等待输入提交、代次屏障、预算熔断 | `AgentRuntime` / AC-RUNTIME-01..08 |
| `matrix-agents.test.ts` | `MainAgent`、`SearchAgent`、`RecommendAgent` 工具装配及完成判定 | 智能体矩阵 |
| `recommend-quality.test.ts` | `rerank_jobs` 五段流水线、品牌打散、`ACHIEVED`/`DISLIKE` 硬排除 | `RecommendAgent` |
| `smoke/` | `vivo` 校招实弹导出、`tech20` 多源检索与 CSV 落盘 | 实弹基线 |

### 基础设施

| 文件 | 覆盖重点 | 依据 |
| :--- | :--- | :--- |
| `browser.test.ts` | `getJobPage` 五大动作、`NEED_TAKEOVER`、`exportJobs`（BOM/转义/异常）、`webSearch` | `BrowserPort` |
| `smoke/` | OPPO / vivo 全量校招翻页窃听、`ModelPort` 真实连通冒烟 | 外部招聘源 |

| 企业 | 真实入口 | 关键识别机制 | 预期基线 |
| :--- | :--- | :--- | :--- |
| **小米** | `https://xiaomi.jobs.f.mioffice.cn/internship/` | 锁定飞书招聘实习门户，规避仅 7 岗的 `hr.xiaomi.com` | $\ge 500$ 岗 |
| **百度** | `https://talent.baidu.com/jobs/list` | 激活左侧【实习生招聘】➔【日常实习项目】 | $\ge 500$ 岗 |
| **腾讯** | `https://join.qq.com/post.html?query=p_104` | 绑定 `post.html`，识别 `.btn-next` 翻页器 | $\ge 70$ 岗 |

### 客户端包

| 文件 | 覆盖重点 | 依据 |
| :--- | :--- | :--- |
| `sdk.test.ts` | `PaochiClient` REST 信封解析、异常拦截、`SyncSubscriber` 游标追踪 | `docs/spec_sdk.md` |

### 端应用

| 文件 | 覆盖重点 | 依据 |
| :--- | :--- | :--- |
| `apps/web/test/web-workbench.test.ts` | 9 大模块完备性、底舱单话题约束、零冗余提示文案 | `docs/spec_web.md` |
| `apps/server/test/` | 后台调度进程、任务生成器与周期巡航回归 | `docs/spec_server.md` |

### 闭环一

#### 集成链路

文件：`tests/integration/loop1-dialogue-memory.test.ts`

| 用例 | 输入与问答内容 | 断言结果 |
| :--- | :--- | :--- |
| **偏好改写闭环** | 写入简历“6年 React 19 与 TypeScript 前端架构经验”与偏好“拒绝外包”，发送消息“帮我把上海 AI 工作台团队优先级调高，别推外包” | `Context` 注入简历及偏好至 `MainAgent`；工具 `update_preference` 将偏好更新为“拒绝外包，优先上海 AI 工作台团队”；状态与 `sync` 事件同步落盘 |

#### 边界持久化

文件：`tests/integration/loop1-boundaries-persistence.test.ts`

| 用例 | 输入与场景 | 断言结果 |
| :--- | :--- | :--- |
| **未配模型兜底** | 模型未配置时发送消息“你好” | 返回状态 `QUEUED`，落盘助手引导“尚未配置 AI 模型，请点击右上角设置填写” |
| **超长记忆裁剪** | 写入 `9,500` 字偏好、`14,500` 字简历及 `20` 条 `1,800` 字历史消息 | `Context.compactContext()` 裁剪至 $\le 26,000$ 字符且不抛异常 |
| **非法参数拦截** | 发送空白消息 `"   "`；请求 `GET /api/v1/sync?after=-5` | 分别拦截并返回 `400 INVALID_INPUT` 及 `400 INVALID_CURSOR` |
| **重启恢复** | 文件型 SQLite 写入简历、偏好并提问“帮我评估一下当前竞争力”，关闭重开后再更新偏好 | 全部 `Session`、`Message`、`Preference`、`Resume` 恢复完整，增量游标连续 |
| **模型持久化** | 通过 `POST /api/v1/system/model` 保存 `Response` 协议与密钥后关闭数据库并重建服务端实例 | 重启后 `GET /api/v1/system/health` 与 `state` 仍返回 `modelConfigured: true`，无需重填密钥 |
| **环境变量启动** | 空库状态下向 `createServerApp` 注入 `MODEL_*` 环境变量 | 服务端自动完成 `ModelPort` 初始化，`modelConfigured: true` |

#### 浏览器端到端

文件：`tests/e2e/loop1-web-playwright.test.ts`

| 步骤 | 页面真实操作 | 断言结果 |
| :--- | :--- | :--- |
| **防误触** | 点击底部输入框 `Agent 对话输入` | 底舱保持收起，`收起底仓` 按钮不出现 |
| **配置同步** | 在 `设置 → AI 配置` 填入本地测试接口及 Key；在 `记忆档案` 填入偏好与简历 | 状态显示 `已连接` 及 `已同步` |
| **长对话交互** | 连续输入 4 轮“第 N 轮讨论：测试长对话”并回车 | 第 1 轮展开底舱，第 4 轮后前 2 轮折叠；点击 `对话锚点轨` 第 1 点跳回并展开第 1 轮 |
| **左栏折叠** | 点击左栏分割线中央 `<` 耳片再点击 `>` | 左栏宽度从 `>250px` 收起至 `0px` 再恢复 |
| **刷新持久化** | 执行 `page.reload()` 后打开底舱及 `记忆档案` | 第 4 轮回复与偏好/简历文本完整保留 |

#### 实弹对话

文件：`tests/smoke/loop1-live-dialogue.smoke.test.ts`（调用 `.env` 中的 `TEST_MODEL_*` 真实大模型）

| 轮次 | 真实提问内容 | 断言结果 |
| :--- | :--- | :--- |
| **背景预设** | 写入简历“6年高级前端工程师，核心技术栈：React 19、TypeScript、Vite、Electron，主导过 AI 工作台项目”，偏好“期望城市上海，薪资 30k 以上” | 数据落库 |
| **第 1 轮·问答** | “根据我的简历，我投 AI 工作台前端岗位有什么核心优势？简短回答。” | `MainAgent` 任务达到 `SUCCEEDED`，生成基于简历的文本回复 |
| **第 2 轮·纠偏** | “请帮我把求职偏好更新为：期望城市上海，拒绝外包，薪资底线 35k 以上。” | `MainAgent` 自主调用 `update_preference`，`Preference` 含“35”或“外包” |
| **第 3 轮·召回** | “我刚刚更新的薪资底线是多少？我简历里的主要框架是什么？” | `Context` 跨轮装配最新记忆，回复同时命中 `35` 及 `React` |

#### 全栈实弹

文件：`tests/smoke/loop1-live-e2e.smoke.test.ts`（Playwright 浏览器 + 真实 Hono 服务端重启 + 真实大模型 API）

| 阶段 | 真实操作与提问 | 断言结果 |
| :--- | :--- | :--- |
| **界面配模型** | 打开浏览器 `设置 → AI 配置`，选择 `Response` 协议并填入 `.env` 真实模型与密钥保存；同步 `记忆档案` | 状态显示 `已连接` 与 `已同步` |
| **实弹改偏好** | 底舱输入“请帮我把求职偏好更新为：期望城市上海，拒绝外包，薪资底线 38k 以上。”并回车 | 绝不出现“尚未配置 AI 模型”，界面真实渲染偏好更新回执 |
| **重启再召回** | 关闭并重启 Hono 服务端与 SQLite，刷新浏览器且不重填密钥，提问“我刚刚更新的薪资底线是多少？简短回答数字即可。” | 服务端从 SQLite 自动恢复模型配置，真实大模型跨重启召回并答出 `38` |

### 闭环二

#### 集成链路

文件：`tests/integration/loop2-search-recommend.test.ts`、`tests/integration/loop2-crawler-cooldown.test.ts`

| 用例 | 输入与场景 | 断言结果 |
| :--- | :--- | :--- |
| **用户隔离** | A/B 两用户导入岗位；推进共享企业游标；分别以 `guest`、普通用户、`test`、`admin` 查询健康状态 | `jobs` 按 `user_id` 严格隔离；`companies.last_searched_at` 全站共享；仅 `test` 与 `admin` 读取 `.env` 模型回退 |
| **静默设置** | 查询默认巡航配置并修改 `quietModeEnabled: true`，重启服务实例后复查 | 默认 `quietModeEnabled: false`（`23:00–07:00`），修改后跨重启持久化恢复 |
| **分页检索** | 导入 25 条混合 `OPEN` / `CLOSED` 状态岗位，组合传入 `status`、`keyword`、`limit=20`、`offset` | 返回精准 `items` 切片及 `total`、`openCount`、`closedCount`，第二页返回剩余 5 条 |
| **推荐调优** | 导入高匹配与低匹配岗位后连续触发巡航；随后连续调用 `/api/v1/recommendations/dislike` 达到阈值 | 单次巡航最多推 1 条 `>= 75` 分岗位入精选；累计负反馈达 `NEGATIVE_REWRITE_THRESHOLD` 自动重写 `Preference` 并清零待处理信号 |
| **本地仿真** | 起 3 个本地异构模拟站（JSON、HTML、缺字段/超长文本），`SearchAgent` + `BrowserPort` 自动抓取并推进时钟跳过冷却期 | 冷却期内不重复抓 A，冷却结束自动续抓 B/C，全部 JD 准确落入当前用户 `岗位库` |
| **重启续抓** | 抓完公司 A 后关闭并重启 `Server` 与 `Scheduler`，保留 SQLite 游标并在冷却结束后触发续抓公司 B | 不从头重抓 A，从断点续抓 B；两站 JD 无重复且完整入 `岗位库` |
| **满载混跑** | 配置 12 家站点（含正常、SPA 动态、超时/`NEED_TAKEOVER` 异常、极端格式），按 `CRUISE_MAX_COMPANIES=10` 巡航 | 第 1 轮扫 10 家并跳过异常不卡死，冷却后第 2 轮自动续抓第 11、12 家，全部成功 JD 入 `岗位库` 并支持 20 条/页分页 |

#### 浏览器端到端

文件：`tests/e2e/loop2-web-playwright.test.ts`

| 步骤 | 页面真实操作 | 断言结果 |
| :--- | :--- | :--- |
| **访客门禁** | 未登录态点击底部 `Agent 输入` 或尝试触发岗位操作 | 强制弹出 `AuthModal` 登录框，后台不触发巡航请求 |
| **静默开关** | 使用 `test` / `test123` 登录后展开顶栏 `自动巡航`，勾选 `启用夜间静默 (23:00–07:00)` 并刷新页面 | `GET /api/v1/cruise/settings` 持久化为 `true`，刷新后复选框仍保持勾选 |
| **异构渲染** | 切至 `岗位库`，在包含缺薪资、超长无换行、特殊字符/HTML 转义、多城市等 25 条异构岗位下逐一点击查看 `详情主页` | 全部公司 JD 渲染正常，无白屏、无控制台报错、缺失字段优雅兜底 |
| **分页全选** | 在 `岗位库` 切换 `全部` / `在招` / `已下架`、输入关键词搜索并翻页，按 `Ctrl+A` 全选当前页 | 300ms 防抖请求 `/api/v1/jobs`，数量角标与 `< 1 / 2 >` 分页条准确联动，`Ctrl+A` 仅选中当前页 |
| **负向反馈** | 在 `精选直投` 选中推荐岗位，点击 `不感兴趣` 并选择原因“外包” | 该推荐从 `精选直投` 移除，`Preference` 累计负向信号，达到阈值后自动改写偏好原文 |

#### 全栈实弹

文件：`tests/smoke/loop2-live-e2e.smoke.test.ts`（Playwright 浏览器 + 公网真实企业站 + 真实 `SEARCH_ENGINE`/`SEARCH_API_KEY` + 真实 `TEST_MODEL_*` 大模型）

| 阶段 | 真实操作与场景 | 断言结果 |
| :--- | :--- | :--- |
| **冷启动抓企** | 登录 `test` / `test123`，在 `设置 → 记忆档案` 写入真实简历与偏好并保存，触发 `COLD_START` 真实抓取公网企业 A（如腾讯 `join.qq.com`） | 真实推进 `companies.last_searched_at` 游标，将抓回的真实 JD 写入 `test` 用户 `岗位库` |
| **冷却续抓企** | 推进测试冷却窗口到期后触发下一轮巡航，自动续抓结构迥异的公网企业 B（如小米飞书门户） | 不重复抓未过冷却期的企业 A，成功续抓企业 B 并将其真实 JD 写入 `test` 用户 `岗位库` |
| **模型推精选** | 真实大模型对公网抓回的 A/B 岗位打分并推送精选 | 仅 `score >= RECOMMEND_MIN_SCORE`（75）的最高分岗位进入 `精选直投`（单次最多 1 条），低分留在 `岗位库` |
| **异构展示** | 在 Playwright 中切换 `精选直投` 与 `岗位库`，分别点击公网 A、B 两家公司 JD 验证详情显示，并执行 `[不感兴趣]` 负反馈 | A/B 两家真实异构 JD 均渲染正常无报错；负反馈达到阈值后真实大模型重写 `Preference`，刷新重启后完整恢复 |

---

## 验收准则

### 分层边界

| 测试层级 | 物理目录 | 职责范围 | 严禁越界 |
| :--- | :--- | :--- | :--- |
| **包单测层** | `packages/*/test/` | 单包纯逻辑、Zod 契约、单端口行为（含包级 `smoke/`） | 禁止跨包起 HTTP 服务或拉起浏览器 |
| **端组件层** | `apps/*/test/` | 单端内部校验（`web` 组件令牌、`server` 路由调度单测） | 禁止在端内测试中拉起另一端应用 |
| **全局总装层** | `tests/` | 跨包闭环集成、Playwright 端到端、架构守卫、全链路冒烟 | 禁止在此编写单函数级细碎单测 |

### 设计边界

1. **契约对齐**：所有测试 Fixture 必须经 `@paochi/contracts` 导出的 Zod Schema 校验，严禁私造匿名数据类型。
2. **零强转**：禁止使用 `as unknown as` 或 `any` 绕过类型检查。
3. **单用例单主题**：每个 `it(...)` 聚焦单一行为，不揉杂无关断言。
4. **一模块一单测**：包内源码 `src/<module>.ts` 严格对应 `test/<module>.test.ts` 的 1:1 镜像关系。
5. **逆向设防**：优先还原恶劣边界（超限上下文、非法游标、断点冲突、零进展死循环），确保测试具备真实拦截力。

### 实施边界

1. **同名实例化**：被测类必须与契约接口完全同名，严禁测试私有别名。
2. **生命周期内聚**：浏览器等重资源由被测模块内部闭环管理，外部禁止裸调底层 `close()`。
3. **日常隔离**：常规 `pnpm test` 自动排除 `**/*.smoke.test.ts`，耗时重冒烟通过 `pnpm test:smoke` 显式触发。

```bash
pnpm test               # 全量日常测试（自动排除 smoke）
pnpm test:unit          # 包内单测 + 端组件测试
pnpm test:integration   # 跨包集成 + 架构守卫
pnpm test:e2e           # Playwright 真实浏览器端到端
pnpm test:smoke         # 真实大模型 + 外部网站实弹冒烟
```
