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

# 一键启动服务端 (3210) 与前端 (5173)
pnpm dev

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
