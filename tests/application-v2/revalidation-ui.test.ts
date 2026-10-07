import { expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { ApplicationPanel } from '../../apps/web/src/cards/ApplicationPanel.js';
import { PaochiClient } from '../../packages/sdk/src/index.js';
import { activatedStateSchema } from '../../packages/contracts/src/api/application-v2.js';
import { setup } from './helpers.js';

it('shows renewed full date/time separately from confirmation and offers refresh for an expired first review', async () => {
  const f = setup('REVALIDATE_UNCHANGED');
  const g = setup('REVALIDATE_UNCHANGED');
  const render = (fixture: typeof f) =>
    renderToStaticMarkup(
      createElement(ApplicationPanel, {
        client: new PaochiClient(),
        busy: false,
        verificationBusy: { current: false },
        act: async () => {},
        task: fixture.service.require('task', fixture.task.id),
        state: activatedStateSchema.parse({
          ...fixture.service.snapshot(),
          applicationV2: fixture.app.state(),
          modelConfigured: false,
        }),
      }),
    );
  try {
    const { input, auth } = await f.authorize();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse(auth.expiresAt));
    await f.run('submit_application_form', input);
    const receipt = f.repo.list('revalidation')[0];
    const html = render(f);
    expect(html).toContain('已复验续期');
    expect(html).toContain(new Date(receipt.expiresAt).toLocaleString());
    expect(html).toContain('复验时间');
    expect(f.repo.get('authorization', auth.id)?.confirmedAt).toBe(auth.confirmedAt);
    const { review } = await g.ready();
    vi.setSystemTime(Date.parse(review.expiresAt));
    expect(render(g)).toContain('审阅已到期，先复验');
    expect(render(g)).toContain('继续核对时先做只读复验');
  } finally {
    vi.useRealTimers();
    f.store.close();
    g.store.close();
  }
});
