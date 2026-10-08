import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { createServer } from 'node:https';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium, type BrowserContext } from 'playwright-core';
import { PlaywrightBrowser } from '../../packages/infrastructure/src/browser/playwright.js';
import { signal } from './helpers.js';

let context: BrowserContext, browser: PlaywrightBrowser, directory: string, url: string;
let posts = 0;
const server = createServer({
  key: readFileSync(new URL('../browser/fixtures/localhost-key.pem', import.meta.url)),
  cert: readFileSync(new URL('../browser/fixtures/localhost-cert.pem', import.meta.url)),
}, (req, res) => {
  if (req.method === 'POST') {
    posts++;
    let body = ''; req.on('data', chunk => body += chunk);
    req.on('end', () => { res.statusCode = new URLSearchParams(body).get('code') === 'A1B2C3D4' ? 200 : 400; res.end(''); });
    return;
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(`<!doctype html><form id="application_form" action="/jobs/123" method="post">
    <label>Name<input name="name" value="Applicant" required></label>
    <label>Resume<input name="resume" type="file"></label>
    <p>A verification code was sent. Enter the 8-character code.</p>
    <label>Security code<input name="security_code" autocomplete="one-time-code" minlength="8" maxlength="8" pattern="[A-Za-z0-9]{8}"></label>
    <p id="countdown"></p><div role="alert"></div><button type="submit" disabled>Submit Application</button></form>
    <script>
      window.delay=250; window.showOutcome=true;
      const form=document.querySelector('form'), button=document.querySelector('button'), code=document.querySelector('[name=security_code]');
      code.addEventListener('input',()=>{button.disabled=true;document.querySelector('[role=alert]').textContent='';
        document.querySelector('#countdown').textContent='Resend in 30 seconds';
        if(code.value.length===8 && window.delay>=0)setTimeout(()=>button.disabled=false,window.delay)});
      form.addEventListener('submit',async e=>{e.preventDefault();const r=await fetch(form.action,{method:'POST',body:new URLSearchParams({code:code.value})});
        if(r.status===400)document.querySelector('[role=alert]').textContent='Invalid code '+code.value;
        else if(window.showOutcome){form.remove();const p=document.createElement('p');p.dataset.testid='application-confirmation';p.textContent='Thank you for applying';document.body.append(p)}});
    </script>`);
});
beforeAll(async () => {
  await new Promise<void>(resolve => server.listen(0, 'localhost', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('fixture address');
  url = `https://localhost:${address.port}/jobs/123`;
  const launch = chromium.launchPersistentContext.bind(chromium);
  vi.spyOn(chromium, 'launchPersistentContext').mockImplementation(async (path, options) => {
    context = await launch(path, { ...options, headless: true, ignoreHTTPSErrors: true }); return context;
  });
});
afterEach(async () => {
  await browser?.close();
  if (directory) {
    if (dirname(resolve(directory)) !== resolve(tmpdir()) || !basename(directory).startsWith('paochi-verification-driver-')) throw new Error('Unsafe temporary root');
    await rm(directory, { recursive: true, force: true });
  }
});
afterAll(async () => {
  vi.restoreAllMocks();
  await new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); });
});
async function prepared() {
  directory = await mkdtemp(join(tmpdir(), 'paochi-verification-driver-'));
  browser = new PlaywrightBrowser(directory);
  const expected = await browser.open({ taskId: randomUUID(), jobId: randomUUID(), pageUrl: url, allowedHosts: ['localhost'] }, signal());
  const challenge = await browser.verificationChallenge(expected.binding, signal());
  if (!challenge) throw new Error('fixture challenge');
  const page = context.pages().find(page => page.url() === url)!;
  let clicks = 0;
  return { page, expected, challenge, clicks: () => clicks,
    run: (code = 'A1B2C3D4') => browser.continueVerification({ binding: expected.binding,
      expected, challengeId: challenge.id, code }, signal(), () => { clicks++; }) };
}
it('waits for delayed enablement and ignores verification hints while preserving application values', async () => {
  const f = await prepared(), initial = posts;
  await f.page.evaluate(() => { document.querySelector('#countdown')!.textContent = 'Resend in 60 seconds'; });
  await f.run();
  expect(f.clicks()).toBe(1);
  expect(posts - initial).toBe(1);
  expect(await browser.submissionEvidence(f.expected.binding, signal())).toEqual([
    expect.objectContaining({ kind: 'CONFIRMATION_PAGE' }),
  ]);
  expect(JSON.stringify(await browser.observe(f.expected.binding, signal()))).not.toContain('A1B2C3D4');
});
it('does not click on a button timeout and allows retrying the same challenge', async () => {
  const f = await prepared(), initial = posts;
  await f.page.evaluate(() => { (window as unknown as { delay: number }).delay = -1; });
  await expect(f.run()).rejects.toMatchObject({ code: 'VERIFICATION_INTERRUPTED',
    message: '网站尚未允许提交，本次未点击，请检查页面后重试' });
  expect(f.clicks()).toBe(0); expect(posts).toBe(initial);
  expect(await f.page.locator('[name=security_code]').inputValue()).toBe('');
  await f.page.evaluate(() => { (window as unknown as { delay: number }).delay = 100; });
  await f.run();
  expect(f.clicks()).toBe(1); expect(posts - initial).toBe(1);
}, 30000);
it.each(['answer', 'attachment'])('rechecks a changed %s immediately before clicking', async changed => {
  const f = await prepared(), initial = posts;
  await f.page.evaluate(() => { (window as unknown as { delay: number }).delay = 1000; });
  const run = f.run();
  const rejected = expect(run).rejects.toMatchObject({ code: 'APPLICATION_REVIEW_STALE' });
  await expect.poll(() => f.page.locator('[name=security_code]').inputValue()).toBe('A1B2C3D4');
  if (changed === 'answer') await f.page.locator('[name=name]').fill('Changed Applicant');
  else await f.page.locator('[name=resume]').setInputFiles({ name: 'changed.txt', mimeType: 'text/plain', buffer: Buffer.from('changed') });
  await rejected;
  expect(f.clicks()).toBe(0); expect(posts).toBe(initial);
});
it('permits a new challenge after rejection without exposing the rejected code', async () => {
  const f = await prepared();
  await expect(f.run('Z9Y8X7W6')).rejects.toMatchObject({ code: 'VERIFICATION_REJECTED' });
  const challenge = await browser.verificationChallenge(f.expected.binding, signal());
  expect(challenge?.id).not.toBe(f.challenge.id);
  expect(JSON.stringify(await browser.observe(f.expected.binding, signal()))).not.toContain('Z9Y8X7W6');
});
it('accepts website confirmation without requiring a matching HTTP response', async () => {
  const f = await prepared(), initial = posts;
  await f.page.evaluate(() => {
    const form = document.querySelector('form')!;
    form.addEventListener('submit', event => {
      event.preventDefault(); event.stopImmediatePropagation(); form.remove();
      const receipt = document.createElement('p'); receipt.id = 'application_confirmation';
      receipt.textContent = 'Your application has been received'; document.body.append(receipt);
    }, true);
  });
  await f.run();
  expect(f.clicks()).toBe(1); expect(posts).toBe(initial);
  expect(await browser.submissionEvidence(f.expected.binding, signal())).toEqual([
    expect.objectContaining({ kind: 'CONFIRMATION_PAGE' }),
  ]);
});
it('does not treat HTTP 200 alone as success when the website never shows an outcome', async () => {
  const f = await prepared(), initial = posts;
  await f.page.evaluate(() => { (window as unknown as { showOutcome: boolean }).showOutcome = false; });
  await expect(f.run()).rejects.toMatchObject({ code: 'VERIFICATION_INTERRUPTED' });
  expect(f.clicks()).toBe(1); expect(posts - initial).toBe(1);
  expect(await browser.submissionEvidence(f.expected.binding, signal())).toEqual([]);
}, 30000);
