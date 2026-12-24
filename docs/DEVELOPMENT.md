# 开发指南

本文档面向本地源码运行、调试、测试及桌面端打包的开发者。普通用户请直接前往 [Releases](https://github.com/niuerben/paochi/releases/latest) 下载安装包。

## 环境要求

- Node.js `>= 24.12.0`
- pnpm `8.15.9`

## 本地启动

```bash
# 安装依赖
pnpm install

# 一键启动前端、API 和两个 Agent 进程
pnpm dev
```

默认打开 [前端工作台](http://localhost:5173)，API 使用 `3210` 端口。两个 Agent 的终端输出分别带有 `[main]` 和 `[background]` 标记。

### 三终端启动

想分开查看日志时，先用 `Ctrl+C` 停止一键启动的服务。在项目根目录打开三个终端，**每个终端只运行对应的一行**。

```bash
pnpm dev:api
pnpm dev:main
pnpm dev:background
```

| 终端 | 命令 | 查看内容 |
| :--- | :--- | :--- |
| 1 | `pnpm dev:api` | Web 前端、API、登录鉴权、普通业务请求与 Agent 连接状态 |
| 2 | `pnpm dev:main` | MainAgent 对话推理、简历分析与对比 |
| 3 | `pnpm dev:background` | SearchAgent 搜索、RecommendAgent 推荐与自动巡航 |

三个终端可以任意顺序启动，需使用同一份 `.env` 和同一个 `PAOCHI_DB_PATH`。Agent 会等待 API，显示「API 已连接」后即可处理请求。

单独重启某个 Agent 时，在对应终端按 `Ctrl+C`，再执行原命令。重启期间该进程的请求会返回 `503`，登录和其他进程仍可用。API 重启后，两个 Agent 会自动重连。要停止全部服务，在三个终端分别按 `Ctrl+C`。

## 常用命令

```bash
# 仅启动前端预览
pnpm --filter @paochi/web dev

# 类型检查、测试、构建全量校验
pnpm check

# 运行单元测试与前端构建
pnpm test
pnpm --filter @paochi/web build

# 启动桌面端调试
pnpm desktop

# 打包 Windows 便携安装包（输出至 release/）
pnpm package:win
```

## 环境变量

根目录 `.env` 支持以下实际生效的配置项：

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `PAOCHI_PORT` | `3210` | 本地 HTTP 服务端口 |
| `PAOCHI_DB_PATH` | `data/app.sqlite` | SQLite 持久化文件路径 |
| `MODEL_BASE_URL` | — | 后台调度大模型 API 基址 |
| `MODEL_NAME` | — | 后台调度大模型名称 |
| `MODEL_API_KEY` | — | 后台调度大模型密钥 |
| `SEARCH_ENGINE` | `serper` | 网页搜索引擎（`serper` \| `deepseek`） |
| `SEARCH_API_KEY` | — | 网页搜索引擎 API 密钥 |

## 技术规范

- [总技术规范](spec.md)
- [页面规范](spec_web.md)
- [智能体规范](spec_agent.md)
- [记忆规范](spec_memory.md)
