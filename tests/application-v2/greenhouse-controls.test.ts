import { expect, it } from 'vitest';
import { setup } from './helpers.js';

it('requires the actual numeric definition and invalidates the review when its constraints change', async () => {
  const f = setup();
  try {
    await f.run('open_application_form', { taskId: f.task.id, jobId: f.job.id });
    const control = f.browser.observation.controls[0];
    control.label = 'Year';
    control.numeric = { min: 2000, max: 2030, step: 1 };
    await f.run('read_application_form', { binding: f.browser.observation.binding });
    const definition = { id: control.id, label: control.label, required: true,
      category: 'FACT', type: 'TEXT', choices: [] };
    await expect(f.run('define_form_fields', { ...f.context(), formSnapshotId: f.browser.observation.id,
      fields: [definition] })).rejects.toMatchObject({ code: 'FORM_REFERENCE_STALE' });
    await f.run('define_form_fields', { ...f.context(), formSnapshotId: f.browser.observation.id,
      fields: [{ ...definition, numeric: control.numeric }] });
    const field = f.app.material(f.task.id)!.formFields[0];
    await f.run('save_form_answers', { ...f.context(), answers: [{ fieldId: field.id,
      fieldVersion: field.version, answer: '2026', evidenceIds: [f.evidence.id] }] });
    await f.run('save_resume_draft', { ...f.context(), resumeVersion: f.app.material(f.task.id)!.resumeVersion,
      resumeText: 'Synthetic resume', evidenceIds: [f.evidence.id], missing: [] });
    control.value = '2026';
    control.numeric = { min: 2000, max: 2025, step: 1 };
    await f.run('read_application_form', { binding: f.browser.observation.binding });
    const a = f.app.material(f.task.id)!;
    const review = await f.run('review_application_form', { binding: f.browser.observation.binding,
      formSnapshotId: f.browser.observation.id, material: { artifactId: a.id, artifactVersion: a.version,
        resumeVersion: a.resumeVersion } }) as { status: string; fields: Array<{ status: string }> };
    expect(review.status).toBe('BLOCKED');
    expect(review.fields[0].status).toBe('UNSUPPORTED');
  } finally { f.store.close(); }
});
