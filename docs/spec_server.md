# 服务规范

## 模块定位

* **物理位置**：`apps/server/`
* **系统定位**：后端常驻宿主，负责装配系统依赖、对外暴露 HTTP 服务，承载双调度器独立进程。
* **核心职责**：
  * 装配 Application、Agent、Infrastructure，对外暴露 HTTP 接口与 SSE 数据通道；
  * 运行 `mainScheduler` 进程，负责 `mainQueue` 队列任务调度；
  * 运行 `backgroundScheduler` 进程，负责 `backgroundQueue` 队列任务调度；
  * 保障双进程物理隔离与 SQLite 数据库单实例锁保护。

---

## 目录结构

```text
apps/server/
├── src/
│   ├── bootstrap/        # 服务引导：单实例锁、环境加载、日志轮转
│   ├── http/             # Hono HTTP 路由分发、请求体校验、SSE 事件广播
│   ├── scheduler.ts      # 调度中枢：双调度器进程管理、空闲计时、级联编排、记忆生成
│   └── index.ts          # 服务统一启动入口
└── test/                 # HTTP 接口契约校验、SSE 流推送、双调度器测试
```

---

## 核心机制

### 进程架构

系统采用双调度器独立子进程架构，彻底解耦前台交互与后台批处理：

```mermaid
graph TD
    subgraph mainQueue ["mainQueue"]
        T_MAIN["Task: MAIN"]
    end

    subgraph backgroundQueue ["backgroundQueue"]
        T_SEARCH["Task: SEARCH_JOB"]
        T_RECOMMEND["Task: RECOMMEND_JOB"]
    end

    SCHED_MAIN["mainScheduler (进程 1)"]
    SCHED_BG["backgroundScheduler (进程 2)"]

    SCHED_MAIN -->|"调度 (new MainAgent)"| T_MAIN
    SCHED_BG -->|"调度 (new SearchAgent)"| T_SEARCH
    SCHED_BG -->|"调度 (new RecommendAgent)"| T_RECOMMEND

    T_MAIN -. "create_task 追加" .-> T_SEARCH
    T_SEARCH -. "成功后触发" .-> T_RECOMMEND
    SCHED_BG -. "空闲满 60 秒创建" .-> T_SEARCH
```

1. **`mainScheduler` (进程 1)**：
   * 专职前台队列（`mainQueue`）调度；
   * 独立进程运行，保障前台交互低延迟与用户响应即时性；
   * 后台大批量网页抓取或重排计算绝不阻塞本进程。
2. **`backgroundScheduler` (进程 2)**：
   * 专职后台队列（`backgroundQueue`）调度；
   * 独立进程运行，负责长耗时爬虫与重排计算；
   * 单任务超时、异常崩溃限制在子进程内部，绝不扩散至前台交互服务。

---

### 队列流转

调度器基于任务实体状态机进行出队管理，实现无感知动态分流：

1. **实体与状态**：
   * `Task` 作为持久化实体与调度执行单位，持有运行状态（`QUEUED`、`RUNNING` 等）；
   * `Run` 仅作为单次执行快照（记录上下文度量与开销），不包含状态机。
2. **双队列划分**：
   * **`mainQueue`**：承载 `MAIN` 类型任务；
   * **`backgroundQueue`**：承载 `SEARCH_JOB` 与 `RECOMMEND_JOB` 类型任务。
3. **动态实例化**：
   * 智能体不从属于队列，完全保持被动执行；
   * `mainScheduler` 出队任务时，动态 `new MainAgent(deps)` 并执行；
   * `backgroundScheduler` 出队任务时，依据任务类型动态分流：
     * 若类型为 `SEARCH_JOB`，动态 `new SearchAgent(deps)` 执行；
     * 若类型为 `RECOMMEND_JOB`，动态 `new RecommendAgent(deps)` 执行。

---

### 任务生成

后台调度器（`backgroundScheduler`）在空闲 60 秒自动创建默认 `SEARCH_JOB` 任务时，严格遵循以下拼装规范：

1. **会话归属 (`sessionId`)**：
   * 采用系统后台专属常驻会话 UUID（`00000000-0000-0000-0000-000000000000`）；
   * 物理隔离后台探索轨迹与前台用户活跃会话，防止历史上下文交叉污染。
