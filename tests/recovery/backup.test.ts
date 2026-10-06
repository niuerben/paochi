import { it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixture } from '../fixtures/helpers.js';
import { SqliteStore } from '../../packages/infrastructure/src/sqlite/repositories/store.js';
it('consistent backup restores pending work and versioned career data', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'paochi-backup-'));
  const f = fixture(join(dir, 'original.sqlite'));
  await f.store.backup(join(dir, 'backup.sqlite'));
  f.store.close();
  const restored = new SqliteStore(join(dir, 'backup.sqlite'));
  try {
    expect(restored.list('job')[0]?.id).toBe(f.job.id);
    expect(restored.list('workItem')[0]?.status).toBe('QUEUED');
    expect(restored.list('evidence')[0]?.text).toContain('测试用');
  } finally {
    restored.close();
  }
});
