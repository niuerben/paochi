import { expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserFixture } from './fixture.js';

it('reads controls and submission evidence under the actual tsx loader without browser helpers', async () => {
  const fixture = await browserFixture();
  const data = await mkdtemp(join(tmpdir(), 'paochi-tsx-evaluate-'));
  try {
    // Vitest uses a different transform; run the adapter through the dev server's loader.
    const script = `
      import assert from 'node:assert/strict';
      import { randomUUID } from 'node:crypto';
      import { chromium } from 'playwright-core';
      import { PlaywrightBrowser } from './packages/infrastructure/src/browser/playwright.ts';
      const [url, data] = process.argv.slice(1);
      const launch = chromium.launchPersistentContext.bind(chromium);
      let context;
      chromium.launchPersistentContext = async (path, options) => {
        context = await launch(path, { ...options, headless: true, ignoreHTTPSErrors: true });
        return context;
      };
      const adapter = new PlaywrightBrowser(data);
      const signal = new AbortController().signal;
      try {
        const opened = await adapter.open({
          taskId: randomUUID(), jobId: randomUUID(), pageUrl: url, allowedHosts: ['localhost'],
        }, signal);
        const page = context.pages().find(page => page.url() === url);
        assert.ok(page);
        await page.frameLocator('iframe').locator('input').waitFor();
        await page.locator('input[value=remote]').check();
        await page.locator('input[type=file]').setInputFiles({
          name: 'resume.txt', mimeType: 'text/plain', buffer: Buffer.from('Resume'),
        });
        const observation = await adapter.observe(opened.binding, signal);
        const control = label => observation.controls.find(control => control.label === label);
        assert.equal(control('Name').type, 'TEXT');
        assert.deepEqual(control('Onsite').choices, ['Onsite', 'Remote']);
        assert.equal(control('Onsite').value, 'Remote');
        assert.equal(control('Resume').files[0].name, 'resume.txt');
        assert.equal(control('Resume').files[0].sha256.length, 64);
        assert.ok(control('Frame answer'));
        const repeated = await adapter.observe(observation.binding, signal);
        assert.equal(repeated.id, observation.id);
        assert.deepEqual(repeated.controls.map(control => control.fieldRef), observation.controls.map(control => control.fieldRef));
        assert.equal(await page.evaluate(() => typeof globalThis.__name), 'undefined');

        await page.setContent('<p data-testid="application-confirmation">Your application has been received.</p>');
        const success = await adapter.submissionEvidence(opened.binding, signal);
        assert.equal(success.length, 1);
        assert.equal(success[0].kind, 'CONFIRMATION_PAGE');
        await page.setContent('<p data-testid="application-rejection">Application rejected.</p>');
        const rejection = await adapter.submissionEvidence(opened.binding, signal);
        assert.equal(rejection.length, 1);
        assert.equal(rejection[0].kind, 'SITE_REJECTION');
        assert.equal(await page.evaluate(() => typeof globalThis.__name), 'undefined');
        console.log('tsx evaluate regression passed');
      } finally {
        await adapter.close();
      }
    `;
    const result = await promisify(execFile)(process.execPath,
      ['--import', 'tsx', '--input-type=module', '-e', script, fixture.url + '/', data],
      { cwd: fileURLToPath(new URL('../../', import.meta.url)), timeout: 60000 });
    expect(result.stdout).toContain('tsx evaluate regression passed');
    expect(fixture.submissions()).toBe(0);
  } finally {
    await fixture.close();
    if (dirname(resolve(data)) !== resolve(tmpdir()) || !basename(data).startsWith('paochi-tsx-evaluate-'))
      throw new Error('Refusing to remove a directory outside the tsx test temp root');
    await rm(data, { recursive: true, force: true });
  }
}, 75000);
