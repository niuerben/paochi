import { afterEach, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { setup, signal } from './helpers.js';
import { DomainError } from '../../packages/domain/src/common.js';
import type { BrowserPort } from '../../packages/application/src/ports/browser.js';
import { ApplicationV2Service } from '../../packages/application/src/services/application-v2.js';

const stores: Array<{ close(): void }> = [];
afterEach(() => stores.splice(0).forEach(s => s.close()));
const create = () => { const f = setup(); stores.push(f.store); return f; };
const success = (url: string) => [{ kind: 'CONFIRMATION_PAGE' as const, pageUrl: url,
  observedAt: new Date().toISOString(), text: 'Thank you for applying. Your application has been received.' }];
async function waiting(f: ReturnType<typeof setup>) {
  const { input, review } = await f.authorize();
  let challengeId = randomUUID(), clicks = 0;
  const methods: Pick<BrowserPort, 'verificationChallenge' | 'continueVerification'> = {
    verificationChallenge: async () => ({ id: challengeId }),
    continueVerification: async (request, _signal, beforeClick) => {
      if (request.code === 'invalid') throw new DomainError('VERIFICATION_CODE_INVALID', 'invalid');
      beforeClick(); clicks++;
      challengeId = randomUUID();
      f.browser.evidence = success(input.binding.pageUrl);
    },
  };
  Object.assign(f.browser, methods);
  const result = await f.run('submit_application_form', input) as { status: string; challengeId: string };
  return { input, review, result, clicks: () => clicks };
}
it('reports an explicit verification challenge without an OTP and keeps UNKNOWN distinct', async () => {
  const f = create(), prepared = await waiting(f);
  expect(prepared.result.status).toBe('WAITING_VERIFICATION');
  expect(f.repo.list('verification')).toHaveLength(1);
  const other = create();
  const { input } = await other.authorize();
  expect(await other.run('submit_application_form', input)).toMatchObject({ status: 'UNKNOWN' });
  expect(other.repo.list('verification')).toHaveLength(0);
});
it('continues exactly once, records success, and never persists or returns the code', async () => {
  const f = create(), prepared = await waiting(f);
  const secret = 'A1B2C3D4', operationId = randomUUID();
  const request = { challengeId: prepared.result.challengeId, operationId, code: secret };
  expect(await f.app.verification(f.task.id, request, signal())).toMatchObject({ status: 'SUCCEEDED' });
  expect(request.code).toBe('');
  expect(await f.app.verification(f.task.id, { ...request, code: secret }, signal())).toMatchObject({ status: 'SUCCEEDED' });
  expect(prepared.clicks()).toBe(1);
  expect(f.store.list('application')).toHaveLength(1);
  expect(f.service.require('task', f.task.id).status).toBe('COMPLETED');
  expect(JSON.stringify(f.app.state()) + JSON.stringify(f.app.contextData(f.task.id))).not.toContain(secret);
  expect(JSON.stringify(f.store.db.prepare('SELECT payload FROM application_v2_records').all()) +
    JSON.stringify(f.store.db.prepare('SELECT payload FROM application_v2_attempts').all())).not.toContain(secret);
});
it('allows a new request after invalid input without repeating the same request', async () => {
  const f = create(), p = await waiting(f);
  const request = { challengeId: p.result.challengeId, operationId: randomUUID(), code: 'invalid' };
  await expect(f.app.verification(f.task.id, request, signal())).rejects.toMatchObject({ code: 'VERIFICATION_CODE_INVALID' });
  expect(p.clicks()).toBe(0);
  expect(await f.app.verification(f.task.id, { ...request, code: 'A1B2C3D4' }, signal())).toMatchObject({ status: 'WAITING_VERIFICATION' });
  expect(p.clicks()).toBe(0);
  expect(await f.app.verification(f.task.id, { ...request, operationId: randomUUID(), code: 'A1B2C3D4' }, signal())).toMatchObject({ status: 'SUCCEEDED' });
});
it('claims concurrent requests before browser execution and permits only one click', async () => {
  const f = create(), p = await waiting(f);
  let release!: () => void, entered!: () => void, clicks = 0;
  const gate = new Promise<void>(resolve => release = resolve);
  const started = new Promise<void>(resolve => entered = resolve);
  Object.assign(f.browser, { continueVerification: async (_input: unknown, _signal: unknown, beforeClick: () => void) => {
    entered(); await gate; beforeClick(); clicks++; f.browser.evidence = success(p.input.binding.pageUrl);
  } });
  const first = f.app.verification(f.task.id, { challengeId: p.result.challengeId, operationId: randomUUID(), code: 'A1B2C3D4' }, signal());
  await started;
  expect(await f.app.verification(f.task.id, { challengeId: p.result.challengeId, operationId: randomUUID(), code: 'A1B2C3D4' }, signal())).toMatchObject({ status: 'WAITING_VERIFICATION' });
  release();
  expect(await first).toMatchObject({ status: 'SUCCEEDED' });
  expect(clicks).toBe(1);
});
it('keeps an interrupted click UNKNOWN and never resumes it by clicking again', async () => {
  const f = create(), p = await waiting(f);
  let clicks = 0;
  Object.assign(f.browser, { continueVerification: async (_input: unknown, _signal: unknown, beforeClick: () => void) => {
    beforeClick(); clicks++; throw new Error('code A1B2C3D4 in provider error');
  } });
  const request = () => ({ challengeId: p.result.challengeId, operationId: randomUUID(), code: 'A1B2C3D4' });
  expect(await f.app.verification(f.task.id, request(), signal())).toMatchObject({ status: 'UNKNOWN' });
  expect(await f.app.verification(f.task.id, request(), signal())).toMatchObject({ status: 'UNKNOWN' });
  expect(clicks).toBe(1);
  expect(JSON.stringify(f.app.state())).not.toContain('A1B2C3D4');
});
it('does not click if manual completion wins while verification is preparing', async () => {
  const f = create(), p = await waiting(f);
  let release!: () => void, entered!: () => void, clicks = 0;
  const gate = new Promise<void>(resolve => release = resolve), started = new Promise<void>(resolve => entered = resolve);
  Object.assign(f.browser, { continueVerification: async (_input: unknown, _signal: unknown, beforeClick: () => void) => {
    entered(); await gate; beforeClick(); clicks++;
  } });
  const worker = f.app.verification(f.task.id, { challengeId: p.result.challengeId, operationId: randomUUID(), code: 'A1B2C3D4' }, signal());
  await started;
  f.browser.evidence = success(p.input.binding.pageUrl);
  expect(await f.app.verifyBrowserSubmission(f.task.id, signal())).toMatchObject({ status: 'SUCCEEDED' });
  release();
  expect(await worker).toMatchObject({ status: 'SUCCEEDED' });
  expect(clicks).toBe(0);
  expect(f.store.list('application')).toHaveLength(1);
});
it('only verifies a persisted claim after an executor restart', async () => {
  const f = create(), p = await waiting(f);
  f.repo.save('verification', { ...f.repo.get('verification', p.result.challengeId)!, phase: 'CLAIMED', executor: randomUUID() });
  const restarted = new ApplicationV2Service(f.service, f.repo, f.browser, { render: async () => new Uint8Array(), close: async () => {} });
  expect(await restarted.verification(f.task.id, { challengeId: p.result.challengeId, operationId: randomUUID(), code: 'A1B2C3D4' }, signal())).toMatchObject({ status: 'UNKNOWN' });
  expect(p.clicks()).toBe(0);
});
it('rejects changed material before touching the browser', async () => {
  const f = create(), p = await waiting(f), a = f.app.material(f.task.id)!;
  f.repo.save('material', { ...a, version: a.version + 1 });
  await expect(f.app.verification(f.task.id, { challengeId: p.result.challengeId, operationId: randomUUID(), code: 'A1B2C3D4' }, signal())).rejects.toMatchObject({ code: 'APPLICATION_REVIEW_STALE' });
  expect(p.clicks()).toBe(0);
});
it('records manual browser success without fabricating an authorization or attempt', async () => {
  const f = create(), { review } = await f.ready();
  f.browser.evidence = success(review.binding.pageUrl);
  expect(await f.app.verifyBrowserSubmission(f.task.id, signal())).toMatchObject({ status: 'SUCCEEDED', source: 'BROWSER_MANUAL' });
  expect(await f.app.verifyBrowserSubmission(f.task.id, signal())).toMatchObject({ status: 'SUCCEEDED' });
  expect(f.repo.attempts()).toHaveLength(0);
  expect(f.repo.list('authorization')).toHaveLength(0);
  expect(f.repo.list('manualSubmission')).toHaveLength(1);
  expect(f.store.list('application')).toHaveLength(1);
  expect(f.service.require('task', f.task.id).status).toBe('COMPLETED');
});
it('finishes waiting work and stales the review card after manual success', async () => {
  const f = create(), { review } = await f.ready();
  f.store.put('workItem', { ...f.service.require('workItem', f.work.id), status: 'WAITING_INPUT' });
  f.browser.evidence = success(review.binding.pageUrl);
  await f.app.verifyBrowserSubmission(f.task.id, signal());
  expect(f.service.require('workItem', f.work.id).status).toBe('SUCCEEDED');
  expect(f.repo.list('card')[0].status).toBe('STALE');
});
it('records manual completion of a waiting automatic attempt exactly once', async () => {
  const f = create(), p = await waiting(f);
  f.browser.evidence = success(p.input.binding.pageUrl);
  expect(await f.app.verifyBrowserSubmission(f.task.id, signal())).toMatchObject({ status: 'SUCCEEDED' });
  expect(await f.app.verifyBrowserSubmission(f.task.id, signal())).toMatchObject({ status: 'SUCCEEDED' });
  expect(f.repo.list('manualSubmission')).toHaveLength(0);
  expect(f.store.list('application')).toHaveLength(1);
  expect(p.clicks()).toBe(0);
});
it('does not record manual success without consistent website confirmation', async () => {
  const f = create(); await f.ready();
  expect(await f.app.verifyBrowserSubmission(f.task.id, signal())).toMatchObject({ status: 'UNKNOWN' });
  expect(f.store.list('application')).toHaveLength(0);
});
