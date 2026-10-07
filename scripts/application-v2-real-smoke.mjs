import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import { createInterface } from 'node:readline/promises';

const url = process.argv[2] ?? 'https://job-boards.greenhouse.io/andurilindustries/jobs/4802146007?gh_jid=4802146007';
if (new URL(url).protocol !== 'https:' || new URL(url).username || new URL(url).password ||
    !['boards.greenhouse.io', 'job-boards.greenhouse.io'].includes(new URL(url).hostname))
  throw new Error('Expected hosted Greenhouse job');
const submit = process.argv.includes('--submit');
const interactive = process.argv.includes('--interactive');
const conversation = process.argv.includes('--conversation');
if (submit && !interactive) throw new Error('--submit requires --interactive');
if (conversation && !submit) throw new Error('--conversation requires --submit');
const testEmail = process.env.PAOCHI_REAL_TEST_EMAIL || 'mock-acceptance@example.invalid';
const temporary = await mkdtemp(join(tmpdir(), 'paochi-real-v2-'));
const output = resolve('artifacts/application-v2/real-greenhouse', new Date().toISOString().replace(/[:.]/g, '-'));
const reportPath = join(output, 'report.json');
const pdfPath = resolve('artifacts/application-v2/mork.pdf');
await mkdir(output, { recursive: true });
const progress = { requestedUrl: url, submitRequested: submit, stages: [], network: [], responses: [], authorized: false, submissionToolsCalled: false };
const terminal = interactive ? createInterface({ input: process.stdin, output: process.stdout }) : undefined;
const persist = () => writeFile(reportPath, JSON.stringify(progress, null, 2));
const resumeText = 'MOCK ACCEPTANCE TEST\nFICTIONAL TEST APPLICATION - NOT A REAL CANDIDATE\n\n' +
  'Name: Mock Acceptance Test\nEmail: mock-acceptance@example.invalid\n\n' +
  'Purpose\nSynthetic resume for browser adapter, PDF upload, review and submission verification. Please disregard this test application.\n\n' +
  'Synthetic skills\nTypeScript, SQLite, browser automation and integration testing.\n' +
  'No employment history, degree, citizenship, clearance or work authorization is claimed.\n';
