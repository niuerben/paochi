# 推荐规范

## 模块定位

* **物理位置**：跨模块协同（`packages/contracts/`、`packages/agent/`、`packages/infrastructure/`、`apps/server/`）。
* **系统定位**：基于独立工具管道的求职推荐评估与闭环反馈系统。
* **核心分层**：
  * **智能体层（`RecommendAgent`）**：负责推荐任务编排，调用评估工具与推送工具完成端到端交付；
  * **重排工具（`rerank_jobs`）**：完整封装“多路召回 ➔ 规则粗排 ➔ 语义精排 ➔ 阈值过滤 ➔ 品牌打散”推荐流水线；
  * **推送工具（`recommend_jobs`）**：负责将达标候选条目原子写入 `recommendations` 物理表（代码契约名 `push_jobs`）。

---

## 内部结构

系统严格按职责划分物理边界，严禁越层耦合：

```text
paochi/
├── packages/contracts/src/
│   ├── career/recommendations.ts # Recommendation 实体与四态状态枚举
│   ├── career/jobs.ts            # Job 实体与召回查询模型 (JobQuery)
│   └── agent/tools.ts            # 工具契约：rerank_jobs, recommend_jobs (现暂名 push_jobs)
│
├── packages/infrastructure/src/
│   ├── store.ts                  # SqliteStore: 底层存储读写（召回查询、黑名单提取、推荐存盘）
│   └── model.ts                  # ModelPort: 承接重排工具的大模型推理调用
│
├── apps/server/src/
│   ├── scheduler.ts              # BackgroundScheduler: SEARCH_JOB 完成后级联入队 RECOMMEND_JOB
│   └── http/app.ts               # HTTP 网关: 推荐展示与交互状态回写
│
└── packages/agent/src/
    ├── context.ts                # Context: 装配智能体运行指令与检查点视图
    ├── tools.ts                  # ToolRegistry: 挂载工具及承载 rerank_jobs / recommend_jobs 底层流水线
    └── runtime.ts                # RecommendAgent: 编排调用 rerank_jobs 与推送工具交付推荐结果
```

---

## 协作架构

```mermaid
flowchart TD
    subgraph SCHED["后台调度层 (apps/server/src/scheduler.ts)"]
        BG_SCHED["BackgroundScheduler"]
    end

    subgraph AGENT["智能体决策层 (packages/agent/src/)"]
        CTX["Context\n(context.ts)"]
        RA["RecommendAgent\n(runtime.ts)"]
    end

    subgraph TOOLS["推荐工具层 (packages/agent/src/tools.ts)"]
        T_RERANK["rerank_jobs"]
        T_REC["recommend_jobs"]
    end

    subgraph INFRA["基础设施层 (packages/infrastructure/src/)"]
        STORE["SqliteStore\n(store.ts)"]
        MODEL["ModelPort\n(model.ts)"]
        JOBS[("jobs 表")]
        PREF[("preferences 表")]
        RES[("resumes 表")]
        COMP[("companies 表")]
        REC[("recommendations 表")]
        RR[("runtime_records 表")]
    end

    %% 1. 任务调度
    RR -->|"SEARCH_JOB 成功 ➔ 级联入队 RECOMMEND_JOB"| BG_SCHED
    BG_SCHED -->|"claimNextTask 出队拉起"| RA
    CTX -->|"注入目标上下文"| RA

    %% 2. 智能体调度重排工具
    RA -->|"1. 调用重排工具"| T_RERANK

    %% 3. rerank_jobs 内部封装多级召回排序管道
    T_RERANK -->|"2. 多路召回 + 已投排除 (ACHIEVED)"| STORE
    STORE -.->|"查询"| JOBS
    STORE -.->|"查询"| PREF
    STORE -.->|"查询"| RES
    STORE -.->|"查询"| COMP
    STORE -.->|"读写"| REC
    STORE -.->|"读写"| RR
    STORE -->|"返回过滤候选池 (<=200条)"| T_RERANK
    T_RERANK -->|"3. 本地规则粗排截断 (Top 30) ➔ 请求四维语义精排"| MODEL
    MODEL -->|"返回评分、理由与风险标记 flags"| T_RERANK
    T_RERANK -->|"4. 低分截断 (<60) + 品牌打散 ➔ 返回 Top 10 候选"| RA

    %% 4. 推送交付
    RA -->|"5. 调起推送工具，交付评估结果"| T_REC
    T_REC -->|"6. 写入 PENDING 状态"| STORE
```

---

## 核心机制

### 重排工具

`rerank_jobs` 工具向 `RecommendAgent` 提供评估接口，内部封装推荐算法漏斗管道：

