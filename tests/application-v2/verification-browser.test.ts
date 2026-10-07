import { beforeAll, afterAll, expect, it, vi } from 'vitest';
import { createServer } from 'node:https';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname, basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import { PlaywrightBrowser } from '../../packages/infrastructure/src/browser/playwright.js';
import { ApplicationV2Service } from '../../packages/application/src/services/application-v2.js';
import type { ApplicationV2ToolName } from '../../packages/application/src/services/application-v2.js';
import type { BrowserObservation } from '../../packages/application/src/ports/browser.js';
import type { Review, SubmissionResult, Authorization } from '../../packages/application/src/ports/application-v2.js';
import { setup, signal } from './helpers.js';
import { command } from '../fixtures/helpers.js';
import { model, source } from '../fixtures/helpers.js';
import { createServer as createViteServer } from 'vite';
import { serve } from '@hono/node-server';
import { createApp } from '../../apps/server/src/http/app.js';
import { Scheduler } from '../../apps/server/src/scheduler/index.js';
import { AgentRuntime } from '../../packages/agent/src/runtime/index.js';
import { ToolRegistry } from '../../packages/agent/src/tools/index.js';
import { NotificationService } from '../../packages/application/src/services/notifications.js';
import { AgentEvents } from '../../packages/infrastructure/src/ag-ui/index.js';

