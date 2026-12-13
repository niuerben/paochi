import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStore } from '../../packages/infrastructure/src/store.js';
import { createServerApp } from '../../apps/server/src/http/app.js';

describe('Auth: Account Session Cookie', () => {
  const tempDirs: string[] = [];
  const stores: SqliteStore[] = [];

  afterEach(() => {
    while (stores.length > 0) stores.pop()?.close();
    while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
  });

  it('registers user, issues HttpOnly session cookie, persists across restart, rejects bad password, and revokes on logout', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'paochi-auth-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'auth.sqlite');

    const store1 = new SqliteStore(dbPath);
    const app1 = createServerApp({ store: store1 });

    // Unauthenticated check
    const me0 = await app1.request('/api/v1/auth/me');
    expect(((await me0.json()) as { data: { user: unknown } }).data.user).toBeNull();

    // Register
    const regRes = await app1.request('/api/v1/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'linzhixing', password: 'password123' }),
    });
    expect(regRes.status).toBe(200);
    const setCookie = regRes.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('paochi_session=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');

    const cookiePair = setCookie.split(';')[0] ?? '';

    // Duplicate registration rejected with 409
    const dupRes = await app1.request('/api/v1/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'linzhixing', password: 'password123' }),
    });
    expect(dupRes.status).toBe(409);

    // Wrong password rejected with 401
    const badLoginRes = await app1.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'linzhixing', password: 'wrongpassword' }),
    });
    expect(badLoginRes.status).toBe(401);

    store1.close();

    // Restart server on same DB file -> cookie still valid
    const store2 = new SqliteStore(dbPath);
    stores.push(store2);
    const app2 = createServerApp({ store: store2 });

    const me1 = await app2.request('/api/v1/auth/me', {
      headers: { cookie: cookiePair },
    });
    const me1Json = (await me1.json()) as { ok: boolean; data: { user: { username: string } | null } };
    expect(me1Json.ok).toBe(true);
    expect(me1Json.data.user?.username).toBe('linzhixing');

    // Logout revokes session
    const logoutRes = await app2.request('/api/v1/auth/logout', {
      method: 'POST',
      headers: { cookie: cookiePair },
    });
    expect(logoutRes.status).toBe(200);

    const me2 = await app2.request('/api/v1/auth/me', {
      headers: { cookie: cookiePair },
    });
    expect(((await me2.json()) as { data: { user: unknown } }).data.user).toBeNull();
  });
});
