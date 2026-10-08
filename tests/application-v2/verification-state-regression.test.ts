import { afterEach, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { setup, signal } from './helpers.js';
import { DomainError } from '../../packages/domain/src/common.js';
import type { BrowserPort } from '../../packages/application/src/ports/browser.js';

const stores: Array<{ close(): void }> = [];
afterEach(() => stores.splice(0).forEach(store => store.close()));
async function waiting() {
  const f = setup(); stores.push(f.store);
  const { input } = await f.authorize();
  let challengeId = randomUUID();
  Object.assign(f.browser, { verificationChallenge: async () => ({ id: challengeId }) });
  await f.run('submit_application_form', input);
  return { ...f, input, challengeId, changeChallenge: () => challengeId = randomUUID(),
    request: () => ({ challengeId, operationId: randomUUID(), code: 'A1B2C3D4' }) };
}
it('restores WAITING after a pre-click timeout and permits one successful retry without persisting the code', async () => {
  const f = await waiting();
  let clicks = 0, timeout = true;
  const continueVerification: BrowserPort['continueVerification'] = async (_request, _signal, beforeClick) => {
    if (timeout) throw new DomainError('VERIFICATION_INTERRUPTED', 'provider detail A1B2C3D4');
    beforeClick(); clicks++;
    f.browser.evidence = [{ kind: 'CONFIRMATION_PAGE', pageUrl: f.input.binding.pageUrl,
      observedAt: new Date().toISOString(), text: 'Thank you for applying' }];
  };
  Object.assign(f.browser, { continueVerification });
  const request = f.request();
  await expect(f.app.verification(f.task.id, request, signal())).rejects.toMatchObject({
    code: 'VERIFICATION_INTERRUPTED', message: '网站尚未允许提交，本次未点击，请检查页面后重试',
  });
  expect(request.code).toBe('');
  expect(clicks).toBe(0);
  expect(f.repo.get('verification', f.challengeId)?.phase).toBe('WAITING');
  expect(f.repo.attempt(f.input.operationId)?.result?.status).toBe('WAITING_VERIFICATION');
  timeout = false;
  expect(await f.app.verification(f.task.id, f.request(), signal())).toMatchObject({ status: 'SUCCEEDED' });
  expect(await f.app.verification(f.task.id, f.request(), signal())).toMatchObject({ status: 'SUCCEEDED' });
  expect(clicks).toBe(1);
  expect(f.store.list('application')).toHaveLength(1);
  expect(JSON.stringify(f.app.state()) + JSON.stringify(f.store.db.prepare('SELECT * FROM operations').all()) +
    JSON.stringify(f.store.db.prepare('SELECT data FROM events').all())).not.toContain('A1B2C3D4');
});
it.each(['APPLICATION_REVIEW_STALE', 'VERIFICATION_CHALLENGE_STALE', 'BROWSER_SESSION_CLOSED'])(
  'finishes a pre-click %s without leaving a claimed verification', async code => {
    const f = await waiting();
    Object.assign(f.browser, { continueVerification: async () => { throw new DomainError(code, 'stale'); } });
    await expect(f.app.verification(f.task.id, f.request(), signal())).rejects.toMatchObject({ code });
    expect(f.repo.get('verification', f.challengeId)?.phase).toBe('FINISHED');
    expect(f.repo.attempt(f.input.operationId)?.result).toMatchObject({ status: 'UNKNOWN',
      reason: '本次验证码未点击提交，申请内容、挑战或会话已变化，请重新核对' });
    expect(f.browser.clicks).toBe(1); // Only the original application submit.
  });
it('finishes changed material before browser execution and clears the request code', async () => {
  const f = await waiting(), material = f.app.material(f.task.id)!;
  f.repo.save('material', { ...material, version: material.version + 1 });
  let calls = 0;
  Object.assign(f.browser, { continueVerification: async () => { calls++; } });
  const request = f.request();
  await expect(f.app.verification(f.task.id, request, signal())).rejects.toMatchObject({ code: 'APPLICATION_REVIEW_STALE' });
  expect(calls).toBe(0);
  expect(request.code).toBe('');
  expect(f.repo.get('verification', f.challengeId)?.phase).toBe('FINISHED');
});
it('creates a fresh challenge after website rejection and succeeds on a new request', async () => {
  const f = await waiting();
  let clicks = 0;
  const continueVerification: BrowserPort['continueVerification'] = async (_request, _signal, beforeClick) => {
    beforeClick(); clicks++;
    if (clicks === 1) { f.changeChallenge(); throw new DomainError('VERIFICATION_REJECTED', 'retry'); }
    f.browser.evidence = [{ kind: 'CONFIRMATION_PAGE', pageUrl: f.input.binding.pageUrl,
      observedAt: new Date().toISOString(), text: 'Thank you for applying' }];
  };
  Object.assign(f.browser, { continueVerification });
  const rejected = await f.app.verification(f.task.id, f.request(), signal());
  expect(rejected).toMatchObject({ status: 'WAITING_VERIFICATION' });
  expect(f.repo.get('verification', f.challengeId)?.phase).toBe('FINISHED');
  expect(await f.app.verification(f.task.id, f.request(), signal())).toMatchObject({ status: 'SUCCEEDED' });
  expect(clicks).toBe(2);
});
it('keeps a post-click timeout UNKNOWN and never clicks again on replay or a new request', async () => {
  const f = await waiting();
  let clicks = 0;
  const continueVerification: BrowserPort['continueVerification'] = async (_request, _signal, beforeClick) => {
    beforeClick(); clicks++; throw new DomainError('VERIFICATION_INTERRUPTED', 'timeout');
  };
  Object.assign(f.browser, { continueVerification });
  const request = f.request();
  expect(await f.app.verification(f.task.id, request, signal())).toMatchObject({ status: 'UNKNOWN',
    reason: '已尝试提交，结果待核实，请核实网站结果' });
  expect(f.repo.get('verification', f.challengeId)?.phase).toBe('UNKNOWN');
  expect(await f.app.verification(f.task.id, { ...request, code: 'A1B2C3D4' }, signal())).toMatchObject({ status: 'UNKNOWN' });
  expect(await f.app.verification(f.task.id, f.request(), signal())).toMatchObject({ status: 'UNKNOWN' });
  expect(clicks).toBe(1);
  expect(f.store.list('application')).toHaveLength(0);
});
