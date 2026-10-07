import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { setup, signal } from './helpers.js';
import { command } from '../fixtures/helpers.js';
import {
  applicationReviewPolicy,
  renewedSubmissionRevalidationSchema,
} from '../../packages/contracts/src/application-form/revalidation.js';
import { submissionRevalidationSchema } from '../../packages/contracts/src/application-form/index.js';

const stores: Array<{ close(): void }> = [];
const create = () => {
  const f = setup('REVALIDATE_UNCHANGED');
  stores.push(f.store);
  return f;
};
afterEach(() => {
  vi.useRealTimers();
  stores.splice(0).forEach((s) => s.close());
});
const advance = (expiresAt: string, offset = 0) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.parse(expiresAt) + offset);
};

describe('one-day review and unchanged-content renewal', () => {
  it('uses exactly 24 hours and does not extend the original authorization on confirmation', async () => {
    const f = create();
    const { input, auth } = await f.authorize();
    const review = f.repo.get('review', input.reviewId)!;
    expect(Date.parse(review.expiresAt) - Date.parse(review.observedAt)).toBe(
      applicationReviewPolicy.validityMs,
    );
    expect(auth.expiresAt).toBe(review.expiresAt);
    expect(f.repo.list('revalidation')).toHaveLength(0);
  });
  it('keeps the ordinary gate before expiry and still obtains a fresh observation', async () => {
    const f = create();
    const { input, auth } = await f.authorize();
    advance(auth.expiresAt, -1);
    await f.run('submit_application_form', input);
    expect(f.browser.clicks).toBe(1);
    expect(f.repo.list('revalidation')).toHaveLength(0);
    expect(f.repo.list('observation').at(-1)?.observationId).not.toBe(
      f.repo.get('review', input.reviewId)?.observationId,
    );
  });
  it.each([0, 1, 10 * applicationReviewPolicy.validityMs])(
    'renews unchanged authorization at expiry + %i without writing or reconfirming',
    async (offset) => {
      const f = create();
      const { input, auth } = await f.authorize();
      const originalReview = f.repo.get('review', input.reviewId)!;
      const material = f.app.material(f.task.id)!;
      const responses = f.store.list('response');
      const cards = f.repo.list('card');
      const fill = vi.spyOn(f.browser, 'fill');
      const upload = vi.spyOn(f.browser, 'upload');
      const files = f.repo.files();
      advance(auth.expiresAt, offset);
      await f.run('submit_application_form', input);
      const receipt = f.repo.list('revalidation')[0];
      expect(receipt).toMatchObject({ reviewId: input.reviewId, authorizationId: auth.id });
      expect(Date.parse(receipt.expiresAt) - Date.parse(receipt.validatedAt)).toBe(
        applicationReviewPolicy.validityMs,
      );
      expect(f.repo.get('authorization', auth.id)).toEqual(auth);
      expect(f.repo.get('review', input.reviewId)).toEqual(originalReview);
      expect(f.app.material(f.task.id)).toEqual(material);
      expect(f.store.list('response')).toEqual(responses);
      expect(f.repo.list('card')).toEqual(cards);
      expect(f.repo.files()).toEqual(files);
      expect(fill).not.toHaveBeenCalled();
      expect(upload).not.toHaveBeenCalled();
      expect(
        f.app.state().reviewValidity.find((v) => v.reviewId === originalReview.id),
      ).toMatchObject({ status: 'RENEWED', effectiveExpiresAt: receipt.expiresAt });
      expect(() => f.repo.save('revalidation', receipt)).toThrow('immutable');
      const fresh = f.repo.list('review').at(-1)!;
      const gate = {
        review: originalReview,
        observation: fresh,
        authorization: auth,
        currentBinding: fresh.binding,
        currentMaterial: fresh.material,
        currentFormSnapshotId: fresh.formSnapshotId,
        now: new Date().toISOString(),
      };
      expect(submissionRevalidationSchema.safeParse(gate).success).toBe(false);
      expect(
        renewedSubmissionRevalidationSchema.safeParse({
          ...gate,
          receipt,
          contentDigest: receipt.contentDigest,
        }).success,
      ).toBe(true);
      expect(
        renewedSubmissionRevalidationSchema.safeParse({
          ...gate,
          receipt: { ...receipt, authorizationId: randomUUID() },
          contentDigest: receipt.contentDigest,
        }).success,
      ).toBe(false);
    },
  );
  it.each(['value', 'constraint', 'file', 'session', 'validation', 'captcha', 'login'] as const)(
    'refuses renewal after %s changes',
    async (change) => {
      const f = create();
      const { input, auth } = await f.authorize();
      advance(auth.expiresAt);
      const control = f.browser.observation.controls[0];
      if (change === 'value') control.value = 'User changed';
      if (change === 'constraint') control.maxLength = 5;
      if (change === 'file') f.browser.observation.controls[1].files[0].sha256 = 'f'.repeat(64);
      if (change === 'session') f.browser.observation.binding.browserSessionId = randomUUID();
      if (change === 'validation') control.validationMessage = 'Website error';
      if (change === 'captcha') f.browser.observation.access = 'CAPTCHA_REQUIRED';
      if (change === 'login') f.browser.observation.access = 'LOGIN_REQUIRED';
      await expect(f.run('submit_application_form', input)).rejects.toThrow();
      expect(f.browser.clicks).toBe(0);
      expect(f.repo.attempts()).toHaveLength(0);
      expect(f.repo.list('revalidation')).toHaveLength(0);
    },
  );
  it('rejects withdrawn evidence without a receipt or click', async () => {
    const f = create();
    const { input, auth } = await f.authorize();
    advance(auth.expiresAt);
    f.store.put('evidence', { ...f.evidence, revoked: true });
    await expect(f.run('submit_application_form', input)).rejects.toThrow();
    expect(f.repo.list('revalidation')).toHaveLength(0);
    expect(f.browser.clicks).toBe(0);
  });
  it('refuses changed evidence text or a missing historical review baseline even if evidence IDs still match', async () => {
    const f = create();
    const { input, auth } = await f.authorize();
    advance(auth.expiresAt);
    f.store.put('evidence', { ...f.evidence, text: 'Changed source statement' });
    await expect(f.run('submit_application_form', input)).rejects.toThrow(
      'APPLICATION_REVIEW_STALE',
    );
    expect(f.browser.clicks).toBe(0);
    expect(f.repo.list('revalidation')).toHaveLength(0);
    const g = create();
    const other = await g.authorize();
    advance(other.auth.expiresAt);
    g.store.db
      .prepare("DELETE FROM application_v2_records WHERE kind='reviewBasis' AND id=?")
      .run(other.input.reviewId);
    await expect(g.run('submit_application_form', other.input)).rejects.toThrow(
      'APPLICATION_REVIEW_STALE',
    );
    expect(g.browser.clicks).toBe(0);
  });
  it('atomically persists only one receipt across identical concurrent submissions and never renews UNKNOWN replay', async () => {
    const f = create();
    const { input, auth } = await f.authorize();
    advance(auth.expiresAt);
    await Promise.all([
      f.run('submit_application_form', input),
      f.run('submit_application_form', input),
    ]);
    expect(f.browser.clicks).toBe(1);
    expect(f.repo.list('revalidation')).toHaveLength(1);
    advance(f.repo.list('revalidation')[0].expiresAt, 1);
    await f.run('submit_application_form', input);
    await f.run('verify_application_submission', {
      binding: input.binding,
      operationId: input.operationId,
    });
    expect(f.browser.clicks).toBe(1);
    expect(f.repo.list('revalidation')).toHaveLength(1);
    await expect(
      f.run('submit_application_form', { ...input, operationId: randomUUID() }),
    ).rejects.toThrow('SUBMISSION_AUTHORIZATION_CONSUMED');
  });
  it('checks evidence again immediately before clicking and leaves consumed interruption UNKNOWN', async () => {
    const f = create();
    const { input, auth } = await f.authorize();
    advance(auth.expiresAt);
    vi.spyOn(f.browser, 'submitPrepared').mockImplementation(async (_token, _signal, before) => {
      f.store.put('evidence', { ...f.evidence, revoked: true });
      before();
      f.browser.clicks++;
    });
    expect(await f.run('submit_application_form', input)).toMatchObject({ status: 'UNKNOWN' });
    expect(f.browser.clicks).toBe(0);
    expect(f.repo.attempts()).toHaveLength(1);
    await f.run('submit_application_form', input);
    expect(f.browser.clicks).toBe(0);
  });
  it('does not renew after abort, lost browser session or a revoked executor', async () => {
    const f = create();
    const { input, auth } = await f.authorize();
    advance(auth.expiresAt);
    vi.spyOn(f.browser, 'observe').mockRejectedValue(new Error('Browser session closed'));
    await expect(f.run('submit_application_form', input)).rejects.toThrow('closed');
    expect(f.repo.list('revalidation')).toHaveLength(0);
    const controller = new AbortController();
    controller.abort();
    await expect(
      f.app.execute(f.work, 'submit_application_form', input, controller.signal),
    ).rejects.toThrow();
    expect(f.browser.clicks).toBe(0);
  });
  it('rejects a material change and an aborted or revoked execution during target preparation', async () => {
    const f = create();
    const { input, auth } = await f.authorize();
    advance(auth.expiresAt);
    const a = f.app.material(f.task.id)!;
    await f.app.command(
      'resume.edit',
      a.id,
      command({ resumeVersion: a.resumeVersion, resumeText: 'Changed' }, a.version),
      signal(),
    );
    await expect(f.run('submit_application_form', input)).rejects.toThrow();
    expect(f.repo.list('revalidation')).toHaveLength(0);
    expect(f.browser.clicks).toBe(0);
    const g = create();
    const authorized = await g.authorize();
    advance(authorized.auth.expiresAt);
    const controller = new AbortController();
    vi.spyOn(g.browser, 'prepareSubmission').mockImplementation(async () => {
      controller.abort(new Error('cancelled'));
      return randomUUID();
    });
    await expect(
      g.app.execute(g.work, 'submit_application_form', authorized.input, controller.signal),
    ).rejects.toThrow('cancelled');
    expect(g.repo.list('revalidation')).toHaveLength(0);
    expect(g.repo.attempts()).toHaveLength(0);
    const h = create();
    const other = await h.authorize();
    advance(other.auth.expiresAt);
    let owns = true;
    vi.spyOn(h.browser, 'prepareSubmission').mockImplementation(async () => {
      owns = false;
      return randomUUID();
    });
    await expect(
      h.app.execute(h.work, 'submit_application_form', other.input, signal(), () => {
        if (!owns) throw new Error('LEASE_REVOKED');
      }),
    ).rejects.toThrow('LEASE_REVOKED');
    expect(h.repo.list('revalidation')).toHaveLength(0);
    expect(h.browser.clicks).toBe(0);
  });
  it('rejects expiration again immediately before clicking and atomically rolls back a failed receipt write', async () => {
    const f = create();
    const { input, auth } = await f.authorize();
    advance(auth.expiresAt);
    vi.spyOn(f.browser, 'submitPrepared').mockImplementation(async (_token, _signal, before) => {
      advance(f.repo.list('revalidation')[0].expiresAt);
      before();
      f.browser.clicks++;
    });
    expect(await f.run('submit_application_form', input)).toMatchObject({ status: 'UNKNOWN' });
    expect(f.browser.clicks).toBe(0);
    const g = create();
    const other = await g.authorize();
    advance(other.auth.expiresAt);
    g.store.db.exec(
      "CREATE TRIGGER fail_receipt BEFORE INSERT ON application_v2_records WHEN NEW.kind='revalidation' BEGIN SELECT RAISE(ABORT, 'Simulated receipt write failure'); END",
    );
    await expect(g.run('submit_application_form', other.input)).rejects.toThrow('write failure');
    expect(g.repo.attempts()).toHaveLength(0);
    expect(g.repo.list('revalidation')).toHaveLength(0);
    expect(g.browser.clicks).toBe(0);
  });
  it('refreshes an unconfirmed expired card without creating authorization or modifying the original review', async () => {
    const f = create();
    const { review } = await f.ready();
    const old = f.repo.list('card')[0];
    advance(review.expiresAt);
    const observe = vi.spyOn(f.browser, 'observe');
    expect(await f.app.refreshExpiredReview(f.work, signal(), () => {})).toBe(true);
    expect(observe).toHaveBeenCalledTimes(1);
    expect(f.repo.get('review', review.id)).toEqual(review);
    expect(f.repo.get('card', old.id)?.status).toBe('STALE');
    const fresh = f.repo.list('card').at(-1)!;
    expect(fresh.status).toBe('OPEN');
    expect(fresh.id).not.toBe(old.id);
    expect(f.repo.list('authorization')).toHaveLength(0);
    expect(() =>
      f.app.respond(
        old.id,
        command({ optionId: 'authorize_submission', confirmed: true }, old.version),
      ),
    ).toThrow();
    expect(
      f.app.respond(
        fresh.id,
        command({ optionId: 'authorize_submission', confirmed: true }, fresh.version),
      ),
    ).toHaveProperty('confirmed', true);
  });
});
