# 模块规范：contracts 契约包 (spec_contracts.md)

## 1. 模块定位与职责
* **物理位置**：`packages/contracts/`
* **定位**：全系统的**层0基石**，整个 Monorepo 唯一的单一事实来源（Single Source of Truth）。
* **核心职责**：
  * 定义所有业务实体、输入输出参数、API 请求/响应、大模型工具调用的 Zod Schema 与 TypeScript 类型。
  * 保持零业务副作用与零 IO 依赖（除 Zod 库外无第三方运行时依赖）。
* **规范链条与变更向上传导约束**：
  * **契约严格依赖规范**：契约代码由上级规范 [`docs/spec_contracts.md`](file:///D:/2_program/paochi/docs/spec_contracts.md) 派生；
  * **向父节点逐层同步**：当由于实现需要发生契约调整（字段增删、类型变更）时，**必须第一时间向上同步更新 `spec_contracts.md`，进而联动更新 `spec.md` 及根节点《项目计划》**，杜绝未备案的隐式接口变更。

---

## 2. 目录与文件清单 (五大核心主题分类)

```text
packages/contracts/
├── src/
│   ├── foundations/      # 1. 基础规范 (标量、安全策略、实体注册表)
│   │   ├── common.ts     # UUID、时间戳、基础 Command 结构、通用 Result 包装、Scope 枚举
│   │   ├── policies.ts   # [P0] 操作安全边界、执行红线策略与人工审批规则
│   │   └── registry.ts   # 全局实体注册表 (schemas / EntityKind 统一映射，彻底解耦反向依赖)
│   ├── career/           # 2. Career Domain (纯求职业务领域)
│   │   ├── index.ts      # [P1] 纯求职业务实体模型 (Profile, Job, Opportunity, Preparation, Artifact, Application, Offer)
│   │   ├── materials.ts  # [P3] 简历/求职信针对性定制材料版本模型、差异对比与批处理契约
│   │   └── sources.ts    # [P6] 外部招聘渠道（Greenhouse）链接验证与文本抓取协议
│   ├── agent/            # 3. Agent System (智能体运行时与工具协议)
│   │   ├── index.ts      # [P1] Agent 运行态实体 (Session, Task, Run, Checkpoint, Usage)
│   │   ├── tools.ts      # [P4] 暴露给大模型的 Function Call 工具参数 Schema (toolSpecs)
│   │   ├── context.ts    # [P1] 上下文装配引擎契约 (contextInputSchema, contextOutputSchema, buildContext 签名)
│   │   └── runtime.ts    # [P1] 运行时执行中枢契约 (claim/run/resume 契约与 RuntimeStorePort/ModelPort 抽象接口)
│   ├── automation/       # 4. Automation & Interaction (网页自动化与人机协同)
│   │   ├── form.ts       # [P2] 自动化表单快照、预检 (Revalidation) 与回读核验 (Verification) 协议
│   │   └── interaction.ts# [P5] 人机协同决策卡片、人工接管与审批意图定义
│   ├── system/           # 5. System & Transport (系统服务、持久化消息与网络传输)
│   │   ├── messages.ts   # [P1] 业务持久化消息 DTO (Message: 用于会话记录与界面展示，由服务与仓储管理)
│   │   ├── events.ts     # [P7] 系统通知规则、触发器与领域事件流定义
│   │   └── api.ts        # [P7] HTTP 路由请求/响应结构体与激活状态映射
│   ├── domain.ts         # 向后兼容转发出口 (统一 re-export career + agent + registry)
│   └── index.ts          # 统一 Barrel Export 入口
└── test/                 # 契约严格性与 Schema 边界校验测试
```

---

### 2.1 上下文装配契约规范 (`src/agent/context.ts`)

为保证 Agent 模块对外装配大模型上下文的确定性，定义如下输入输出数据结构与对外函数类型契约：

```typescript
// 1. 装配引擎入参契约
export const contextInputSchema = z.object({
  task: taskSchema,
  profile: profileSchema,
  evidences: z.array(evidenceSchema),
  messages: z.array(messageSchema),
  session: sessionSchema,
});
export type ContextInput = z.infer<typeof contextInputSchema>;

// 2. 装配引擎出参契约
export const contextOutputSchema = z.object({
  context: z.string(),                  // 组装生成的大模型上下文提示词文本
  profileVersion: z.number().int().positive(), // 当前生效的求职画像实体版本号
});
export type ContextOutput = z.infer<typeof contextOutputSchema>;

// 3. 对外标准函数签名契约 (严守零别名：函数必须唯一名 buildContext，禁止出现 ContextBuilder 等别名)
export type buildContext = (input: ContextInput) => ContextOutput;
```

### 2.2 运行时执行中枢契约规范 (`src/agent/runtime.ts`)

为保证 Agent 运行时引擎的确定性、零别名与纯抽象依赖隔离，定义如下数据结构与外部依赖接口：

```typescript
// 1. 核心外部接口输入/输出契约
export const claimInputSchema = z.object({ taskId: id });
export const claimOutputSchema = z.object({ task: taskSchema, run: runSchema });

export const runInputSchema = z.object({ runId: id });
export const runOutputSchema = z.object({
  status: z.enum(['RUNNING', 'WAITING_INPUT', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'INTERRUPTED']),
  run: runSchema,
  checkpoint: checkpointSchema.optional(),
});

export const resumeInputSchema = z.object({ taskId: id });
export const resumeOutputSchema = z.object({ task: taskSchema, run: runSchema });

// 2. 外部依赖抽象接口契约 (Ports)
export interface RuntimeStorePort {
  claimTask(taskId: string, leaseDurationMs: number): Promise<{ task: Task; run: Run }>;
  saveCheckpoint(checkpoint: Checkpoint): Promise<void>;
  getLatestCheckpoint(taskId: string): Promise<Checkpoint | undefined>;
  commitTask(taskId: string, runId: string, status: Task['status']): Promise<void>;
}

// 3. 对外标准异步函数签名契约 (严守零别名：claim, run, resume)
export type claim = (taskId: string) => Promise<ClaimOutput>;
export type run = (runId: string) => Promise<RunOutput>;
export type resume = (taskId: string) => Promise<ResumeOutput>;
```

---

## 3. 设计规范与质量约束

1. **零嵌套导出**：外部模块统一通过 `import { ... } from '@paochi/contracts'` 引入，禁止跨模块深层相对路径引用。
2. **严格参数校验**：
   * 所有文本字段必须做 `.trim()`，并显式指定 `.min()` 与 `.max()` 长度限制。
   * 外部 URL 必须使用 `applicationUrlSchema` 强制校验 HTTPS，严禁携带密码凭据。
3. **版本与幂等约定**：
   * 所有 Command 命令必须包含 `operationId: id`，更新命令必须包含 `expectedVersion: number`。
