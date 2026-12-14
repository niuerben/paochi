import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { jobSchema } from '@paochi/contracts';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { SqliteStore } from '../../../packages/infrastructure/src/store.js';

it('isolates login, dialogue and cruise and stops only the logged-out user', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'paochi-roles-'));
  const database = join(dir, 'app.sqlite');
  const store = new SqliteStore(database);
  const connections = new Set<ServerResponse>();
  const model = createServer((req, res) => {
    req.resume();
    connections.add(res);
    res.on('close', () => connections.delete(res));
  });
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  const address = model.address();
  if (!address || typeof address === 'string') throw new Error('NO_PORT');
  const alice = store.createUser('alice', 'password1');
  const bob = store.createUser('bob', 'password2');
  for (const user of [alice, bob]) {
    store.saveModelConfig({ protocol: 'Chat-Completetions', key: 'local-test', model: 'fake',
      baseUrl: 'http://127.0.0.1:' + address.port }, user.id);
    await store.saveCruiseSettings({ scheduledSearch: true }, user.id);
  }
  // 模拟多个窗口、旧设备和浏览器重启后遗留的登录凭证。
  const oldTokens = Array.from({ length: 13 }, () => store.createUserSession(alice.id).token);
  const token = store.createUserSession(alice.id).token;
  const child = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/index.ts'], {
    windowsHide: true, env: { ...process.env, PAOCHI_PORT: '0', PAOCHI_DB_PATH: database },
  });
  let out = '';
  child.stdout.on('data', data => { out += data; });
  child.stderr.on('data', data => { out += data; });
  try {
    await expect.poll(() => out, { timeout: 20000 }).toContain('listening on');
    const base = out.match(/http:\/\/127\.0\.0\.1:\d+/)![0] + '/api/v1/';
    const pids = JSON.parse(out.match(/\{"api":\d+.*?\}/)![0]) as Record<string, number>;
    expect(pids.api).toBe(child.pid);
    expect(new Set(Object.values(pids)).size).toBe(3);
    for (const pid of Object.values(pids)) process.kill(pid, 0);
    const post = (path: string, cookie = '', data = {}) => fetch(base + path, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(data),
    });
    const cookie = 'paochi_session=' + token;
    expect((await post('sessions/messages', '', { text: 'hello' })).status).toBe(401);
    expect((await post('cruise/trigger')).status).toBe(401);
    const dialogue = post('sessions/messages', cookie, { text: 'hello' });
    // The scheduled search and the dialogue must both reach the hanging model.
    await expect.poll(() => connections.size, { timeout: 20000 }).toBe(2);
    const tasks = await store.listTasksByUser(alice.id);
    expect(tasks.filter(t => t.status === 'RUNNING').map(t => t.type).sort()).toEqual(['MAIN', 'SEARCH_JOB']);
    expect(await store.listTasksByUser(bob.id)).toHaveLength(0);
    expect(store.hasActiveSession(bob.id)).toBe(false);
    const login = await post('auth/login', '', { username: 'bob', password: 'password2' });
    expect(login.status).toBe(200);
    const bobCookie = login.headers.get('set-cookie')!.split(';')[0];
    const other = post('sessions/messages', bobCookie, { text: 'hello' });
    await expect.poll(() => connections.size, { timeout: 15000 }).toBe(3);
    expect((await post('auth/logout', cookie)).status).toBe(200);
    expect((await dialogue).status).toBe(401);
    expect(store.hasActiveSession(alice.id)).toBe(false);
    for (const old of oldTokens) expect(store.getUserBySessionToken(old)).toBeUndefined();
    const stale = 'paochi_session=' + oldTokens[0];
    expect((await post('cruise/trigger', stale, { reason: 'SCHEDULED' })).status).toBe(401);
    expect((await post('sessions/messages', stale, { text: '旧窗口' })).status).toBe(401);
    expect(store.hasActiveSession(bob.id)).toBe(true);
    await expect.poll(() => connections.size).toBe(1);
    expect((await store.listTasksByUser(alice.id)).map(t => t.status)).toEqual(['CANCELLED', 'CANCELLED']);
    expect((await store.listTasksByUser(bob.id))[0].status).toBe('RUNNING');
    expect((await post('cruise/trigger', cookie)).status).toBe(401);
    const again = await post('auth/login', '', { username: 'alice', password: 'password1' });
    const fresh = again.headers.get('set-cookie')!.split(';')[0];
    const now = new Date().toISOString();
    const job = jobSchema.parse({ id: randomUUID(), version: 1, createdAt: now, updatedAt: now,
      company: '测试科技', title: '开发工程师', text: '开发 TypeScript 服务', contentHash: randomUUID(), status: 'OPEN' });
    await store.upsertJob(job, alice.id);
    const recommendation = await store.createTask({ sessionId: randomUUID(), type: 'RECOMMEND_JOB',
      reason: '推荐岗位', payload: { cruise: true, jobIds: [job.id] } }, alice.id);
    const search = post('cruise/trigger', fresh, { reason: 'MANUAL' });
    await expect.poll(() => connections.size, { timeout: 15000 }).toBe(2);
    expect((await store.getTask(recommendation.id))?.status).toBe('RUNNING');
    await post('auth/logout', fresh);
    expect((await store.getTask(recommendation.id))?.status).toBe('CANCELLED');
    expect((await search).status).toBe(401);
    store.deleteUserSession(bobCookie.split('=')[1]);
    expect((await other).status).toBe(401);
    await expect.poll(async () => (await store.listTasksByUser(bob.id))[0].status).toBe('CANCELLED');
    await expect.poll(() => connections.size).toBe(0);
    // Losing the AI role must not take the API or authentication down with it.
    process.kill(pids.background);
    const loginAfterExit = await post('auth/login', '', { username: 'alice', password: 'password1' });
    expect(loginAfterExit.status).toBe(200);
    const activeCookie = loginAfterExit.headers.get('set-cookie')!.split(';')[0];
    const successful = post('sessions/messages', activeCookie, { text: 'hello again' });
    await expect.poll(() => connections.size, { timeout: 15000 }).toBe(1);
    const [response] = connections;
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '收到' } }] }));
    expect((await successful).status).toBe(200);
    expect((await store.listAllMessages(100, alice.id)).some(m => m.text === '收到')).toBe(true);
    expect((await post('auth/logout', activeCookie)).status).toBe(200);
  } catch (error) {
    console.error(out);
    throw error;
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    model.closeAllConnections();
    model.close();
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}, 90000);

