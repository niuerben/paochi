# 项目计划

本项目采用 **Antigravity 全栈闭环工作流**，按业务闭环顺序依次推进，单个闭环通过“数据可观测、功能可体验、链路可测试”三可标准并经用户审计确认后，再进入下一闭环。

---

## 闭环总览

当前版本支持自动搜岗、AI 深度匹配、单话题对话和面试真题整理。用户可从岗位详情检索公开面经，按轮次和考点查看题目及来源。

| 闭环阶段 | 核心目标 | 当前状态 |
| :--- | :--- | :--- |
| **闭环一：对话记忆** | `MainAgent` 流式对话、偏好简历记忆、账号隔离、雾蓝晴空工作台 | 已实现（待审计） |
| **闭环二：全天搜推** | `BackgroundScheduler` 7×24 巡航、`SearchAgent` 采集、`RecommendAgent` 重排、负反馈降权 | 已有搜岗与推荐功能 |
| **闭环三：投递跟进** | 材料准备、投递流程与人工接管、Offer 决策 | 后续规划，当前版本不支持批量自动投递 |

---

## 闭环一：对话记忆

### 目标边界

打通**契约 ➔ 存储 ➔ 智能体 ➔ 网关 ➔ SDK ➔ 前端**全链路，实现多用户物理隔离的求职对话及长期记忆管理。

### 核心交付

1. **账号隔离**：`users`、`user_sessions`（`scrypt` + `HttpOnly Cookie`），`preferences`、`resumes`、`sessions`、`messages`、`model_configs`、`sync_events`、`runtime_records` 全量按 `user_id` 隔离。
2. **记忆注入**：`MainAgent` 装配 `Context`（注入 `Preference`、`Resume`、`Session`、`Message`），支持对话中调用 `update_preference` 改写长期偏好。
3. **前端工作台**：雾蓝晴空双栏底板、左下角**账号聚合卡**、底部可拉伸/拉顶单话题对话舱（发信展开、轮次折叠、锚点轨）、可折叠左栏。
4. **工程验收**：集成测试（含多用户隔离、边界防线、重启持久化）、Playwright 浏览器端到端及真实大模型实弹对话。

---

## 闭环二：全天搜推

### 目标边界

打通**定时巡航 ➔ 多源采集 ➔ 五段重排 ➔ 精选推送 ➔ 负反馈降权**的 7×24 无人值守找工作闭环。

### 核心交付

1. **调度引擎**：激活 `BackgroundScheduler` 与 `timers.ts` 空闲轮询，`SEARCH_JOB` 完成后自动级联入队 `RECOMMEND_JOB`，记录真实任务进度与 `24h` 值班密度。
2. **采集去重**：`SearchAgent` 轮询 `CompanyDirectory`（`lastSearchedAt`），按 `content_hash` + `platform_job_id` 指纹去重写入 `Job`。
3. **推荐重排**：`RecommendAgent` 执行 `rerank_jobs`（召回 ➔ 粗排 ➔ 精排 ➔ 阈值 ➔ 品牌打散），通过 `recommend_jobs` 原子写入 `Recommendation` 四态表。
4. **记忆重写**：`generator.ts` 提取推荐负反馈与历史教训执行偏好 Rewrite；前端 `精选直投`、`岗位库` 消费真实推荐流，批量 `[不感兴趣]` 写入 `VIEWED` 并注入粗排黑名单。

---

## 闭环三：投递跟进（后续规划）

### 目标边界

以下为规划目标，尚未形成可用的自动投递闭环。

### 规划内容

1. **材料备料**：基于 `Job` 与 `Resume` 生成 `Preparation` 与 `Artifact`（定制简历及打招呼语），支持前端预览修改及确认。
2. **队列投递**：前端 `投递篮` 与 `BatchQueueDock` 对接后端批量调度，按 `设置 → 投递规则` 节流间隔驱动 `BrowserPort` 自动填表，落库 `Application`。
3. **人工接管**：遇到登录校验、验证码或最终提交确认时，在 `Checkpoint` 挂起为 `WAITING_INPUT` 并推送前端接管卡，处理后断点续跑。
4. **跟进决策**：投递回执异步追踪及 `Offer` 条件录入比对；集成 `apps/desktop` Electron 托盘后台保活与安装打包。
