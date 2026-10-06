# 求职个人 Agent v1.0 项目计划

## 一、目标与总体方案

一周内交付个人独立部署的求职 Agent，使用 TypeScript、SQLite、响应式 Web 和 Windows 客户端。一个窗口以决策选项卡为主，自由输入为辅。

两条主工作流：`scan-opportunities` 发现、判断与反馈；`prepare-and-apply` 准备材料、辅助本人提交、记录申请、跟进进展和正式 Offer。对话贯穿两条工作流。

实施从契约与领域规则开始，文档从项目目录和 Agent 架构展开。

## 二、项目目录与模块定义

```text
paochi/
├─ apps/
│  ├─ server/src/{bootstrap,http,scheduler}
│  ├─ web/src/{shell,cards,features,platform}
│  └─ desktop/src/{main,preload,platform}
├─ packages/
│  ├─ agent/src/{runtime,workflows,sessions,context,memory,tools,checkpoints}
│  ├─ contracts/src/{common,domain,commands,events,tools,interaction,api}
│  ├─ domain/src/{profile,opportunity,preparation,application,offer,interaction,notification}
│  ├─ application/src/{services,ports}
│  ├─ infrastructure/src/{sqlite,model,sources,files,notifications,ag-ui}
│  ├─ sdk/
│  └─ ui/
├─ tests/{contracts,architecture,integration,recovery,fixtures}
├─ docs/
└─ data/{app.sqlite,artifacts,backups}
```

Agent 组织执行；Domain 定义业务语义；Application 协调用例和事务；Contracts 定义数据；Infrastructure 实现具体能力；SDK 连接前端。模块依赖由测试约束。

技术为 pnpm workspace、TypeScript strict、Hono、Zod、TanStack AI、AG-UI、React、Vite、Electron、Vitest。一个本机实例管理数据，手机经 API 配对连接。Windows 保持托盘时后台继续，彻底退出或关机后停止；常开主机可独立部署。

## 三、Agent 工作流与单窗口交互

Session 是持续交互；WorkItem 是待处理工作；Run 是调度领取后的一次执行；Step 是模型或工具步骤；ModelCall 是单次模型请求。准备任务、申请和 Offer 是独立业务对象。

```mermaid
flowchart TD
    A[用户动作 / 业务变化 / 定时触发] --> B[关联 Session]
    B --> C[保存 WorkItem]
    C --> D[领取工作]
    subgraph R[Run]
        E[上下文与检查点] --> F[ModelCall]
        F --> G{下一步}
        G -->|工具| H[执行并保存回执]
        H --> F
        G -->|需要用户输入| I[交互卡]
        G -->|完成| J[保存结果]
    end
    D --> E
    I --> K[结束 Run，等待回答]
    K --> L[用户选择或补充]
    L --> D
```

`scan-opportunities` 保存真实 JD 与版本，初筛、检索画像和证据、判断、澄清、展示机会、收集兴趣与原因，然后进入准备流程。

`prepare-and-apply` 整理有依据的草稿、显示缺失项、等待确认、保存材料和打开原站，本人确认提交后记录申请；后续使用同一业务关联记录笔试、面试及 Offer。

岗位兴趣为 UNKNOWN／LIKE／DISLIKE，处理状态为 NEW／LATER／PREPARING／ARCHIVED。反馈默认只作用于当前岗位，扩大范围形成画像提案。Offer 态度为 UNRATED／LIKE／DISLIKE／MIXED，决定为 UNDECIDED／ACCEPTED／DECLINED／EXPIRED。

窗口由待处理入口、当前事项、决策卡、辅助输入和执行状态组成。机会提供准备、稍后、不感兴趣；澄清提供这次可以、以后可以、不接受；材料提供确认、修改、取消；Offer 的态度和决定分别提交。切换事项保留草稿，版本变化刷新卡片。

自动触发由普通代码处理：来源变化、确认画像、用户准备、回答卡片、申请和 Offer 更新产生去重 WorkItem；期限产生提醒。来源每 2 小时检查，期限每分钟检查，提前 24 小时和 2 小时提醒。

Inbox、在线窗口、Windows 通知分别记录。机会默认每天 2 次、澄清 1 次，免打扰 22:00～08:00。Notification 与 Delivery 分开，查看与处理分开。

上下文保存目标、工作流版本、对象版本、画像、证据、摘要、近期消息与预算。记忆分工作、会话、语义与事件四层。检查点保存完整模型步骤和工具回执；30 秒租约、10 秒续租，恢复沿用已保存结果。每 Run 最多 5 个 ModelCall、8 次工具调用、90 秒，同时最多两个 Run。

## 四、契约与持久化

Zod 为类型唯一来源。ID 使用 UUID，时间 UTC，修改命令带 operationId 和 expectedVersion。DTO、领域对象与数据库 Row 显式转换。

卡片保存对象版本、选项与 intent；Response 保存选择、补充、范围和操作 ID。工具使用独立输入输出 schema，业务效果、回执与事件同事务保存。

工具为 get_profile、get_job、get_application_context、list_evidence、read_public_source、save_assessment、save_draft、propose_profile_change、present_interaction、save_follow_up。

持久化 Session／Message、WorkItem／Run／Step／Checkpoint、ToolExecution、Profile／Evidence、Job／Opportunity／Feedback、Task／Artifact／Application／Offer、Proposal／Interaction／Response、Trigger、Notification／Delivery、DomainEvent／Usage。

API 前缀 /api/v1，资源覆盖 devices、profile、jobs、opportunities、sessions、work-items、runs、interactions、tasks、artifacts、applications、offers、triggers、notifications、sync 和 system。

SQLite 使用 WAL、外键和短事务。流式文本合并保存，日志轮转，备份一致性快照，空闲 checkpoint。

## 五、一周开发与验收

| 时间  | 重点                       | 结果               |
| ----- | -------------------------- | ------------------ |
| Day 1 | 类型、状态机、目录、数据库 | 核心契约与服务骨架 |
| Day 2 | 执行、工具、检查点         | 模型协议和恢复     |
| Day 3 | 扫描、画像、反馈           | 可解释机会         |
| Day 4 | 材料、申请、Offer          | 两条工作流贯通     |
| Day 5 | 单窗口与 SDK               | 选项交互           |
| Day 6 | Windows、配对、通知        | 安装与主动工作     |
| Day 7 | 测试、恢复、文档           | 分发与验收记录     |

首版覆盖文本资料、手动 JD、一个实测来源、材料草稿、手动进展、Offer、通知和恢复。后续扩展文件解析、更多来源、Outlook、Android 推送、自动学习和公网身份。

验收检查核心术语、两条工作流、明确上下文、独立兴趣和决定、统一工具契约、触发和通知去重、重启恢复、真实来源、Windows 运行和备份。实际验证结果与待验证项目见 [验收记录](docs/acceptance.md)。
