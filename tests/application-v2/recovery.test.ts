import { expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { SqliteStore } from '../../packages/infrastructure/src/sqlite/repositories/store.js';
import { SqliteApplicationRepository } from '../../packages/infrastructure/src/sqlite/repositories/application-v2.js';
import { structuredArtifactSchema } from '../../packages/contracts/src/materials/index.js';
import { meta } from '../../packages/application/src/services/career.js';
import { randomUUID } from 'node:crypto';
it('backs up before the additive migration and preserves files, content versions and consumed attempts on reopen', async () => {
  const root = await mkdtemp(join(tmpdir(), 'paochi-v2-recovery-'));
  let store = new SqliteStore(join(root, 'app.sqlite'));
  try {
    const repo = await SqliteApplicationRepository.create(store, join(root, 'before.sqlite'));
    const backup = new DatabaseSync(join(root, 'before.sqlite'), { readOnly: true });
    expect(
      backup.prepare('SELECT version FROM schema_migrations WHERE version=2').get(),
    ).toBeUndefined();
    backup.close();
    const material = structuredArtifactSchema.parse({
      ...meta(),
      taskId: randomUUID(),
      formatVersion: 2,
      resumeText: '正文',
      resumeVersion: 1,
      resumeStatus: 'DRAFT',
      resumeEvidenceIds: [randomUUID()],
      resumeMissing: [],
      formFields: [],
    });
    repo.save('material', material);
    repo.save('material', { ...material, resumeStatus: 'CONFIRMED' });
    const file = {
      fileId: randomUUID(),
      artifactId: material.id,
      artifactVersion: 1,
      resumeVersion: 1,
      format: 'TXT' as const,
      mimeType: 'text/plain' as const,
      fileName: 'resume.txt',
      byteLength: 6,
      status: 'DRAFT' as const,
    };
    repo.saveFile(file, new TextEncoder().encode('正文'));
    const attempt = {
      operationId: randomUUID(),
      authorizationId: randomUUID(),
      reviewId: randomUUID(),
      binding: {
        taskId: material.taskId,
        jobId: randomUUID(),
        browserSessionId: randomUUID(),
        pageUrl: 'https://boards.greenhouse.io/test',
        pageRevision: 'revision',
      },
      inputDigest: 'input',
      startedAt: new Date().toISOString(),
      executor: randomUUID(),
    };
    expect(repo.claim(attempt)).toBe(true);
    store.close();
    store = new SqliteStore(join(root, 'app.sqlite'));
    const reopened = await SqliteApplicationRepository.create(store, join(root, 'unneeded.sqlite'));
    expect(reopened.get('material', material.id)).toMatchObject({
      version: 1,
      resumeStatus: 'CONFIRMED',
    });
    expect(reopened.file(file.fileId)?.bytes).toEqual(new TextEncoder().encode('正文'));
    expect(reopened.consumed(attempt.authorizationId)?.operationId).toBe(attempt.operationId);
    expect(reopened.claim({ ...attempt, operationId: randomUUID() })).toBe(false);
  } finally {
    store.close();
    if (
      dirname(resolve(root)) !== resolve(tmpdir()) ||
      !basename(root).startsWith('paochi-v2-recovery-')
    )
      throw new Error('Unsafe temporary root');
    await rm(root, { recursive: true, force: true });
  }
});
