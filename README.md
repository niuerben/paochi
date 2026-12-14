# 泡池求职 Agent

基于 React 19 + Vite + Hono + SQLite 构建的个人求职智能体工作台。

---

## 环境要求

- Node.js `>= 24.12.0`
- pnpm `8.15.9`

---

## 启动方式

```bash
# 安装依赖
pnpm install

# 一键启动前端、API 和两个 Agent 进程
pnpm dev
```

默认打开 [前端工作台](http://localhost:5173)，API 使用 `3210` 端口。两个 Agent 的终端输出分别带有 `[main]` 和 `[background]` 标记。

### 分三个终端启动

想分开看日志时，先用 `Ctrl+C` 停止一键启动的服务。在项目根目录打开三个终端，**每个终端只运行对应的一行**。

```bash
pnpm dev:api
pnpm dev:main
pnpm dev:background
```

| 终端 | 命令 | 查看内容 |
| --- | --- | --- |
| 1 | `pnpm dev:api` | Web 前端、API、登录鉴权、普通业务请求和 Agent 连接状态 |
| 2 | `pnpm dev:main` | MainAgent 对话推理、简历分析和对比 |
| 3 | `pnpm dev:background` | SearchAgent 搜索、RecommendAgent 推荐和自动巡航 |

三个终端可以任意顺序启动，需使用同一份 `.env` 和同一个 `PAOCHI_DB_PATH`。Agent 会等待 API，显示「API 已连接」后即可处理请求。

单独重启某个 Agent 时，在对应终端按 `Ctrl+C`，再执行原命令。重启期间该进程的请求会返回 `503`，登录和其他进程仍可用。API 重启后，两个 Agent 会自动重连。要停止全部服务，在三个终端分别按 `Ctrl+C`。

### 其他命令

```bash
# 仅启动前端预览
pnpm --filter @paochi/web dev

# 运行测试与构建
pnpm test
pnpm --filter @paochi/web build
```

---

## 配置说明

### 环境变量

根目录 `.env` 支持以下实际生效的配置项：

| 变量名             | 默认值              | 说明                     |
| :----------------- | :------------------ | :----------------------- |
| `PAOCHI_PORT`    | `3210`            | 本地 HTTP 服务端口       |
| `PAOCHI_DB_PATH` | `data/app.sqlite` | SQLite 持久化文件路径    |
| `MODEL_BASE_URL` | —                  | 后台调度大模型 API 基址  |
| `MODEL_NAME`     | —                  | 后台调度大模型名称       |
| `MODEL_API_KEY`  | —                  | 后台调度大模型密钥       |
| `SEARCH_ENGINE`  | `serper`           | 网页搜索引擎（`serper` \| `deepseek`） |
| `SEARCH_API_KEY` | —                  | 网页搜索引擎 API 密钥    |

### 界面配置

启动后点击顶栏 `设置` 完成初始化：

1. **AI 配置**：填写模型名称（如 `gpt-4o-mini`）、API Base URL 与 API Key，点击 `保存模型配置` 即刻生效。
2. **记忆档案**：维护求职偏好（`Preference`）与个人简历（`Resume`），点击 `同步记忆档案` 持久化入库，供智能体对话与推荐消费。
3. **投递规则**：设置默认简历、批量发送间隔及直投确认开关。

---

## 界面操作

- **选岗**：顶栏切换 `精选直投` / `岗位库`；左栏支持 `Shift` 连选、`Cmd/Ctrl + A` 全选及分割线耳片折叠。
- **巡航**：顶栏 `巡航中` 查看 24h 值班密度与后台任务，`自动巡航` 控制后台能力开关。
- **批处理**：勾选或拖拽卡片至顶栏 `投递篮`，底部浮现操作坞（`批量直投`、`Agent 初筛`、`不感兴趣`、`归档`）。
- **对话**：中栏底部输入回车或拖入卡片展开单话题对话舱，支持上下拉伸、拉顶阅读、历史轮次折叠及锚点跳转。

---

## 相关文档

- [总技术规范](docs/spec.md)
- [页面规范](docs/spec_web.md)
- [智能体规范](docs/spec_agent.md)
- [记忆规范](docs/spec_memory.md)
