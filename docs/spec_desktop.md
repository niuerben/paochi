# 模块规范：desktop 桌面宿主应用 (spec_desktop.md)

## 1. 模块定位与职责
* **物理位置**：`apps/desktop/`
* **定位**：基于 Electron 的跨平台本地宿主环境。
* **核心职责**：
  * 管理后端 Server 子进程生命周期（启动、崩溃拉起、随桌面应用安全退出）。
  * 提供系统原生级能力：托盘常驻后台、系统级通知推送、安全文件另存。
  * 提供隔离的 Preload 安全能力，杜绝前端页面直接获取 Node.js 原生权限。

---

## 2. 内部结构与职责

```text
apps/desktop/
├── src/
│   ├── main/             # Electron 主进程：窗口管理、Server 子进程守护、托盘菜单、Native 通知
│   └── preload/          # 受限 IPC 暴露：选择文本、安全保存文件、调用默认浏览器打开 HTTPS 链接
└── test/                 # 桌面主进程启动、IPC 消息契约与子进程生命周期单测
```

---

## 3. 安全与架构规范

1. **安全沙箱 (Context Isolation)**：
   * 必须启用 `contextIsolation: true` 与 `nodeIntegration: false`。
   * 仅通过 `contextBridge.exposeInMainWorld` 暴露 4 个必需的受限能力（选择文本、另存文件、打开安全 HTTPS 网页、发送系统通知）。
2. **进程保活与优雅退出**：
   * 主窗口关闭时默认最小化到系统托盘，后台持续运行求职调度；用户显式选择“退出”时，先向 Server 子进程发送 `SIGTERM` 并在 5 秒后安全关闭。
