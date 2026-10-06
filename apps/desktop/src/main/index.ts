import {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  shell,
  Notification,
  Tray,
  Menu,
  nativeImage,
  utilityProcess,
  type UtilityProcess,
} from 'electron';
import { join, resolve } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { z } from 'zod';
let window: BrowserWindow | undefined;
let child: UtilityProcess | undefined;
let tray: Tray | undefined;
let quitting = false;
const port = Number(process.env.PORT ?? 4317);
if (process.platform === 'win32') app.setAppUserModelId('local.paochi.agent');
const url = `http://127.0.0.1:${port}`;
async function ready() {
  for (let n = 0; n < 100; n++) {
    try {
      const r = await fetch(`${url}/api/v1/system/health`);
      if (r.ok && (await r.json()).data.processId === child?.pid) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('个人实例启动超时');
}
async function start() {
  const root = app.isPackaged ? join(app.getAppPath(), 'dist') : resolve('dist');
  const data = process.env.DATA_DIR ?? join(app.getPath('userData'), 'data');
  child = utilityProcess.fork(join(root, 'server.cjs'), [], {
    env: {
      ...process.env,
      DATA_DIR: data,
      HOST: process.env.HOST ?? '127.0.0.1',
      PORT: String(port),
      PAOCHI_WEB_ROOT: join(root, 'web'),
    },
    stdio: 'pipe',
    serviceName: 'Paochi Personal Agent',
  });
  child.on('exit', (code) => {
    if (!quitting && code !== 0)
      void dialog.showMessageBox({
        type: 'error',
        message: '个人实例已停止',
        detail: '请检查运行配置和数据目录。',
      });
  });
  await ready();
  window = new BrowserWindow({
    width: 1240,
    height: 860,
    minWidth: 760,
    minHeight: 600,
    title: '泡池 · 求职个人 Agent',
    backgroundColor: '#f8f9f5',
    show: false,
    webPreferences: {
      preload: join(root, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window.once('ready-to-show', () => window?.show());
  window.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      window?.hide();
    }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (e, target) => {
    if (new URL(target).origin !== url) e.preventDefault();
  });
  await window.loadURL(url);
  const image = nativeImage
    .createFromDataURL(
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    )
    .resize({ width: 16, height: 16 });
  tray = new Tray(image);
  tray.setToolTip('泡池求职 Agent');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '打开工作区', click: () => window?.show() },
      { label: '退出', click: () => app.quit() },
    ]),
  );
  tray.on('double-click', () => window?.show());
}
function authorized(event: Electron.IpcMainInvokeEvent) {
  if (!window || event.sender !== window.webContents || event.senderFrame?.url !== `${url}/`)
    throw new Error('窗口来源不匹配');
}
ipcMain.handle('paochi:save', async (event, text: unknown, name: unknown) => {
  authorized(event);
  const content = z.string().max(100000).parse(text),
    filename = z.string().max(100).parse(name);
  const result = await dialog.showSaveDialog(window!, {
    defaultPath: filename.replace(/[\\/]/g, '_'),
    filters: [{ name: '文本材料', extensions: ['txt', 'md'] }],
  });
  if (result.canceled || !result.filePath) return null;
  await writeFile(result.filePath, content, 'utf8');
  return result.filePath;
});
ipcMain.handle('paochi:select', async (event) => {
  authorized(event);
  const result = await dialog.showOpenDialog(window!, {
    properties: ['openFile'],
    filters: [{ name: '文本资料', extensions: ['txt', 'md'] }],
  });
  if (result.canceled) return null;
  const path = result.filePaths[0]!;
  const content = await readFile(path);
  if (content.length > 100000) throw new Error('文本文件超过 100 KB');
  return { name: path.split(/[\\/]/).pop()!, text: content.toString('utf8') };
});
ipcMain.handle('paochi:open', async (event, target: unknown) => {
  authorized(event);
  const parsed = new URL(z.string().url().parse(target));
  if (parsed.protocol !== 'https:') throw new Error('申请链接需要 HTTPS');
  await shell.openExternal(parsed.href);
});
ipcMain.handle(
  'paochi:notify',
  async (event, title: unknown, body: unknown, subjectId: unknown) => {
    authorized(event);
    if (!Notification.isSupported()) return false;
    const n = new Notification({
      title: z.string().max(100).parse(title),
      body: z.string().max(400).parse(body),
    });
    n.on('click', () => {
      window?.show();
      window?.webContents.send('paochi:notification-click', z.string().parse(subjectId));
    });
    n.show();
    return true;
  },
);
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => window?.show());
  app
    .whenReady()
    .then(start)
    .catch((e) => {
      void dialog.showErrorBox('泡池启动失败', String(e));
      app.quit();
    });
}
app.on('before-quit', () => {
  quitting = true;
  child?.kill();
  tray?.destroy();
});
