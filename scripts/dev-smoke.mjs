import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';

const probe = createServer();
await new Promise((done) => probe.listen(0, '127.0.0.1', done));
const port = probe.address().port;
await new Promise((done) => probe.close(done));
const blocker = createServer();
await new Promise((done, reject) => {
  blocker.once('error', (error) => (error.code === 'EADDRINUSE' ? done() : reject(error)));
  blocker.listen(5173, '127.0.0.1', done);
});
const data = await mkdtemp(join(tmpdir(), 'paochi-dev-smoke-'));
const child = spawn(process.execPath, ['scripts/dev.mjs'], {
  env: {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    DATA_DIR: data,
    SOURCE_ENABLED: '0',
    PAOCHI_SERVER_IMPORT: '1',
    ALLOWED_ORIGINS: 'http://127.0.0.1:5173',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
});
let output = '';
child.stdout.on('data', (chunk) => {
  output += chunk;
});
child.stderr.on('data', (chunk) => {
  output += chunk;
});
let browser;
try {
  const deadline = Date.now() + 30000;
  let base;
  while (Date.now() < deadline) {
    base = output.match(/电脑打开 (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
    if (base) {
      try {
        if ((await fetch(base)).ok) break;
      } catch {}
    }
    if (child.exitCode !== null) throw new Error(output);
    await new Promise((done) => setTimeout(done, 200));
  }
  assert.ok(base, output);
  assert.notEqual(new URL(base).port, '5173', 'occupied frontend port must be skipped');
  const health = await fetch(`${base}/api/v1/system/health`);
  assert.equal((await health.json()).data.ready, true, 'proxy must use configured backend port');
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(base);
  await expect(page.locator('.app-shell')).toBeVisible();
  await expect(page.locator('.connect-page')).toHaveCount(0);
  assert.equal(errors.length, 0, errors.join('\n'));
  const bootstrap = await page.request.post(`${base}/api/v1/devices/bootstrap`, {
    headers: { Origin: base },
    data: { kind: 'WEB' },
  });
  assert.equal(bootstrap.status(), 200, 'selected frontend origin must be accepted');
  await mkdir('data', { recursive: true });
  await page.screenshot({ path: 'data/dev-connected.png', fullPage: true });
  console.log(
    'PASS: inherited import-only flag, occupied frontend port, custom backend port, desktop auto-connect',
  );

  const failedContext = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const failedPage = await failedContext.newPage();
  await failedPage.route('**/api/v1/devices/bootstrap', (route) =>
    route.fulfill({
      status: 502,
      contentType: 'text/plain',
      body: 'Bad Gateway',
    }),
  );
  await failedPage.goto(base);
  await expect(failedPage.getByRole('heading', { name: '本机服务连接失败' })).toBeVisible();
  await expect(failedPage.getByRole('alert')).toContainText('HTTP 502');
  await expect(failedPage.getByText('配对码', { exact: true })).toHaveCount(0);
  await failedPage.screenshot({ path: 'data/dev-connection-failed.png', fullPage: true });
  await failedPage.getByRole('button', { name: '连接其他电脑' }).click();
  await expect(failedPage.getByText('配对码', { exact: true })).toBeVisible();
  await failedPage.getByRole('button', { name: '返回本机连接' }).click();
  await expect(failedPage.getByRole('button', { name: '重试连接', exact: true })).toBeEnabled();
  await failedPage.unroute('**/api/v1/devices/bootstrap');
  await failedPage.getByRole('button', { name: '重试连接', exact: true }).click();
  await expect(failedPage.locator('.app-shell')).toBeVisible();
  console.log('PASS: desktop failure explanation, explicit remote pairing, retry recovery');

  const remoteContext = await browser.newContext();
  const remotePage = await remoteContext.newPage();
  await remotePage.route('**/api/v1/devices/bootstrap', (route) =>
    route.fulfill({
      status: 403,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: false,
        error: { code: 'LOCAL_ONLY', message: '请先在本机生成配对码' },
      }),
    }),
  );
  await remotePage.goto(base);
  await expect(remotePage.getByText('配对码', { exact: true })).toBeVisible();
  console.log('PASS: remote-only response retains pairing entry');
  const occupied = spawn(process.execPath, ['scripts/dev.mjs'], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let occupiedOutput = '';
  occupied.stdout.on('data', (chunk) => {
    occupiedOutput += chunk;
  });
  occupied.stderr.on('data', (chunk) => {
    occupiedOutput += chunk;
  });
  const exitCode = await new Promise((done) => occupied.once('exit', done));
  assert.equal(exitCode, 1);
  assert.match(occupiedOutput, /后端端口 .* 已被占用/);
  console.log('PASS: occupied backend exits with an actionable error');
  console.log(
    `Screenshots: ${resolve('data/dev-connected.png')} and ${resolve('data/dev-connection-failed.png')}`,
  );
} catch (error) {
  console.error(output);
  throw error;
} finally {
  await browser?.close();
  if (child.pid && child.exitCode === null) {
    if (process.platform === 'win32') {
      const kill = spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      await new Promise((done) => kill.once('exit', done));
    } else {
      child.kill('SIGTERM');
      await new Promise((done) => child.once('exit', done));
    }
  }
  if (blocker.listening) await new Promise((done) => blocker.close(done));
}
