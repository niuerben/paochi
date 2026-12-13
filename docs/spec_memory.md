# 记忆规范

## 模块定位

* **物理位置**：跨模块协同（`packages/contracts/`、`packages/agent/`、`packages/infrastructure/`、`apps/server/`）。
* **系统定位**：全系统认知、偏好与反馈闭环中枢。
* **核心职责**：
  * 分离沉淀动态求职偏好提示词（`Preference`）与客观个人简历（`Resume`）；
  * 管理推荐已投递闭环（`ACHIEVED`）与已阅划走状态（`VIEWED`）；
  * 追踪科技企业招聘探索频次与岗位指纹；
  * 驱动后台记忆重写（Rewrite）与运行时上下文装配。

---

## 内部结构

记忆系统在工程代码中不设立单一臃肿模块，而是由各层现有构件共同承接：

```text
paochi/
├── packages/contracts/src/       # 记忆实体与端口契约
│   ├── career/index.ts           # 事实层实体：Preference, Resume
│   ├── career/recommendations.ts # 反馈层实体：Recommendation, RecommendationStatus
│   ├── career/company.ts         # 探索层实体：CompanyDirectory (lastSearchedAt)
│   ├── agent/runtime.ts          # 运行层实体：Task, Checkpoint, ToolExecution
│   └── agent/context.ts          # 上下文装配契约：ContextInput
│
├── packages/infrastructure/src/  # 记忆物理持久底座 (SqliteStore)
│   ├── store.ts                  # 七表物理分治、查询索引与原子落盘
│   └── seeds/companies.json      # 权威科技企业目录白名单种子
│
├── apps/server/src/scheduler/    # 记忆提取与重写引擎
│   ├── generator.ts              # 默认任务生成：画像偏好 + 负向事实 Rewrite 注入
│   └── timers.ts                 # 60 秒空闲轮询触发器
│
└── packages/agent/src/           # 记忆消费与执行引擎
    ├── context.ts                # Context 类：快照投影与固定窗口裁剪
    └── runtime.ts                # RecommendAgent: 负向记忆过滤与重排推荐
```

---

## 协作架构

记忆系统贯穿数据存储、调度生成、上下文装配与智能体消费的完整链路：

```mermaid
flowchart TD
    subgraph MEMORY_STORAGE["持久存储与记忆实体 (SqliteStore)"]
        PREF["preferences\n(动态偏好提示词)"]
        RES["resumes\n(客观个人简历)"]
        REC["recommendations\n(VIEWED / ACHIEVED)"]
        COMP["companies\n(last_searched_at)"]
        JOBS["jobs\n(content_hash, platform_job_id)"]
        RR["runtime_records\n(Task, Checkpoint, ToolExecution)"]
    end

    subgraph SCHEDULER["调度引擎与记忆重写 (apps/server/src/scheduler)"]
        BG_SCHED["backgroundScheduler\n(空闲 60s 触发)"]
        GEN["generator.ts\n(记忆提取 & Rewrite 重写)"]
    end

    subgraph CONTEXT_ENGINE["上下文引擎 (packages/agent/src/context.ts)"]
        CTX["Context 类\n(assembleMessages & compactContext)"]
    end

    subgraph AGENT_MATRIX["智能体矩阵 (packages/agent/src/runtime.ts)"]
        MA["MainAgent\n[create_task, get_jobs, update_preference]"]
        SA["SearchAgent\n[webSearch, getJobPage, exportJobs]"]
        RA["RecommendAgent\n[rerank_jobs, push_jobs]"]
    end

    %% 调度提取与重写
    BG_SCHED -->|"空闲轮询"| GEN
    PREF -.->|"读取偏好提示词"| GEN
    REC -.->|"提取 ACHIEVED 已投排除"| GEN
    COMP -.->|"读取最久未探测企业"| GEN
    GEN -->|"Rewrite 写入 task.reason\n载荷写入 task.payload"| RR

    %% 任务出队与执行
    RR -->|"claimTask 出队"| AGENT_MATRIX

    %% 上下文装配注入
    RR -.->|"task.reason 驱动 instruction"| CTX
    PREF -.->|"preference"| CTX
    RES -.->|"resume"| CTX
    CTX -->|"getContext / compactContext"| AGENT_MATRIX

    %% 消费与回写沉淀
    SA -->|"exportJobs 批量入库"| JOBS
    SA -->|"更新 last_searched_at"| COMP
    RA -->|"push_jobs 沉淀推荐"| REC
    MA -->|"反馈调整偏好提示词"| PREF
    MA -->|"更新客观个人简历"| RES
    AGENT_MATRIX -->|"保存 Checkpoint / ToolExecution"| RR
```

---

## 核心机制

### 记忆分层

记忆系统按生命周期与业务语义划分为四层物理拓扑：

1. **长期资产记忆（事实层）**：
   - **承载物理表**：`preferences` 与 `resumes`；
   - **核心实体**：`Preference`（动态求职偏好提示词、意向城市与排斥规则）与 `Resume`（客观学历、经历、项目与技能事实）；
   - **职责隔离**：用户对话反馈或表达“不喜欢”时，仅更新 `preferences` 偏好提示词，严禁污染 `resumes` 客观简历；流水数据翻新时两表均免受波及。
2. **决策反馈记忆（反馈层）**：
   - **承载物理表**：`recommendations`；
   - **核心实体**：`Recommendation`；
   - **状态事实语义**：
     - `VIEWED`（**已阅划走**）：用户已浏览或划走当前卡片，当批不再重复推送；若后续放宽 `preferences` 偏好，仍可重新参与匹配；
     - `ACHIEVED`（**已投递**）：用户达成投递闭环，锁定同岗位避免后续重复推荐。