1. **阶段一：多路候选召回**（调用 `SqliteStore`，总池 $\le 200$）：
   * **增量优先路**：优先纳入关联 `SEARCH_JOB` 新采集入库的岗位，保障时效性；
   * **偏好简历路**：提取 `preferences` 求职偏好与 `resumes` 核心技能匹配有效岗位；
   * **活跃兜底路**：在信息较少时按采集时间倒序补充活跃 `OPEN` 岗位；
   * **已投状态收敛**：结合 `recommendations` 记录，仅选取尚未达成投递（非 `ACHIEVED`）的开放岗位。
2. **阶段二：规则粗排优选**（确定性计算，截断至 **Top 30**）：
   * 按加权公式计算初筛分，聚焦优质候选：
     $$\text{Score}_{\text{coarse}} = 0.35 \cdot S_{\text{keyword}} + 0.30 \cdot S_{\text{city}} + 0.20 \cdot S_{\text{freshness}} + 0.15 \cdot S_{\text{category}}$$
   * 计算维度涵盖：技能关键词匹配度、城市吻合度、发布时效衰减及招聘类别匹配。
3. **阶段三：语义精排打分**（调用 `ModelPort`）：
   * 结合用户 `Preference` 动态意向与 `Resume` 客观经历，对 Top 30 岗位原文进行四维量化打分：
     * **技能栈契合（40 分）**、**意向相关（25 分）**、**硬门槛匹配（20 分）**、**平台含金量（15 分）**；
   * 输出基于 JD 原文的针对性推荐理由（`reason`），并标定需留意的潜在匹配风险（`flags`）。
4. **阶段四：阈值筛选与打散**（收口至 **Top 10**）：
   * **有效分筛选**：保留达到 **60 分** 的匹配岗位；
   * **品牌打散**：同企业保留综合评分最高的 **2 条** 岗位，同职能穿插排列，保障推荐列表丰富度。

---

### 推送工具

`recommend_jobs` 工具（代码契约名 `push_jobs`）承接评估产物并完成原子落库：

1. **时序承接**：直接将当前任务中 `rerank_jobs` 计算产出的优质候选集作为输入参数。
2. **保真交付**：以精排给出的 `jobId`、`score`、`reason` 评估结果为准，原样写入推荐库。
3. **卡片就绪**：通过 `SqliteStore` 以 `PENDING` 状态原子写入 `recommendations` 表，供下游消费；若经算法重排无达标岗位，以空推荐集正常完结任务。

---

## 接口契约

`rerank_jobs` 评估输出项须严格遵守下述结构约定：

| 字段名称 | 类型定义 | 取值范围 | 质检标准 |
| :--- | :--- | :--- | :--- |
| `jobId` | UUID | 库中真实 `OPEN` 岗位 | 不在黑名单中，且必须源自本轮召回 |
| `score` | Number | `0 ~ 100` | 工具过滤后均应 $\ge 60$；推送严禁改写 |
| `reason` | String | 非空字符 | 须包含基于个人经历或 JD 要求的具体依据 |
| `flags` | String[] | 默认 `[]` | 存在硬性风险标记时禁止由 `recommend_jobs` 落库 |

---

## 验收准则

在重构验证中必须满足以下 6 项准则：

1. **AC-REC-01（工具边界内聚）**：
   * 多路召回、黑名单初筛、规则粗排、大模型精排及品牌打散必须完整内聚于 `rerank_jobs` 工具内部，`RecommendAgent` 不得越层直接查询岗位表。
2. **AC-REC-02（粗排截断与降噪）**：
   * 候选池超过 50 条时，`rerank_jobs` 必须先经规则粗排截断至 Top 30 再送入 `ModelPort`；精排后必须剔除 $<60$ 分条目并满足单企业最多 2 条的打散限制。
3. **AC-REC-03（交付流转衔接）**：
   * `RecommendAgent` 调用 `rerank_jobs` 完成多维评估后，将达标条目通过 `recommend_jobs` 执行原子落盘；若无达标岗位，以空集正常终结任务。
4. **AC-REC-04（评估推送物理隔离）**：
   * `recommend_jobs` 严禁跳过 `rerank_jobs` 盲推，严禁篡改精排分值与理由，且禁止任何 `flags` 非空岗位通过校验。
5. **AC-REC-05（已投排除防御）**：
   * `ACHIEVED` 已投岗位在 `rerank_jobs` 召回过滤及 `recommend_jobs` 落库检验双重环节均被硬性拦截，历史状态不被覆写。
6. **AC-REC-06（空结果诚实收口）**：
   * 若经筛选过滤后无任何合格岗位，应以空推荐集安全终结任务，严禁编造低分或凑数岗位推送。
