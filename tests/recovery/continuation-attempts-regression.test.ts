import { expect, it } from 'vitest';
import { setup } from '../application-v2/helpers.js';
import { runtime, result } from '../fixtures/helpers.js';

it('does not spend failure retries on successful continuation segments', async () => {
  const f = setup();
  try {
    for (const work of f.store.list('workItem'))
      f.store.put('workItem', { ...work, status: work.id === f.work.id ? 'QUEUED' : 'SUCCEEDED' });
    let calls = 0;
    const rt = runtime(f, {
      configured: true,
      complete: async () => result('', {
        id: `continuation-${++calls}`, name: 'get_profile', input: {},
      }),
    });
    for (let segment = 0; segment < 3; segment++) {
      const claimed = rt.claim()!;
      await rt.execute(claimed.work, claimed.run, new AbortController().signal);
      expect(f.service.require('workItem', f.work.id).status).toBe('QUEUED');
    }
    const interrupted = rt.claim()!;
    rt.recover(true);
    expect(f.service.require('run', interrupted.run.id).status).toBe('INTERRUPTED');
    expect(f.service.require('workItem', f.work.id).status).toBe('QUEUED');
    expect(rt.claim()).toBeDefined();
  } finally {
    f.store.close();
  }
});