3. **探索轮询记忆（探索层）**：
   - **承载物理表**：`companies` 与 `jobs`；
   - **核心实体**：`CompanyDirectory` 与 `Job`；
   - **调度依据**：`companies.last_searched_at` 时间戳记录探测历史，支撑后台调度器以 `last_searched_at ASC NULLS FIRST` 实现 200 家科技大厂的公平轮询；`jobs.content_hash` 实现采集指纹去重。
4. **短期工作记忆（运行层）**：
   - **承载物理表**：`runtime_records`；
   - **核心实体**：`Checkpoint` 与 `ToolExecution`；
   - **生命周期**：任务单次执行周期，记录阶段推进、度量开销、会话快照与工具幂等回执，支持崩溃安全接管。

---

### 提取重写

后台调度器（`backgroundScheduler`）在空闲 60 秒自动创建默认 `SEARCH_JOB` 时，通过 `generator.ts` 完成多源记忆融合与重写：

1. **多源提取**：
   - 从 `preferences` 查询用户当前生效的偏好提示词（`Preference`）；
   - 向 `recommendations` 表查询提取所有标记为 `ACHIEVED` 的已投递岗位标题与岗位标识；
   - 向 `companies` 表查询获取 `last_searched_at` 最早的一家认证企业（`status = 'VERIFIED'`）。
2. **意图重写 (Rewrite)**：
   - 调度器内部模板将动态偏好提示词与已投排除事实融合成自洽的自然语言描述；
   - 将重写内容注入 `task.reason`（例如：“针对目标公司官方门户探索 Web 开发岗位；结合偏好避开外包岗，排除已投递岗位 [ID1]”）；
   - 将目标企业信息、入口 URL、关键词与排除清单以结构化 JSON 填入 `task.payload`。
3. **消除多跳查询**：
   - Agent 执行任务时无需自行向数据库反复做多跳关联比对，直接基于 `task.reason` 明确执行边界与硬性排除项。

---

### 意图注入

[`Context`](file:///d:/2_program/paochi/packages/agent/src/context.ts) 上下文引擎负责将外部持久化记忆投影为大模型推理输入：

1. **指令映射**：
   - `Context` 在构造函数中提取 `task.reason`，直接映射为 System Message 的指导指令（`instruction`）。
2. **事实快照装配**：
   - 提取 `Preference` 偏好提示词与 `Resume` 客观简历文本（单段上限 10,000 字符）；
   - 提取最近 12 条对话消息（单条上限 2,000 字符）。
3. **固定窗口安全淘汰**：
   - 调用 `compactContext()` 时受 26,000 字符硬边界约束；
   - 超限时执行整条有序弹出：较早对话记录 $\rightarrow$ 简历冗余细节 $\rightarrow$ 偏好摘要保护性截断，确保模型序列化输入合法完整。

---

### 负向过滤

`RecommendAgent` 在执行岗位重排（`rerank_jobs`）与推荐入库时，落实记忆负向过滤设防：

1. **已投排除与偏好降权**：
   - 岗位曾被标记为 `status = 'ACHIEVED'`（已投递）：硬排除，不得向用户二次推荐；
   - 当批已阅划走（`VIEWED`）或处于 `PENDING` 的岗位：跳过当轮重推；
   - 用户反馈“不喜欢”某类岗位：由 `MainAgent` 提炼原因并更新 `preferences` 偏好提示词，使 `rerank_jobs` 在后续重排中自然降分或过滤同类岗位。
2. **正向沉淀**：
   - 匹配度达标且未被排除的优质岗位，调用 `push_jobs` 批量写入 `recommendations` 表（初始状态 `PENDING`），等待前台用户审阅。

---

### 游标摘要

对于长周期交互会话与多步推理工作流，记忆系统提供单调递增游标保护：

1. **游标单调约束**：
   - 会话压缩记录时，`summaryThrough` 游标严格单调递增（`through > session.summaryThrough`），禁止回退或重叠覆盖；
2. **状态快照延续**：
   - `Checkpoint.context` 固化记忆压缩状态（`{ summary, through }`），进程发生崩溃或热重启时，直接从游标处读取快照，无损延续上下文。

---

## 验收准则

### 记忆验收

在系统实现与端到端测试中，记忆系统必须满足以下 5 项验收准则：

1. **AC-MEM-01 (四层物理隔离)**：
   - 长期资产（`preferences` / `resumes`）、决策反馈（`recommendations`）、探索轮询（`companies`/`jobs`）与短期工作（`runtime_records`）必须物理分表存储；
   - 运行流水重置仅限清空 `runtime_records` 与 `collection_batches`，严禁波及偏好、简历、反馈与探索数据。
2. **AC-MEM-02 (偏好简历分离)**：
   - `preferences`（动态偏好提示词）与 `resumes`（客观简历事实）必须独立存储与更新，`recommendations` 仅保留 `PENDING`、`VIEWED` 与 `ACHIEVED` 三种状态。
3. **AC-MEM-03 (重写注入自洽性)**：
   - 后台调度器自动生成的 `SEARCH_JOB` 任务中，`task.reason` 必须完整包含 `preferences` 偏好提示词与 `ACHIEVED` 已投排除的自然语言重写；
   - `Context` 实例解析生成的 System Message 必须包含该重写指令。
4. **AC-MEM-04 (固定窗口安全截断)**：
   - 当简历、偏好与消息总字符数超出 26,000 限制时，`compactContext()` 必须按确定性优先级整条弹出数据，产出消息合法完整。
5. **AC-MEM-05 (反馈偏好闭环)**：
   - 用户将推荐项标记为 `ACHIEVED` 或通过 `MainAgent` 更新 `preferences` 后，下一次后台空闲 60s 任务与重排均能体现最新偏好与排除结果。