it('connects independent terminals in either order, isolates output and reconnects after restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'paochi-terminals-'));
  const database = join(dir, 'app.sqlite');
  const store = new SqliteStore(database);
  const alice = store.createUser('alice', 'password1');
  await store.saveCruiseSettings({ scheduledSearch: false }, alice.id);
  const staleCookie = 'paochi_session=' + store.createUserSession(alice.id).token;
  const cookie = 'paochi_session=' + store.createUserSession(alice.id).token;
  const model = createServer(req => req.resume());
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  const address = model.address();
  if (!address || typeof address === 'string') throw new Error('NO_PORT');
  store.saveModelConfig({ protocol: 'Chat-Completetions', key: 'local-test', model: 'fake',
    baseUrl: 'http://127.0.0.1:' + address.port }, alice.id);
  const start = (role: string) => {
    const args = role === 'api' ? ['apps/server/src/index.ts', '--api-only'] : ['apps/server/src/agent-process.ts', role];
    const child = spawn(process.execPath, ['--import', 'tsx', ...args], {
      windowsHide: true, env: { ...process.env, PAOCHI_PORT: '0', PAOCHI_DB_PATH: database },
    });
    let log = '';
    child.stdout.on('data', data => { log += data; });
    child.stderr.on('data', data => { log += data; });
    const stop = async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    };
    return { log: () => log, stop };
  };
  const main = start('main');
  const processes = [main];
  try {
    await expect.poll(main.log, { timeout: 20000 }).toContain('等待 API');
    const api = start('api');
    processes.push(api);
    await expect.poll(api.log, { timeout: 20000 }).toContain('listening on');
    await expect.poll(main.log, { timeout: 10000 }).toContain('API 已连接');
    const base = api.log().match(/http:\/\/127\.0\.0\.1:\d+/)![0] + '/api/v1/';
    const post = (path: string) => fetch(base + path, { method: 'POST',
      headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ text: 'hello' }) });
    expect((await post('cruise/trigger')).status).toBe(503);
    const background = start('background');
    processes.push(background);
    await expect.poll(background.log, { timeout: 20000 }).toContain('API 已连接');
    await main.stop();
    await expect.poll(api.log).toContain('main 已断开');
    expect((await post('sessions/messages')).status).toBe(503);
    expect((await fetch(base + 'auth/me', { headers: { cookie } })).status).toBe(200);
    const restarted = start('main');
    processes.push(restarted);
    await expect.poll(restarted.log, { timeout: 20000 }).toContain('API 已连接');
    const chat = post('sessions/messages');
    const cruise = post('cruise/trigger');
    await expect.poll(async () => (await store.listTasksByUser(alice.id))
      .filter(t => t.status === 'RUNNING').map(t => t.type).sort(), { timeout: 20000 }).toEqual(['MAIN', 'SEARCH_JOB']);
    expect(restarted.log()).toContain('/sessions/messages');
    expect(restarted.log()).not.toContain('/cruise/trigger');
    expect(background.log()).toContain('/cruise/trigger');
    expect(background.log()).not.toContain('/sessions/messages');
    expect(api.log()).not.toContain('开始处理');
    expect((await post('auth/logout')).status).toBe(200);
    expect((await chat).status).toBe(401);
    expect((await cruise).status).toBe(401);
    expect((await store.listTasksByUser(alice.id)).map(t => t.status)).toEqual(['CANCELLED', 'CANCELLED']);
    await api.stop();
    await expect.poll(restarted.log).toContain('API 已断开');
    await expect.poll(background.log).toContain('API 已断开');
    const replacement = start('api');
    processes.push(replacement);
    await expect.poll(replacement.log, { timeout: 20000 }).toContain('main 已连接');
    await expect.poll(replacement.log, { timeout: 10000 }).toContain('background 已连接');
    const nextBase = replacement.log().match(/http:\/\/127\.0\.0\.1:\d+/)![0];
    const stale = await fetch(nextBase + '/api/v1/cruise/trigger', {
      method: 'POST', headers: { cookie: staleCookie }, body: JSON.stringify({ reason: 'SCHEDULED' }),
    });
    expect(stale.status).toBe(401);
    expect(store.hasActiveSession(alice.id)).toBe(false);
  } catch (error) {
    console.error(processes.map(p => p.log()));
    throw error;
  } finally {
    await Promise.all(processes.map(p => p.stop()));
    model.closeAllConnections();
    model.close();
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}, 120000);