const original = chromium.launchPersistentContext.bind(chromium);
let context;
chromium.launchPersistentContext = async (path, options) => {
  context = await original(path, options);
  context.on('request', request => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method()))
      progress.network.push({ method: request.method(), url: request.url(), at: new Date().toISOString() });
  });
  context.on('response', response => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(response.request().method()))
      progress.responses.push({ method: response.request().method(), url: response.url(), status: response.status(), at: new Date().toISOString() });
  });
  return context;
};
process.env.PAOCHI_SERVER_IMPORT = '1';
process.env.DATA_DIR = temporary;
process.env.PORT = conversation ? '4321' : '0';
if (conversation) process.env.ALLOWED_ORIGINS = 'http://127.0.0.1:4321,http://localhost:4321';
process.env.SOURCE_ENABLED = '0';
process.env.MODEL_API_KEY = '';
process.env.MODEL_NAME = '';
process.env.APPLICATION_ALLOWED_HOSTS = '';
const require = createRequire(import.meta.url);
const { startServer } = require('../dist/server.cjs');
let instance;
let taskId;
let work;
let calls = 0;
async function stage(name, action) {
  const entry = { name, startedAt: new Date().toISOString(), status: 'RUNNING' };
  progress.stages.push(entry);
  await persist();
  try {
    const result = await action();
    Object.assign(entry, { status: 'PASSED', result, finishedAt: new Date().toISOString() });
    await persist();
    console.log(JSON.stringify({ stage: name, status: entry.status }));
    return result;
  } catch (error) {
    Object.assign(entry, { status: 'FAILED', code: error.code ?? 'SMOKE_FAILED', message: error.message });
    await persist();
    throw error;
  }
}
const run = (_work, name, input, signal) => stage(name, () => instance.tools.execute(work, `real-${++calls}`, name, input, signal));
async function exportPdf(signal) {
  const a = instance.application.material(taskId);
  const exported = await instance.application.command('resume.export', a.id, {
    operationId: randomUUID(), expectedVersion: a.version, input: { resumeVersion: a.resumeVersion, format: 'PDF' },
  }, signal);
  const stored = instance.application.repository.file(exported.fileId);
  const file = { ...exported, fileId: randomUUID(), fileName: 'mork.pdf' };
  instance.application.repository.saveFile(file, stored.bytes);
  await writeFile(pdfPath, stored.bytes);
  progress.pdf = { path: pdfPath, file, sha256: stored.sha256 };
  return file;
}
async function takeover(raw, signal) {
  progress.unsupportedRequired = raw.controls.filter(c => c.required && c.type === 'UNSUPPORTED')
    .map(c => ({ label: c.label, controlType: c.controlType, observedChoices: c.choices.length }));
  await persist();
  if (progress.unsupportedRequired.length)
    throw Object.assign(new Error('必填控件不在当前契约和驱动支持范围内，人工接管不能使自动审阅 READY'),
      { code: 'FORM_FIELD_UNSUPPORTED' });
  if (raw.access === 'AVAILABLE') return raw;
  progress.observation = raw;
  await persist();
  const page = context.pages().find(p => p.url().includes('/jobs/'));
  await page?.screenshot({ path: join(output, 'takeover.png'), fullPage: true });
  if (!terminal) throw Object.assign(new Error('网页需要人工接管'), { code: 'BROWSER_TAKEOVER_REQUIRED' });
  work = instance.service.store.put('workItem', { ...instance.service.require('workItem', work.id), status: 'WAITING_INPUT', generation: work.generation + 1, leaseUntil: undefined });
  console.log(JSON.stringify({ waitingFor: 'TAKEOVER', access: raw.access, issues: raw.issues, reportPath }));
  const response = await terminal.question('人工处理页面后输入 RESUME；输入 STOP 保存报告并退出：');
  if (response.trim() !== 'RESUME') throw Object.assign(new Error('人工接管未完成'), { code: 'BROWSER_TAKEOVER_REQUIRED' });
  work = instance.service.store.put('workItem', { ...work, status: 'RUNNING', generation: work.generation + 1 });
  await run(work, 'read_application_form', { binding: raw.binding }, signal);
  const fresh = instance.application.contextData(taskId).observation;
  progress.observation = fresh;
  await persist();
  if (fresh.access !== 'AVAILABLE') throw Object.assign(new Error('接管后页面仍不可操作'), { code: 'BROWSER_TAKEOVER_REQUIRED' });
  return fresh;
}
try {
  instance = await startServer();
  const signal = new AbortController().signal;
  const job = instance.service.upsertJob({
    title: '真实 Greenhouse 页面验收',
    company: new URL(url).pathname.split('/')[1],
    text: resumeText,
    url,
    sourceId: 'manual',
    sourceKey: randomUUID(),
  });
  const opportunity = instance.service.store.put('opportunity', {
    id: randomUUID(),
    version: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    jobId: job.id,
    jobVersion: job.version,
    profileVersion: instance.service.profile().version,
    assessment: {
      value: 'MEDIUM',
      summary: '验收',
      reasons: [],
      gaps: [],
      unknowns: [],
      evidenceIds: [],
    },
    interest: 'UNKNOWN',
    handling: 'NEW',
  });
  const task = instance.service.prepare(opportunity);
  taskId = task.id;
  const queued = instance.service.store.list('workItem').find((w) => w.subject.id === task.id);
  work = instance.service.store.put('workItem', { ...queued, status: 'RUNNING', generation: queued.generation + 1 });
  const initial = instance.application.material(taskId);
  const evidence = instance.service.store.put('evidence', {
    id: randomUUID(), version: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    source: 'PROFILE_TEXT', text: resumeText, scope: 'SUBJECT', subjectId: taskId, revoked: false,
  });
  await run(work, 'save_resume_draft', { taskId, taskVersion: instance.service.require('task', taskId).version,
    artifactId: initial.id, artifactVersion: initial.version, resumeVersion: initial.resumeVersion,
    resumeText, evidenceIds: [evidence.id], missing: [] }, signal);
  await stage('export_pdf', () => exportPdf(signal));
  await run(
    work,
    'open_application_form',
    { taskId: task.id, jobId: job.id },
    signal,
  );
  const page = context.pages().find((p) => p.url().includes('/jobs/'));
  // Wait for a real control, then observe through the registered tool.
  await page.locator('input:not([type=hidden])').first().waitFor({ timeout: 30000 });
  let raw = instance.application.contextData(task.id).observation;
  await run(
    work,
    'read_application_form',
    { binding: raw.binding },
    signal,
  );
  raw = instance.application.contextData(task.id).observation;
  progress.observation = raw;
  await persist();
  await page.screenshot({ path: join(output, 'observed.png'), fullPage: true });
  raw = await takeover(raw, signal);
  const inputContext = () => {
    const material = instance.application.material(task.id);
    return {
      taskId: task.id,
      taskVersion: instance.service.require('task', task.id).version,
      artifactId: material.id,
      artifactVersion: material.version,
    };
  };
  await run(
    work,
    'define_form_fields',
    {
      ...inputContext(),
      formSnapshotId: raw.id,
      fields: raw.controls
        .filter((c) => ['TEXT', 'URL', 'CHOICE'].includes(c.type))
        .map((c) => ({
          id: c.id,
          label: c.label,
          required: c.required,
          category: c.type === 'CHOICE' ? 'PREFERENCE' : 'FACT',
          type: c.type,
          choices: c.choices,
          ...(c.numeric === undefined ? {} : { numeric: c.numeric }),
          ...(c.maxLength === undefined ? {} : { maxLength: Math.min(c.maxLength, 10000) }),
        })),
    },
    signal,
  );
  let material = instance.application.material(task.id);
  await run(
    work,
    'save_resume_draft',
    {
      ...inputContext(),
      resumeVersion: material.resumeVersion,
      resumeText,
      evidenceIds: [evidence.id],
      missing: [],
    },
    signal,
  );
  material = instance.application.material(task.id);
  const selected = material.formFields.filter((f) => f.required || /^(First Name|Last Name|Email)/i.test(f.label));
  const answerFor = f => {
    if (/^email/i.test(f.label)) return testEmail;
    if (/^first name/i.test(f.label)) return 'Mock';
    if (/^last name/i.test(f.label)) return 'Acceptance Test';
    if (/^phone/i.test(f.label)) return '(202) 555-0100'; // Reserved NANP fictional number in the observed site's format.
    if (f.numeric && /end date year/i.test(f.label)) return '2026';
    if (f.type === 'CHOICE') {
      const fixtureChoices = [
        [/^country/i, /^United States \+1$/],
        [/^school/i, /^Aalborg University$/],
        [/^degree/i, /^Other$/],
        [/^discipline/i, /^Computer Science$/],
        [/^end date month/i, /^January$/],
        [/top location preference/i, /^Fort Collins, CO$/],
        [/how did you hear/i, /^Anduril Website$/],
      ];
      const choice = fixtureChoices.find(([label]) => label.test(f.label));
      if (choice) {
        const answer = f.choices.find(c => choice[1].test(c));
        if (answer) return answer;
        throw Object.assign(new Error(`测试答案不在实际选项中：${f.label}`), { code: 'TEST_ANSWER_REQUIRED' });
      }
      const answer = f.choices.find(c => /^(no|none|not applicable|n\/a|i do not|decline|prefer not)/i.test(c));
      if (answer) return answer;
      throw Object.assign(new Error(`需要明确测试答案：${f.label}`), { code: 'TEST_ANSWER_REQUIRED' });
    }
    if (/phone|salary|citizen|address|location|graduat|university|degree|date|year/i.test(f.label))
      throw Object.assign(new Error(`不能猜测字段：${f.label}`), { code: 'TEST_ANSWER_REQUIRED' });
    return f.type === 'URL' ? 'https://example.invalid/mock-acceptance' : 'FICTIONAL TEST APPLICATION - please disregard.';
  };
  const testAnswers = selected.map(f => ({ fieldId: f.id, fieldVersion: f.version, answer: answerFor(f), evidenceIds: [evidence.id] }));
  instance.service.store.put('evidence', { ...evidence,
    text: resumeText + '\nSynthetic form test values, not facts about the user:\n' +
      JSON.stringify(selected.map((f, i) => ({ label: f.label, answer: testAnswers[i].answer }))),
  });
  progress.syntheticAnswers = selected.map((f, i) => ({ label: f.label, answer: testAnswers[i].answer }));
  await persist();
  await run(
    work,
    'save_form_answers',
    {
      ...inputContext(),
      answers: testAnswers,
    },
    signal,
  );
  material = instance.application.material(task.id);
  const file = await stage('export_current_pdf', () => exportPdf(signal));
  const materialBinding = {
    artifactId: material.id,
    artifactVersion: material.version,
    resumeVersion: material.resumeVersion,
  };
  await run(
    work,
    'read_application_form',
    { binding: raw.binding },
    signal,
  );
  raw = instance.application.contextData(task.id).observation;
  raw = await takeover(raw, signal);
  const attachment = raw.controls.find((c) => c.type === 'FILE' && /resume|cv/i.test(c.label));
  const filled = { binding: raw.binding, formSnapshotId: raw.id, fields: [], attachments: [] };
  progress.fill = filled;
  // Verify attachment completion first, then keep checking its bytes throughout field filling.
  if (!attachment) throw Object.assign(new Error('未识别到简历上传控件'), { code: 'ATTACHMENT_UPLOAD_FAILED' });
  const uploaded = await run(work, 'fill_application_form', { binding: raw.binding, formSnapshotId: raw.id,
    material: materialBinding, fields: [], attachments: [{ attachmentId: attachment.id,
      fieldRef: attachment.fieldRef, file }] }, signal);
  Object.assign(filled, { binding: uploaded.binding, formSnapshotId: uploaded.formSnapshotId });
  filled.attachments.push(...uploaded.attachments);
  await persist();
  if (uploaded.attachments[0]?.status !== 'UPLOADED') throw Object.assign(new Error('简历上传回读失败'),
    { code: uploaded.attachments[0]?.code ?? 'ATTACHMENT_UPLOAD_FAILED' });
  // Bound each tool call separately; a large live form must not exceed one batch's timeout.
  for (const f of material.formFields.filter(f => selected.some(s => s.id === f.id))) {
    raw = instance.application.contextData(taskId).observation;
    const control = raw.controls.find(c => c.id === f.id);
    if (!control) throw Object.assign(new Error(`字段已替换：${f.label}`), { code: 'FORM_REFERENCE_STALE' });
    const result = await run(work, 'fill_application_form', { binding: raw.binding, formSnapshotId: raw.id,
      material: materialBinding, fields: [{ fieldId: f.id, fieldRef: control.fieldRef,
        fieldVersion: f.version, answer: f.answer, evidenceIds: f.evidenceIds }], attachments: [] }, signal);
    Object.assign(filled, { binding: result.binding, formSnapshotId: result.formSnapshotId });
    filled.fields.push(...result.fields);
    await persist();
    if (result.fields[0]?.status !== 'FILLED' || result.fields[0].readback !== f.answer) throw Object.assign(new Error(`字段回读失败：${f.label}`),
      { code: result.fields[0]?.code ?? 'FORM_VALIDATION_FAILED' });
  }
  raw = instance.application.contextData(taskId).observation;
  const review = await run(
    work,
    'review_application_form',
    { binding: filled.binding, formSnapshotId: filled.formSnapshotId, material: materialBinding },
    signal,
  );
  progress.review = review;
  await persist();
  await page.screenshot({ path: join(output, 'review.png'), fullPage: true });
  if (review.status !== 'READY') throw Object.assign(new Error(`实际审阅为 ${review.status}`), { code: 'APPLICATION_NOT_READY' });
  if (submit) {
    const card = instance.application.repository.list('card').filter(c => c.subject.id === taskId && c.status === 'OPEN').at(-1);
    work = instance.service.store.put('workItem', { ...instance.service.require('workItem', work.id), status: 'WAITING_INPUT' });
    console.log(JSON.stringify({ waitingFor: 'REVIEW_CONFIRMATION', reviewId: review.id, reportPath, pdfPath, review }));
    const confirmation = await terminal.question(`审阅后授权本次真实提交请输入 CONFIRM ${review.id}；其他输入取消：`);
    if (confirmation.trim() !== `CONFIRM ${review.id}`) throw Object.assign(new Error('未收到专用确认'), { code: 'CONFIRMATION_REQUIRED' });
    const authorization = await stage('authorize_submission', () => instance.application.respond(card.id, {
      operationId: randomUUID(), expectedVersion: card.version, input: { optionId: 'authorize_submission', confirmed: true },
    }));
    progress.authorized = true;
    work = instance.service.store.put('workItem', { ...instance.service.require('workItem', work.id), status: 'RUNNING' });
    const operationId = randomUUID();
    progress.submissionToolsCalled = true;
    await persist();
    progress.submission = await run(work, 'submit_application_form', { binding: review.binding,
      formSnapshotId: review.formSnapshotId, material: review.material, operationId,
      reviewId: review.id, authorizationId: authorization.id }, signal);
    progress.submissionPage = { url: page.url(), text: (await page.locator('body').innerText()).slice(0, 24000) };
    await persist();
    await page.screenshot({ path: join(output, 'submission-result.png'), fullPage: true });
    progress.verification = await run(work, 'verify_application_submission', { binding: review.binding, operationId }, signal);
    if (['WAITING_VERIFICATION', 'UNKNOWN'].includes(progress.verification.status))
      work = instance.service.store.put('workItem', { ...instance.service.require('workItem', work.id), status: 'WAITING_INPUT' });
    if (conversation && progress.verification.status === 'WAITING_VERIFICATION') {
      const address = instance.server.address();
      progress.conversationUrl = `http://127.0.0.1:${address.port}`;
      await persist();
      console.log(JSON.stringify({ waitingFor: 'CONVERSATION_VERIFICATION', url: progress.conversationUrl, taskId, reportPath }));
      // The product conversation calls the authenticated verification endpoint.
      // Observe saved results here; do not race the UI's browser requests.
      while (progress.verification.status === 'WAITING_VERIFICATION') {
        await new Promise(resolve => setTimeout(resolve, 1000));
        progress.verification = instance.application.repository.attempt(operationId).result;
      }
      await persist();
    }
    if (progress.verification.status === 'UNKNOWN') {
      console.log(JSON.stringify({ waitingFor: 'VERIFY_ONLY', result: progress.verification, reportPath }));
      const again = await terminal.question('结果未知。人工核对页面后输入 VERIFY 只核实；其他输入结束（不会再次点击提交）：');
      if (again.trim() === 'VERIFY')
        progress.verification = await run(work, 'verify_application_submission', { binding: review.binding, operationId }, signal);
    }
    if (!conversation || progress.verification.status === 'SUCCEEDED')
      await page.screenshot({ path: join(output, 'submission-result.png'), fullPage: true });
    if (progress.verification.status !== 'SUCCEEDED') process.exitCode = 1;
  }
  const report = {
    checkedAt: new Date().toISOString(),
    requestedUrl: url,
    actualUrl: raw.binding.pageUrl,
    access: raw.access,
    controls: raw.controls.map((c) => ({
      label: c.label,
      type: c.type,
      controlType: c.controlType,
      required: c.required,
      choices: c.choices.length,
    })),
    issues: raw.issues,
    authorized: progress.authorized,
    submissionToolsCalled: progress.submissionToolsCalled,
    fill: filled.fields.map((f) => ({ status: f.status, code: f.code, readback: f.readback })),
    upload: filled.attachments.map((f) => ({
      status: f.status,
      code: f.code,
      observedFileName: f.observedFileName,
    })),
    review: {
      status: review.status,
      issues: review.issues,
      fields: review.fields.map((f) => ({
        label: f.label,
        required: f.required,
        status: f.status,
      })),
    },
  };
  await mkdir(dirname(reportPath), { recursive: true });
  Object.assign(progress, report, { status: submit ? progress.verification.status : 'READY_NOT_SUBMITTED' });
  await persist();
  console.log(
    JSON.stringify({
      reportPath,
      access: report.access,
      controls: report.controls.length,
      unsupported: report.controls.filter((c) => c.type === 'UNSUPPORTED').length,
      issues: report.issues,
      submissionToolsCalled: progress.submissionToolsCalled,
    }),
  );
} catch (error) {
  const raw = taskId && instance?.application.contextData(taskId).observation;
  const report = {
    checkedAt: new Date().toISOString(),
    requestedUrl: url,
    code: error.code || 'SMOKE_FAILED',
    message: error.message,
    access: raw?.access,
    issues: raw?.issues,
    controls: raw?.controls.map((c) => ({
      label: c.label,
      type: c.type,
      required: c.required,
      choices: c.choices.length,
    })),
    authorized: progress.authorized,
    submissionToolsCalled: progress.submissionToolsCalled,
  };
  await mkdir(dirname(reportPath), { recursive: true });
  Object.assign(progress, report, { status: 'BLOCKED', observation: raw });
  if (!conversation || !progress.submissionToolsCalled)
    await context?.pages().find(p => p.url().includes('/jobs/'))?.screenshot({ path: join(output, 'blocked.png'), fullPage: true }).catch(() => {});
  await persist();
  console.log(JSON.stringify(report));
  process.exitCode = 1;
} finally {
  if (instance && progress.submissionToolsCalled) {
    progress.submissionDatabase = join(output, 'submission.sqlite');
    await instance.service.store.backup(progress.submissionDatabase);
  }
  if (instance) progress.records = { authorizations: instance.application.repository.list('authorization').length,
    attempts: instance.application.repository.attempts().length, applications: instance.service.store.list('application').length };
  progress.finishedAt = new Date().toISOString();
  await persist();
  terminal?.close();
  await instance?.close();
  chromium.launchPersistentContext = original;
  if (
    dirname(resolve(temporary)) !== resolve(tmpdir()) ||
    !basename(temporary).startsWith('paochi-real-v2-')
  )
    throw new Error('Unsafe temporary root');
  await rm(temporary, { recursive: true, force: true });
}
