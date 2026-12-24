<div align="center">

<img src="docs/assets/icon.png" width="92" height="92" alt="泡池求职 Agent" />

<h1>泡池求职 Agent</h1>

<p>
  <strong>7×24 自动搜岗、AI 深度匹配、一键批量直投的本地求职智能体工作台</strong>
</p>

<p>
  <a href="https://github.com/niuerben/paochi/releases/latest">
    <img src="https://img.shields.io/badge/下载_Windows_安装包-v1.0.0-2563EB?style=for-the-badge&logo=windows&logoColor=white" alt="下载 Windows 安装包" />
  </a>
</p>

<p>
  <a href="https://github.com/niuerben/paochi/releases/latest">
    <img src="https://img.shields.io/github/v/release/niuerben/paochi?style=flat-square&label=Release&color=0F172A" alt="最新版本" />
  </a>
  <img src="https://img.shields.io/badge/平台-Windows_x64-0F172A?style=flat-square" alt="支持平台" />
  <img src="https://img.shields.io/badge/存储-本地_SQLite-0F172A?style=flat-square" alt="本地优先" />
  <img src="https://img.shields.io/badge/形态-便携版免安装-0F172A?style=flat-square" alt="便携版" />
</p>

<p>
  <a href="#快速上手">快速上手</a> &nbsp;·&nbsp;
  <a href="#核心能力">核心能力</a> &nbsp;·&nbsp;
  <a href="#界面操作">界面操作</a> &nbsp;·&nbsp;
  <a href="docs/DEVELOPMENT.md">源码开发</a>
</p>

<br />

<img src="docs/assets/preview.png" width="96%" alt="泡池求职 Agent 工作台主界面" />

</div>

---

## 快速上手

> 无需配置 Node.js 或命令行，下载 `Paochi-Setup-1.0.0.exe` 双击即可运行。

<table>
  <tr>
    <td width="33.3%" valign="top">
      <img src="docs/assets/icon-step1.svg" width="28" height="28" alt="01" /><br /><br />
      <strong>下载运行</strong><br />
      前往 <a href="https://github.com/niuerben/paochi/releases/latest">Releases 最新版本</a> 下载 <code>Paochi-Setup-1.0.0.exe</code>，双击直接启动桌面端。
    </td>
    <td width="33.3%" valign="top">
      <img src="docs/assets/icon-step2.svg" width="28" height="28" alt="02" /><br /><br />
      <strong>界面配置</strong><br />
      点击顶栏 <code>设置</code>，填入 AI 模型密钥、维护个人简历与求职偏好，并确认投递规则。
    </td>
    <td width="33.3%" valign="top">
      <img src="docs/assets/icon-step3.svg" width="28" height="28" alt="03" /><br /><br />
      <strong>开启巡航</strong><br />
      打开顶栏 <code>自动巡航</code>，后台智能体 24 小时持续搜岗推荐，随时进入对话分析或批量直投。
    </td>
  </tr>
</table>

<details>
<summary>查看首次界面配置详细项</summary>

1. **AI 配置**：填写模型名称（如 `gpt-4o-mini`）、API Base URL 与 API Key，点击 `保存模型配置` 即刻生效。
2. **记忆档案**：维护求职偏好（`Preference`）与个人简历（`Resume`），点击 `同步记忆档案` 持久化入库，供智能体对话与推荐消费。
3. **投递规则**：设置默认简历、批量发送间隔及直投确认开关。

</details>

---

## 核心能力

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/assets/icon-cruise.svg" width="36" height="36" alt="7×24 自动巡航" /><br /><br />
      <strong>7×24 自动巡航</strong><br />
      SearchAgent 与 RecommendAgent 后台持续值班，按你的求职偏好自动搜集、打分并筛选高匹配岗位。
    </td>
    <td width="50%" valign="top">
      <img src="docs/assets/icon-chat.svg" width="36" height="36" alt="单话题对话舱" /><br /><br />
      <strong>单话题对话舱</strong><br />
      MainAgent 结合个人简历与偏好进行岗位对比、匹配度剖析与深度答疑，支持拖入卡片直接讨论。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/assets/icon-basket.svg" width="36" height="36" alt="投递篮批处理" /><br /><br />
      <strong>投递篮批处理</strong><br />
      勾选或拖拽岗位卡片进入顶栏投递篮，底部浮现操作坞，一键完成批量直投、Agent 初筛或归档。
    </td>
    <td width="50%" valign="top">
      <img src="docs/assets/icon-privacy.svg" width="36" height="36" alt="本地优先隐私" /><br /><br />
      <strong>本地优先隐私</strong><br />
      简历、记忆档案与投递记录全部持久化在本地 SQLite，直连自有大模型 Key，数据不出本机。
    </td>
  </tr>
</table>

---

## 界面操作

| 模块 | 快捷交互 |
| :--- | :--- |
| **选岗** | 顶栏切换 `精选直投` / `岗位库`；左栏支持 `Shift` 连选、`Cmd/Ctrl + A` 全选及分割线耳片折叠。 |
| **巡航** | 顶栏 `巡航中` 查看 24h 值班密度与后台任务，`自动巡航` 一键控制后台能力开关。 |
| **批处理** | 勾选或拖拽卡片至顶栏 `投递篮`，底部浮现操作坞（`批量直投`、`Agent 初筛`、`不感兴趣`、`归档`）。 |
| **对话** | 中栏底部输入回车或拖入卡片展开单话题对话舱，支持上下拉伸、拉顶阅读、历史轮次折叠及锚点跳转。 |

---

## 源码开发

需要本地源码启动、三终端分日志调试、配置 `.env` 或自行打包桌面端，请查看：

- [开发指南](docs/DEVELOPMENT.md)（环境要求、启动命令、环境变量与打包方式）
- [总技术规范](docs/spec.md) · [页面规范](docs/spec_web.md) · [智能体规范](docs/spec_agent.md) · [记忆规范](docs/spec_memory.md)
