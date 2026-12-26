<div align="center">

<img src="docs/assets/icon.png" width="92" height="92" alt="泡池" />

<h1>泡池，你的个人求职助理</h1>

<p>
  <strong>本地优先的个人求职智能体桌面工作台，支持 7×24 自动搜岗、AI 深度匹配与面试真题整理。</strong>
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
</p>

<p>
  <a href="#快速上手">快速上手</a> &nbsp;·&nbsp;
  <a href="#核心能力">核心能力</a> &nbsp;·&nbsp;
  <a href="#界面操作">界面操作</a> &nbsp;·&nbsp;
  <a href="docs/DEVELOPMENT.md">源码开发</a>
</p>

<br />

<img src="docs/assets/preview.png" width="96%" alt="泡池工作台主界面" />

</div>

---

## 快速上手

> 下载 Windows x64 安装包 `Paochi-Setup-1.0.0.exe`，无需配置 Node.js 或使用命令行。

<table>
  <tr>
    <td width="33.3%" valign="top">
      <img src="docs/assets/icon-step1.svg" width="28" height="28" alt="01" /><br /><br />
      <strong>下载安装</strong><br />
      前往 <a href="https://github.com/niuerben/paochi/releases/latest">最新版本</a> 下载安装包，双击运行并按提示启动泡池。
    </td>
    <td width="33.3%" valign="top">
      <img src="docs/assets/icon-step2.svg" width="28" height="28" alt="02" /><br /><br />
      <strong>界面配置</strong><br />
      打开 <code>设置</code>，配置 AI 模型，填写个人简历和求职偏好。
    </td>
    <td width="33.3%" valign="top">
      <img src="docs/assets/icon-step3.svg" width="28" height="28" alt="03" /><br /><br />
      <strong>搜岗与备考</strong><br />
      开启 <code>自动巡航</code> 获取推荐。选中目标岗位后，进入 <code>面经</code>，点击 <code>查看面经</code>。
    </td>
  </tr>
</table>

<details>
<summary>查看首次界面配置详细项</summary>

1. **AI 配置**：填写模型名称（如 `gpt-4o-mini`）、API Base URL 与 API Key，点击 `保存模型配置` 即刻生效。
2. **记忆档案**：维护求职偏好（`Preference`）与个人简历（`Resume`），点击 `同步记忆档案` 持久化入库，供智能体对话与推荐消费。

</details>

---

## 核心能力

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>🔎 7×24 自动巡航</strong><br />
      应用运行且巡航开启时，后台按求职偏好持续搜索岗位，筛选并推荐匹配的机会。
    </td>
    <td width="50%" valign="top">
      <strong>🎯 AI 深度匹配</strong><br />
      结合个人简历和岗位要求，分析匹配度、优势与能力缺口。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>💬 单话题对话舱</strong><br />
      将岗位卡片拖入对话，围绕目标岗位追问任职要求、对比不同机会。
    </td>
    <td width="50%" valign="top">
      <strong>📝 面试真题整理</strong><br />
      按公司和岗位检索公开面经，提取面试题，按轮次和考点分类，保留原帖来源。
    </td>
  </tr>
</table>

> **数据与隐私**：简历、求职偏好和历史记录默认保存在本地 SQLite。使用外部模型时，相关上下文会发送至你配置的模型服务。

---

## 界面操作

| 模块 | 快捷交互 |
| :--- | :--- |
| **选岗** | 在 `岗位库` 中选择岗位，查看岗位要求和匹配分析。 |
| **巡航** | 用 `自动巡航` 开启或暂停搜岗，点击 `巡航中` 查看后台任务。 |
| **面试真题整理** | 打开岗位详情 → `面经` → `查看面经`。有匹配的公开面经时，可按轮次查看题目和高频考点。 |
| **对话** | 将岗位卡片拖入底部对话舱，或输入问题后按回车发送。 |

---

## 源码开发

需要本地源码启动、三终端分日志调试、配置 `.env` 或自行打包桌面端，请查看：

- [开发指南](docs/DEVELOPMENT.md)（环境要求、启动命令、环境变量与打包方式）
- [总技术规范](docs/spec.md) · [页面规范](docs/spec_web.md) · [智能体规范](docs/spec_agent.md) · [记忆规范](docs/spec_memory.md)