let data: string, context: BrowserContext, browser: PlaywrightBrowser, url: string;
let requests = 0;
const server = createServer({
  key: readFileSync(new URL('../browser/fixtures/localhost-key.pem', import.meta.url)),
  cert: readFileSync(new URL('../browser/fixtures/localhost-cert.pem', import.meta.url)),
}, (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (req.method === 'POST') {
    requests++;
    let body = ''; req.on('data', chunk => body += chunk);
    req.on('end', () => {
      const code = new URLSearchParams(body).get('code');
      res.statusCode = !code ? 428 : code === 'A1B2C3D4' ? 200 : 400;
      res.end('');
    });
    return;
  }
  if (req.url?.endsWith('/confirmation')) { res.end('<h1>Thank you for applying.</h1><p data-testid="application-confirmation">Your application has been received. Receipt code A1B2C3D4.</p>'); return; }
  res.end(`<!doctype html><form id="application_form" action="/jobs/123" method="post">
    <label>Name<input name="name" required></label>
    <label>Resume<input name="resume" type="file" accept="text/plain" required></label>
    <section id="verification" hidden><p>A verification code was sent to the applicant. Enter the 8-character code.</p>
      <label>Security code<input id="security_code" name="security_code" autocomplete="one-time-code" minlength="8" maxlength="8" pattern="[A-Za-z0-9]{8}" disabled></label></section>
    <div role="alert"></div><button type="submit">Submit Application</button></form>
    <script>
    const form=document.querySelector('form'), code=document.querySelector('#security_code'), button=document.querySelector('button'), alert=document.querySelector('[role=alert]');
    code.addEventListener('input',()=>{button.disabled=code.value.length!==8;alert.textContent=''});
    form.addEventListener('submit',async e=>{e.preventDefault();const r=await fetch(form.action,{method:'POST',body:new URLSearchParams({code:code.value})});
      if(r.status===428){document.querySelector('#verification').hidden=false;code.disabled=false;button.disabled=true}
      else if(r.status===200){location.href='/jobs/123/confirmation'}
      else{alert.textContent='Invalid code '+code.value}});
    </script>`);
});
const stores: Array<{ close(): void }> = [];
beforeAll(async () => {
  data = await mkdtemp(join(tmpdir(), 'paochi-verification-'));
  await new Promise<void>(r => server.listen(0, 'localhost', r));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('fixture');
  url = `https://localhost:${address.port}/jobs/123`;
  const launch = chromium.launchPersistentContext.bind(chromium);
  vi.spyOn(chromium, 'launchPersistentContext').mockImplementation(async (path, options) => {
    context = await launch(path, { ...options, headless: true, ignoreHTTPSErrors: true }); return context;
  });
});
afterAll(async () => {
  await browser?.close(); stores.forEach(s => s.close()); vi.restoreAllMocks();
  await new Promise<void>(r => { server.closeAllConnections(); server.close(() => r()); });
  if (dirname(resolve(data)) !== resolve(tmpdir()) || !basename(data).startsWith('paochi-verification-')) throw new Error('Unsafe temporary root');
  await rm(data, { recursive: true, force: true });
});
async function prepared() {
  const f = setup(); stores.push(f.store);
  const job = f.store.put('job', { ...f.job, url });
  f.store.put('task', { ...f.service.require('task', f.task.id), jobVersion: job.version });
  browser = new PlaywrightBrowser(data, async file => ({ file, bytes: f.repo.file(file.fileId)!.bytes }));
  const app = new ApplicationV2Service(f.service, f.repo, browser, { render: async () => new Uint8Array(), close: async () => {} }, ['localhost']);
  const run = (name: ApplicationV2ToolName, input: unknown) => app.execute(f.work, name, input, signal());
  const ctx = () => { const a = app.material(f.task.id)!; return { taskId: f.task.id, taskVersion: f.service.require('task', f.task.id).version, artifactId: a.id, artifactVersion: a.version }; };
  await run('open_application_form', { taskId: f.task.id, jobId: f.job.id });
  const raw = app.contextData(f.task.id).observation!;
  const name = raw.controls.find(c => c.label === 'Name')!, resume = raw.controls.find(c => c.type === 'FILE')!;
  await run('save_resume_draft', { ...ctx(), resumeVersion: app.material(f.task.id)!.resumeVersion, resumeText: 'Test resume', evidenceIds: [f.evidence.id], missing: [] });
  await run('define_form_fields', { ...ctx(), formSnapshotId: raw.id, fields: [{ id: name.id, label: name.label, required: true, category: 'FACT', type: 'TEXT', choices: [] }] });
  await run('save_form_answers', { ...ctx(), answers: [{ fieldId: name.id, fieldVersion: 1, answer: 'Test Applicant', evidenceIds: [f.evidence.id] }] });
  const a = app.material(f.task.id)!;
  const material = { artifactId: a.id, artifactVersion: a.version, resumeVersion: a.resumeVersion };
  const file = await app.command('resume.export', a.id, command({ format: 'TXT', resumeVersion: a.resumeVersion }, a.version), signal()) as import('../../packages/application/src/ports/browser.js').BrowserFile;
  const filled = await run('fill_application_form', { binding: raw.binding, formSnapshotId: raw.id, material,
    fields: [{ fieldId: name.id, fieldRef: name.fieldRef, fieldVersion: a.formFields[0].version, answer: 'Test Applicant', evidenceIds: [f.evidence.id] }],
    attachments: [{ attachmentId: resume.id, fieldRef: resume.fieldRef, file }] }) as { binding: BrowserObservation['binding']; formSnapshotId: string };
  const review = await run('review_application_form', { ...filled, material }) as Review;
  expect(review.status).toBe('READY');
  const card = f.repo.list('card').at(-1)!;
  const auth = app.respond(card.id, command({ optionId: 'authorize_submission', confirmed: true }, card.version)) as Authorization;
  const input = { ...filled, material, reviewId: review.id, authorizationId: auth.id, operationId: randomUUID() };
  const page = context.pages().find(p => p.url() === url)!;
  return { ...f, app, run, page, input, review };
}
async function challenge(f: Awaited<ReturnType<typeof prepared>>) {
  await f.run('submit_application_form', f.input);
  await f.page.locator('#verification').waitFor({ state: 'visible' });
  const result = await f.app.verifyBrowserSubmission(f.task.id, signal()) as SubmissionResult;
  if (result.status !== 'WAITING_VERIFICATION') throw new Error('Expected verification');
  return result;
}
it('runs the real Chrome verification loop, retries an invalid code, sanitizes observations and saves success', async () => {
  const f = await prepared(), initial = requests;
  let waiting = await challenge(f);
  const request = (code: string) => ({ challengeId: waiting.challengeId, operationId: randomUUID(), code });
  await expect(f.app.verification(f.task.id, request('short'), signal())).rejects.toMatchObject({ code: 'VERIFICATION_CODE_INVALID' });
  expect(requests - initial).toBe(1);
  expect(await f.app.verification(f.task.id, request('Z9Y8X7W6'), signal())).toMatchObject({ status: 'WAITING_VERIFICATION' });
  waiting = await f.app.verifyBrowserSubmission(f.task.id, signal()) as typeof waiting;
  const observed = await browser.observe(f.input.binding, signal());
  expect(observed.controls.map(c => c.label)).not.toContain('Security code');
  expect(JSON.stringify(observed)).not.toContain('Z9Y8X7W6');
  expect(await f.app.verification(f.task.id, request('A1B2C3D4'), signal())).toMatchObject({ status: 'SUCCEEDED' });
  expect(requests - initial).toBe(3);
  expect(f.store.list('application')).toHaveLength(1);
  expect(await f.app.verifyBrowserSubmission(f.task.id, signal())).toMatchObject({ status: 'SUCCEEDED' });
  expect(JSON.stringify(f.app.state())).not.toMatch(/A1B2C3D4|Z9Y8X7W6/);
  await browser.close();
}, 60000);
it('does not classify input alone or HTTP status as a challenge, and rejects refresh, changed answers and CAPTCHA', async () => {
  const f = await prepared();
  expect(await browser.verificationChallenge(f.input.binding, signal())).toBeUndefined();
  const waiting = await challenge(f);
  await f.page.locator('input[name=name]').fill('Changed Applicant');
  await expect(f.app.verification(f.task.id, { challengeId: waiting.challengeId, operationId: randomUUID(), code: 'A1B2C3D4' }, signal())).rejects.toMatchObject({ code: 'APPLICATION_REVIEW_STALE' });
  await f.page.locator('input[name=name]').fill('Test Applicant');
  await f.page.locator('input[type=file]').setInputFiles({ name: 'changed.txt', mimeType: 'text/plain', buffer: Buffer.from('Changed attachment') });
  await expect(browser.continueVerification({ binding: f.input.binding, challengeId: waiting.challengeId, code: 'A1B2C3D4', expected: f.repo.get('observation', f.review.observationId)! }, signal(), () => {})).rejects.toMatchObject({ code: 'APPLICATION_REVIEW_STALE' });
  await f.page.evaluate(() => { const e = document.createElement('div'); e.dataset.sitekey = 'visible'; e.textContent = 'CAPTCHA'; document.body.append(e); });
  expect(await browser.verificationChallenge(f.input.binding, signal())).toBeUndefined();
  await f.page.reload();
  expect(await browser.verificationChallenge(f.input.binding, signal())).toBeUndefined();
  await expect(browser.continueVerification({ binding: f.input.binding, challengeId: waiting.challengeId, code: 'A1B2C3D4', expected: f.repo.get('observation', f.review.observationId)! }, signal(), () => {})).rejects.toMatchObject({ code: 'APPLICATION_REVIEW_STALE' });
  await browser.close();
  await expect(browser.verificationChallenge(f.input.binding, signal())).rejects.toMatchObject({ code: 'BROWSER_SESSION_CLOSED' });
}, 60000);

