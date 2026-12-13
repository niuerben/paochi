import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { expect, it } from 'vitest';
import { startSchedulers } from '../src/scheduler-process.js';

it('can restart after the writer host is forcibly terminated', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'paochi-restart-'));
  const databasePath = join(directory, 'app.sqlite');
  const child = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/scheduler-process.ts'], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env,
      PAOCHI_DATABASE_PATH: databasePath, MODEL_PROTOCOL: 'Response', MODEL_BASE_URL: 'http://127.0.0.1:1',
      MODEL_API_KEY: 'local-test', MODEL_NAME: 'local-test' },
  });
  let restarted: Awaited<ReturnType<typeof startSchedulers>> | undefined;
  try {
    await new Promise<void>((resolveReady, reject) => {
      const timer = setTimeout(() => reject(new Error('HOST_START_TIMEOUT')), 10_000);
      let output = '';
      child.stdout.on('data', data => {
        output += String(data);
        if (output.includes('[Schedulers] started')) { clearTimeout(timer); resolveReady(); }
      });
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', () => { clearTimeout(timer); reject(new Error('HOST_EXITED')); });
    });
    const exited = once(child, 'exit'); child.kill('SIGKILL'); await exited;
    restarted = await startSchedulers({ databasePath, modelOptions: { protocol: 'Response',
      base_url: 'http://127.0.0.1:1', api_key: 'local-test', model: 'local-test' } });
    expect(restarted.background.pid).toBeDefined();
  } finally {
    if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill('SIGKILL'); await exited; }
    await restarted?.stop();
    rmSync(directory, { recursive: true, force: true });
  }
}, 25_000);

it('keeps the foreground scheduler working after the background process exits', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'paochi-process-'));
  const server = createServer((_req, response) => {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [
      { id: randomUUID(), type: 'function', function: { name: 'get_jobs', arguments: '{}' } },
    ] } }] }));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('NO_PORT');
  let host: Awaited<ReturnType<typeof startSchedulers>> | undefined;
  try {
    host = await startSchedulers({ databasePath: join(directory, 'app.sqlite'), pollIntervalMs: 20,
      idleTimeoutMs: 600_000, modelOptions: { protocol: 'Chat-Completetions',
        base_url: `http://127.0.0.1:${address.port}`, api_key: 'local-test', model: 'local-test', stream: false } });
    expect(host.background.pid).not.toBe(process.pid);
    const backgroundTask = await host.store.createTask({ sessionId: randomUUID(), type: 'RECOMMEND_JOB', reason: '空候选队列' });
    await expect.poll(async () => (await host!.store.getTask(backgroundTask.id))?.status, { timeout: 5000 }).toBe('SUCCEEDED');
    await expect(startSchedulers({ databasePath: join(directory, 'app.sqlite'),
      modelOptions: { protocol: 'Response', base_url: 'http://127.0.0.1', api_key: 'test', model: 'test' } })).rejects.toThrow();
    const exited = once(host.background, 'exit'); host.background.kill(); await exited;
    const task = await host.store.createTask({ sessionId: randomUUID(), type: 'MAIN', reason: '查询岗位' });
    await expect.poll(async () => (await host!.store.getTask(task.id))?.status, { timeout: 5000 }).toBe('SUCCEEDED');
  } finally {
    await host?.stop();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(directory, { recursive: true, force: true });
  }
}, 20_000);
