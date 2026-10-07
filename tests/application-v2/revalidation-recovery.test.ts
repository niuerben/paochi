import { expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setup } from './helpers.js';
import { SqliteStore } from '../../packages/infrastructure/src/sqlite/repositories/store.js';
import { SqliteApplicationRepository } from '../../packages/infrastructure/src/sqlite/repositories/application-v2.js';

it('persists immutable renewal evidence and consumed attempts across reopening without a new migration', async () => {
  const f = setup('REVALIDATE_UNCHANGED');
  const directory = await mkdtemp(join(tmpdir(), 'paochi-renewal-recovery-'));
  let reopened: SqliteStore | undefined;
  try {
    const { input, auth } = await f.authorize();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse(auth.expiresAt));
    await f.run('submit_application_form', input);
    const receipt = f.repo.list('revalidation')[0];
    const review = f.repo.get('review', input.reviewId)!;
    const path = join(directory, 'backup.sqlite');
    await f.store.backup(path);
    reopened = new SqliteStore(path);
    const repository = new SqliteApplicationRepository(reopened);
    expect(repository.get('revalidation', receipt.id)).toEqual(receipt);
    expect(repository.get('authorization', auth.id)).toEqual(auth);
    expect(repository.get('review', review.id)).toEqual(review);
    expect(repository.get('reviewBasis', review.id)).toEqual(f.repo.get('reviewBasis', review.id));
    expect(repository.consumed(auth.id)?.result?.status).toBe('UNKNOWN');
    expect(() =>
      repository.save('revalidation', {
        ...receipt,
        expiresAt: new Date(Date.parse(receipt.expiresAt) + 1).toISOString(),
      }),
    ).toThrow();
    expect(repository.get('revalidation', receipt.id)).toEqual(receipt);
    expect(
      reopened.db
        .prepare('SELECT version FROM schema_migrations ORDER BY version')
        .all()
        .map((row) => row.version),
    ).toEqual([1, 2]);
  } finally {
    vi.useRealTimers();
    reopened?.close();
    f.store.close();
    if (
      dirname(resolve(directory)) !== resolve(tmpdir()) ||
      !basename(directory).startsWith('paochi-renewal-recovery-')
    )
      throw new Error('Unsafe temporary root');
    await rm(directory, { recursive: true, force: true });
  }
});