it('submits the real Chrome verification challenge from product conversation without saving codes or sending chat', async () => {
  const f = await prepared(), initial = requests;
  f.service.applicationV2 = f.app;
  await challenge(f);
  const m = model(), notifications = new NotificationService(f.service), origins: string[] = [];
  const http = createApp({ service: f.service,
    scheduler: new Scheduler(new AgentRuntime(f.service, m, new ToolRegistry(f.service, source), () => {}), f.service, source, 'fixture', notifications),
    events: new AgentEvents(), model: m, notifications, origins, rootToken: 'test', backup: async () => 'fixture' });
  const api = serve({ fetch: http.fetch, hostname: '127.0.0.1', port: 0 });
  if (!api.listening) await new Promise<void>(resolve => api.once('listening', resolve));
  const address = api.address(); if (!address || typeof address === 'string') throw new Error('fixture address');
  const vite = await createViteServer({ configFile: 'apps/web/vite.config.ts', server: { host: '127.0.0.1', port: 0, strictPort: false, proxy: { '/api': `http://127.0.0.1:${address.port}` } } });
  const ui = await chromium.launch({ channel: 'chrome', headless: true, chromiumSandbox: true });
  let releasePoll = () => {};
  try {
    await vite.listen();
    const frontend = vite.httpServer!.address(); if (!frontend || typeof frontend === 'string') throw new Error('fixture frontend');
    const base = `http://127.0.0.1:${frontend.port}`; origins.push(base);
    const page = await ui.newPage();
    const chatRequests: string[] = [];
    let verificationRequests = 0, active = 0, maxActive = 0;
    page.on('request', request => {
      if (request.url().endsWith('/sessions/messages')) chatRequests.push(request.postData() || '');
      if (request.url().endsWith('/verification')) verificationRequests++;
    });
    const verify = f.app.verifyBrowserSubmission.bind(f.app);
    let holdPoll = false, pollEntered!: () => void;
    const pollGate = new Promise<void>(resolve => releasePoll = resolve);
    const pollStarted = new Promise<void>(resolve => pollEntered = resolve);
    const polling = vi.spyOn(f.app, 'verifyBrowserSubmission').mockImplementation(async (...args) => {
      active++; maxActive = Math.max(maxActive, active);
      try {
        if (holdPoll) { holdPoll = false; pollEntered(); await pollGate; }
        return await verify(...args);
      } finally { active--; }
    });
    await page.goto(base);
    const selectTask = async () => page.locator('button.subject').filter({ hasText: '等待提交确认' }).click();
    await selectTask();
    const composer = page.getByRole('textbox', { name: '对话验证码', exact: true });
    await composer.fill('DRAFT123');
    await page.getByRole('button', { name: '全局对话', exact: true }).click();
    await expect.poll(() => page.getByRole('textbox', { name: '对话输入', exact: true }).inputValue()).toBe('');
    await selectTask();
    await expect.poll(() => composer.inputValue()).toBe('');
    await expect.poll(() => polling.mock.calls.length, { timeout: 12000 }).toBeGreaterThan(0);
    await composer.fill('short');
    await page.getByRole('button', { name: '发送验证码', exact: true }).click();
    await expect.poll(() => composer.inputValue()).toBe('');
    await page.getByRole('button', { name: '发送验证码', exact: true }).waitFor({ state: 'visible' });
    await expect.poll(() => page.getByRole('button', { name: '验证并继续提交', exact: true }).isEnabled()).toBe(false);
    expect(requests - initial).toBe(1);
    await composer.fill('Z9Y8X7W6');
    await composer.press('Control+Enter');
    await expect.poll(() => requests - initial).toBe(2);
    await expect.poll(() => page.getByRole('textbox', { name: '对话验证码' }).isEnabled()).toBe(true);
    await expect.poll(() => composer.inputValue()).toBe('');
    holdPoll = true;
    await expect.poll(() => holdPoll, { timeout: 12000 }).toBe(false);
    await pollStarted;
    await composer.fill(' A1B2C3D4 ');
    await composer.press('Control+Enter');
    await composer.press('Control+Enter');
    await expect.poll(() => composer.inputValue()).toBe('');
    expect(verificationRequests).toBe(2);
    releasePoll();
    await expect.poll(() => f.store.list('application').length, { timeout: 15000 }).toBe(1);
    expect(verificationRequests).toBe(3);
    expect(chatRequests).toEqual([]);
    expect(requests - initial).toBe(3);
    expect(f.service.require('task', f.task.id).status).toBe('COMPLETED');
    expect(f.store.list('application')[0].status).toBe('APPLIED');
    expect(f.page.url()).toBe(`${url}/confirmation`);
    expect(await f.app.verifyBrowserSubmission(f.task.id, signal())).toMatchObject({ status: 'SUCCEEDED' });
    expect(f.store.list('application')).toHaveLength(1);
    await expect.poll(() => composer.count()).toBe(0);
    const count = polling.mock.calls.length;
    await new Promise(resolve => setTimeout(resolve, 5500));
    expect(polling.mock.calls.length).toBe(count);
    expect(maxActive).toBe(1);
    const stored = JSON.stringify(f.app.state()) + JSON.stringify(f.store.db.prepare('SELECT * FROM operations').all()) +
      JSON.stringify(f.store.db.prepare('SELECT data FROM events').all());
    expect(stored).not.toMatch(/DRAFT123|A1B2C3D4|Z9Y8X7W6/);
    await page.getByRole('button', { name: '全局对话', exact: true }).click();
    await expect.poll(() => page.getByRole('textbox', { name: '对话输入', exact: true }).inputValue()).toBe('');
  } finally {
    releasePoll();
    await ui.close(); await vite.close(); await browser.close();
    await new Promise<void>(resolve => api.close(() => resolve()));
  }
}, 90000);
