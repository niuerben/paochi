import { afterEach, expect, it, vi } from 'vitest';
import { chromium } from 'playwright-core';
import { PlaywrightBrowser } from '../../packages/infrastructure/src/browser/playwright.js';
import { randomUUID } from 'node:crypto';
const input = () => ({
  taskId: randomUUID(),
  jobId: randomUUID(),
  pageUrl: 'https://example.com/apply',
  allowedHosts: ['example.com'],
});
afterEach(() => vi.restoreAllMocks());
it('maps missing Chrome and profile contention to identifiable errors without fallback', async () => {
  const launch = vi.spyOn(chromium, 'launchPersistentContext');
  launch.mockRejectedValueOnce(new Error('Chromium distribution not found'));
  const missing = new PlaywrightBrowser('unused-test-profile');
  await expect(missing.open(input(), new AbortController().signal)).rejects.toMatchObject({
    code: 'BROWSER_NOT_INSTALLED',
  });
  launch.mockRejectedValueOnce(new Error('ProcessSingleton profile lock'));
  const occupied = new PlaywrightBrowser('unused-test-profile');
  await expect(occupied.open(input(), new AbortController().signal)).rejects.toMatchObject({
    code: 'BROWSER_PROFILE_IN_USE',
  });
  expect(launch).toHaveBeenCalledTimes(2);
});
it('does not launch for an aborted request or an unapproved target', async () => {
  const launch = vi.spyOn(chromium, 'launchPersistentContext');
  const adapter = new PlaywrightBrowser('unused-test-profile');
  const controller = new AbortController();
  controller.abort();
  await expect(adapter.open(input(), controller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  await expect(
    adapter.open({ ...input(), allowedHosts: [] }, new AbortController().signal),
  ).rejects.toMatchObject({ code: 'BROWSER_TARGET_REJECTED' });
  expect(launch).not.toHaveBeenCalled();
  await adapter.close();
});