2. **目标选取 (`targetCompany`)**：
   * 调度器向 `companies` 表执行查询：`SELECT * FROM companies WHERE status = 'VERIFIED' ORDER BY last_searched_at ASC NULLS FIRST LIMIT 1`；
   * 优先选取最久未探测或从未探测的企业，实现全库 200 家科技大厂公平轮询。
3. **意图拼装（`Rewrite`）**：
   * **动态偏好**：从 `preferences` 提取用户当前生效的求职偏好提示词（目标岗位、意向城市、排斥条件等）；
   * **已投排除**：从 `recommendations` 表提取已标记为 `ACHIEVED`（已投递）的岗位 ID 及标题，避免重复探测与推荐；
   * **意图重写**：调用内部重写模版，将偏好提示词与已投排除清单重写为自然语言，填入 `task.reason`（例如：“针对腾讯官方招聘门户探索前端开发岗位；结合偏好避开外包岗，排除已投递岗位 X”）；
   * **结构化载荷**：将目标企业名称、官方校招/社招入口 URL、关键词与排除列表以结构化 JSON 存入 `task.payload`。
4. **实体入队**：
   * 组装完整的 `Task` 实体，标定 `type = 'SEARCH_JOB'`、`status = 'QUEUED'`，调用 `store.createTask()` 推入 `backgroundQueue`。

---

### 触发机制

后台任务流转遵循“空闲轮询 + 事件级联 + 手动追加”三驱动模式：

1. **空闲触发**：
   * `backgroundScheduler` 实时监听 `backgroundQueue` 状态；
   * 队列一旦进入空闲状态立即启动计时器；
   * 连续空闲满 60 秒，自动调用任务生成机制创建新的 `SEARCH_JOB` 任务入队。
2. **级联触发**：
   * `SEARCH_JOB` 类型的 Task 成功完成（`SUCCEEDED`）后，调度器立即捕获事件；
   * 自动级联创建 `RECOMMEND_JOB` 类型任务推入 `backgroundQueue`，无缝流转至岗位重排流程。
3. **动态投递**：
   * `MainAgent` 可通过工具 `create_task` 在运行时向后台队列动态追加新的 `SEARCH_JOB`。

---

### 容错隔离

1. **租约防死锁**：
   * 调度器出队认领任务必须调用 `claim` 锁定租约；
   * 执行中持续维持心跳，进程意外崩溃后租约过期，自动释放供后续代次接管。
2. **推荐流转闭环**：
   * `RecommendAgent` 执行 `rerank_jobs` 完成精排评估；
   * 达标结果调用 `push_jobs` 推送至 `recommendations` 表；
   * 若经评估无达标岗位，以空结果集安全终结任务。
3. **排他写保护**：
   * 通过 `data/instance.lock` 文件锁确保同一时刻只有一个 Node.js 服务宿主拥有 SQLite 写入权。

---

## 验收准则

### 调度验收

在系统实现与集成测试中，服务模块必须满足以下 5 项验收准则：

1. **AC-SERVER-01 (双进程物理隔离)**：
   * `mainScheduler` 与 `backgroundScheduler` 必须运行在独立的 Node.js 进程中；
   * 后台调度进程崩溃或强制杀死，前台主交互调度进程与 HTTP 服务正常运行。
2. **AC-SERVER-02 (队列分流准确性)**：
   * `mainQueue` 队列任务只能由 `MainAgent` 认领执行；
   * `backgroundQueue` 中 `SEARCH_JOB` 任务由 `SearchAgent` 执行，`RECOMMEND_JOB` 任务由 `RecommendAgent` 执行，严禁类型错位。
3. **AC-SERVER-03 (空闲触发重写)**：
   * `backgroundQueue` 无可执行任务时开始 60 秒倒计时；
   * 满 60 秒后自动生成 `SEARCH_JOB` 任务入队，任务包含系统后台专属 `sessionId`，且 `reason` 融合了 `preferences` 偏好提示词与 `ACHIEVED` 已投排除重写。
4. **AC-SERVER-04 (抓取完成级联推荐)**：
   * `SEARCH_JOB` 执行成功并落库后，必须在单事务内创建关联的 `RECOMMEND_JOB` 并推入后台队列。
5. **AC-SERVER-05 (无状态被动实例)**：
   * 调度器认领任务后按需创建对应 Agent 实例，Agent 执行完毕立即销毁，不驻留跨任务内存状态。
