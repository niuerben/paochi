# 模块规范：agent 智能体包 (spec_agent.md)

## 1. 模块定位与职责
* **物理位置**：`packages/agent/`
* **定位**：全系统的**层3自主执行核心**。
* **核心职责**：
  * 驱动大模型自主决策循环（Run Loop），管理执行配额与上下文预算。
  * 维护检查点（Checkpoint）与状态快照，提供高可用的崩溃恢复与幂等执行机制。
  * 管理工作流流水线与工具分发调用。

---

## 2. 内部结构与职责

```text
packages/agent/
├── src/
│   ├── runtime/          # 执行引擎：Run 调度循环、硬性配额熔断、检查点生成与租约控制
│   ├── workflows/        # 核心业务流水线：机会发现与材料定制填报流程编排
│   ├── context/          # 上下文装配器：事实检索注入、多轮 Token 预算裁剪与快照打包
│   ├── memory/           # 记忆管理器：短期对话管理与多层语义记忆检索
│   ├── tools/            # 工具执行网关：权限校验、超时控制、回执持久化与重试策略
│   └── index.ts          # Agent 引擎入口与工厂函数
└── test/                 # 运行循环、中断重试与检查点恢复测试
```

---

## 3. 核心机制设计

1. **防失控硬性配额**：
   * 单次 Run 最多允许 **5 次 ModelCall**、**8 次 ToolCall**，总体执行超时 **90 秒**。超过阈值强制终止 Run 并记录 `TOOL_BUDGET` 错误。
2. **崩溃幂等恢复机制**：
   * 每次工具调用前生成输入指纹（`inputHash`），执行结果即刻落库（`ToolExecution`）；
   * 系统重启恢复时，依据 Checkpoint 重放历史步骤，已成功调用的工具直接返回缓存回执，杜绝外部副作用重复触发。

---

## 4. 状态流转模型 (State Transition Model)

Agent 系统的状态流转分为两个正交维度：**长周期的业务工单状态机 (WorkItem)** 与 **短周期的单次执行生命周期 (Run)**。

### 4.1 WorkItem (工单) 状态机

```mermaid
stateDiagram-v2
    [*] --> QUEUED: 触发器/用户指令创建 (绑定 dedupeKey)
    QUEUED --> RUNNING: 调度器领取任务 (加租约锁 leaseUntil)
    
    state RUNNING {
        [*] --> Executing
        Executing --> Executing: ModelCall / ToolCall
    }

    RUNNING --> WAITING_INPUT: Agent 挂起 (发现事实缺项/等待用户确认卡片)
    WAITING_INPUT --> RUNNING: 用户完成交互 (唤醒调度器，创建下一代 Run)

    RUNNING --> SUCCEEDED: 业务目标达成 (提交存证完成)
    RUNNING --> FAILED: 达到最大重试上限 / 致命业务异常
    RUNNING --> CANCELLED: 用户主动取消 / 关联实体失效

    WAITING_INPUT --> CANCELLED: 用户放弃或超时关闭

    SUCCEEDED --> [*]
    FAILED --> [*]
    CANCELLED --> [*]
```

* **`QUEUED`**：待办工单已持久化，已通过 `dedupeKey` 幂等校验，等待调度器拉起。
* **`RUNNING`**：已被调度进程持有租约，正由活跃的 `Run` 实例驱动。
* **`WAITING_INPUT`**：执行循环暂停，工作状态被 `checkpointId` 保存，等待用户外部决策。
* **`SUCCEEDED` / `FAILED` / `CANCELLED`**：终端归档状态。

---

### 4.2 Run (单次执行尝试) 生命周期流转

```mermaid
stateDiagram-v2
    [*] --> RUNNING: 实例拉起 (加载 Checkpoint / 上下文)

    RUNNING --> WAITING_INPUT: 产出确认卡片 / 保存 Checkpoint
    RUNNING --> SUCCEEDED: 正常推进至终态 / 无挂起调用
    RUNNING --> FAILED: 触发硬性配额 (5次模型/8次工具/90秒超时) / 代码崩溃
    RUNNING --> CANCELLED: 执行中收到中断信号
    RUNNING --> INTERRUPTED: 进程意外闪退 / 租约超时被外部重拾

    WAITING_INPUT --> [*]
    SUCCEEDED --> [*]
    FAILED --> [*]
    CANCELLED --> [*]
    INTERRUPTED --> [*]
```

* **`generation` (代次递增)**：同一 WorkItem 每次从 `WAITING_INPUT` 或 `INTERRUPTED` 重新拉起时，新建一个 Run 实例，`generation` 自动 +1。
* **`INTERRUPTED`**：当服务器重启或崩溃，未正常标记成功的 Run 被调度器巡检发现租约过期（`leaseUntil < now`），标记为 `INTERRUPTED` 并自动创建下一代 Run 重新从 Checkpoint 恢复。

---

### 4.3 整体执行与恢复时序图 (Runtime Execution & Recovery Flow)

```mermaid
sequenceDiagram
    autonumber
    participant S as 调度器 (Scheduler)
    participant W as WorkItem 仓储
    participant R as Run 运行时
    participant LLM as 大模型 (TanStack AI)
    participant T as 工具执行器 (Tools)
    participant U as 用户界面 (Web/Desktop)

    S->>W: 领取 QUEUED 工单 (锁定租约 30s)
    S->>R: 创建 Run (generation=1)
    
    loop 执行循环 (最多5次模型 / 8次工具)
        R->>LLM: 组装上下文发送 ModelCall
        alt 模型请求调用工具
            LLM-->>R: 返回 tool_calls
            R->>T: 执行工具 (生成 inputHash)
            T-->>R: 返回结果并写入 ToolExecution
        else 模型判定需要用户决策
            LLM-->>R: 产生交互卡片 (如缺少偏好信息)
            R->>W: 写入 Checkpoint 快照
            R->>W: 更新 WorkItem 状态为 WAITING_INPUT
            R->>U: 推送交互卡片并结束本次 Run
        end
    end

    Note over R,U: ... 用户数小时后在界面点击完成决策 ...

    U->>W: 写入用户 Response
    S->>W: 重新领取 WAITING_INPUT 工单
    S->>R: 创建新 Run (generation=2, 挂载原 Checkpoint)
    R->>LLM: 恢复上下文继续执行
    R->>W: 业务完成，更新 WorkItem 为 SUCCEEDED
```
