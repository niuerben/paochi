# 泡池 求职个人 Agent

个人独立部署的求职工作区。一个窗口展示当前事项与决策选项，文字用于补充和深入讨论。

两条工作流：`scan-opportunities` 发现和判断机会；`prepare-and-apply` 准备材料、记录申请、跟进正式 Offer。

## 开始使用

在项目目录中操作，需要 Node.js 24.12+ 和 pnpm 8.15.9。首次运行先安装依赖并创建配置文件：

```powershell
pnpm install --frozen-lockfile
Copy-Item .env.example .env
```

然后选择一种启动方式。

### 浏览器使用

```powershell
pnpm build
pnpm start
```

服务启动后，打开 `http://127.0.0.1:4317`。使用期间保持终端运行。

### Windows 桌面使用

```powershell
pnpm build
pnpm desktop
```

这会启动服务并打开桌面窗口。关闭窗口后保留托盘，选择退出结束服务。数据保存在应用用户目录的 `data/`。

### 开发调试

```powershell
pnpm dev
```

这会先启动本机后端，再启动开发前端。电脑打开终端显示的地址，页面自动连接本机并进入工作区。前端默认端口为 `5173`，被占用时自动选择空闲端口。

开发启动会自动配置本次前端地址，并按 `.env` 中的 `HOST`、`PORT` 连接后端。

## 配置模型并开始求职

打开“设置与连接”，填写 API Key、模型名称和服务地址。模型服务需支持 OpenAI-compatible Chat Completions 流式工具调用。

1. 添加职业资料，检查 Agent 提出的画像修改并确认。
2. 导入真实 JD，或检查已配置的公开来源。
3. 选择准备投递，检查草稿和缺失项。
4. 确认材料，保存文本并打开申请页面。
5. 在原站提交后记录已投，继续记录笔试、面试和录用。
6. 正式 Offer 的喜欢程度和接受／拒绝决定分别记录。

## 手机与局域网访问

手机访问电脑上运行的同一套服务，电脑需要保持开机并与手机连接同一局域网。

1. 在电脑的 `.env` 中设置 `HOST=0.0.0.0`。
2. 在 `ALLOWED_ORIGINS` 中加入电脑的局域网访问地址，例如 `http://192.168.1.20:4317`。
3. 在电脑运行 `pnpm build`、`pnpm start`。
4. 手机浏览器打开该局域网地址。
5. 在电脑的“设置与连接”中生成配对码，在手机输入配对码。

## 制作 Windows 安装包

```powershell
pnpm package:win
```

命令会完成构建并生成安装包，文件位于 `release/`。安装后的桌面应用自带运行时，无需另外安装 Node.js。

## 来源

默认接入 Anthropic 的公开 Greenhouse board，可在 `.env` 中修改 `SOURCE_BOARD` 切换公司。每 2 小时检查一次，每次最多采样 30 个岗位，优先工程、研究和实习岗位。

```powershell
pnpm exec tsx scripts/verify-source.ts
```

采样结果保存在 `tests/fixtures/real-jobs.json`。也可以在窗口中手动导入 JD。

## 验证

```powershell
pnpm check
node scripts/dev-smoke.mjs
pnpm exec tsx scripts/desktop-smoke.ts
```

`pnpm check` 执行类型检查、测试和构建。开发测试检查电脑自动连接、端口选择、连接失败和重试。桌面测试检查画像、机会、材料、已投和 Offer 的完整操作流程。

## 备份与恢复

设置中可创建备份，运行中的服务也每 24 小时生成一致性备份。恢复到新的空目录：

```powershell
pnpm exec tsx scripts/restore.ts "备份路径.sqlite" "新的数据目录"
$env:DATA_DIR = "新的数据目录"
pnpm start
```

模型连接配置保存在数据目录的 `model.json` 中，需要单独保存。也可以通过 `.env` 中的 `MODEL_API_KEY`、`MODEL_NAME`、`MODEL_BASE_URL` 配置；环境变量优先于窗口中保存的配置。

## 文档

- [项目计划](求职个人Agent项目计划_v1.0.md)
- [架构与依赖](docs/architecture.md)
- [Agent 运行时](docs/agent-runtime.md)
- [接口契约](docs/contracts.md)
- [验收与实际验证范围](docs/acceptance.md)
