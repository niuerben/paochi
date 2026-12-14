import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { SqliteStore } from '../../../packages/infrastructure/src/store.js';
import { createServerApp } from '../src/http/app.js';

it('cancels queued and running tasks, revokes leases and preserves finished tasks and other accounts', async () => {
  const store = new SqliteStore(':memory:');
  try {
    const user = store.createUser('alice', 'password1');
    const other = store.createUser('bob', 'password2');
    store.createUserSession(user.id, -1000);
    expect(store.hasActiveSession(user.id)).toBe(false);
    const { token } = store.createUserSession(user.id);
    expect(store.hasActiveSession(user.id)).toBe(true);
    const input = { sessionId: randomUUID(), type: 'MAIN' as const, reason: 'test' };
    const task = await store.createTask(input, user.id);
    const { run } = await store.claimTask(task.id, 30_000);
    const queued = await store.createTask({ ...input, type: 'SEARCH_JOB' }, user.id);
    const done = await store.createTask({ ...input, type: 'RECOMMEND_JOB' }, user.id);
    const completed = await store.claimTask(done.id, 30_000);
    await store.commitTask(done.id, completed.run.id, 'SUCCEEDED');
    const untouched = await store.createTask(input, other.id);
    const app = createServerApp({ store });
    const response = await app.request('/api/v1/auth/logout', {
      method: 'POST', headers: { cookie: 'paochi_session=' + token },
    });
    expect(response.status).toBe(200);
    expect(store.hasActiveSession(user.id)).toBe(false);
    expect((await store.getTask(task.id))?.status).toBe('CANCELLED');
    expect((await store.getRun(run.id))?.finishedAt).toBeTruthy();
    await expect(store.commitTask(task.id, run.id, 'SUCCEEDED')).rejects.toThrow('LEASE_REVOKED');
    expect((await store.getTask(queued.id))?.status).toBe('CANCELLED');
    expect((await store.getTask(done.id))?.status).toBe('SUCCEEDED');
    expect((await store.getTask(untouched.id))?.status).toBe('QUEUED');
  } finally {
    store.close();
  }
});
