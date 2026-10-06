import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

if (existsSync('.env')) loadEnvFile('.env');
const require = createRequire(import.meta.url);
const port = Number(process.env.PORT ?? 4317);
const host = process.env.HOST ?? '127.0.0.1';
const backendHost =
  host === '0.0.0.0'
    ? '127.0.0.1'
    : host === '::'
      ? '[::1]'
      : host.includes(':')
        ? `[${host}]`
        : host;
const backend = `http://${backendHost}:${port}`;
const children = [];
let stopping = false;

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) {
    if (!child.pid || child.exitCode !== null) continue;
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } else child.kill('SIGTERM');
  }
}
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());

function available(port, host) {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', (error) => {
      if (error.code === 'EADDRINUSE') resolve(false);
      else reject(error);
    });
    probe.listen(port, host, () => probe.close(() => resolve(true)));
  });
}
function launch(args, env) {
  const child = spawn(process.execPath, args, { env, stdio: 'inherit', windowsHide: true });
  children.push(child);
  child.once('error', (error) => {
    console.error('开发进程启动失败：', error.message);
    stop(1);
  });
  child.once('exit', (code) => {
    if (!stopping) stop(code || 1);
  });
  return child;
}

try {
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('PORT 必须是 1–65535 的整数');
  if (!(await available(port, host)))
    throw new Error(`后端端口 ${port} 已被占用，请结束占用服务或在 .env 中设置 PORT`);
  let webPort = 5173;
  while (!(await available(webPort, '127.0.0.1'))) {
    if (++webPort > 5273) throw new Error('没有可用的开发前端端口');
  }
  const origins = new Set(
    (process.env.ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean),
  );
  origins.add(`http://127.0.0.1:${webPort}`);
  origins.add(`http://localhost:${webPort}`);
  origins.add(backend);
  const env = {
    ...process.env,
    ALLOWED_ORIGINS: [...origins].join(','),
    PAOCHI_DEV_WEB_PORT: String(webPort),
  };
  console.log(`正在启动本机后端 ${backend} …`);
  launch(['--import', 'tsx', '--watch', '--watch-preserve-output', 'scripts/dev-server.ts'], env);
  let ready = false;
  const deadline = Date.now() + 20000;
  while (!stopping && Date.now() < deadline) {
    try {
      const response = await fetch(`${backend}/api/v1/system/health`, {
        signal: AbortSignal.timeout(1000),
      });
      if (response.ok && (await response.json()).data?.ready === true) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!stopping && !ready) throw new Error('后端未能在 20 秒内启动，请查看上方后端错误');
  if (!stopping) {
    console.log(`本机后端已就绪。电脑打开 http://127.0.0.1:${webPort}`);
    launch(
      [
        join(dirname(require.resolve('vite/package.json')), 'bin/vite.js'),
        '--config',
        'apps/web/vite.config.ts',
      ],
      env,
    );
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  stop(1);
}
