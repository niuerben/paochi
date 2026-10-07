import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join, resolve, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const executable = resolve(process.argv[2] ?? 'release/win-unpacked/泡池求职 Agent.exe');
const archive = join(executable, '..', 'resources', 'app.asar');
const temporary = await mkdtemp(join(tmpdir(), 'paochi-packaged-browser-'));
let submissions = 0;
const server = createServer(
  {
    key: await readFile(
      fileURLToPath(new URL('../tests/browser/fixtures/localhost-key.pem', import.meta.url)),
    ),
    cert: await readFile(
      fileURLToPath(new URL('../tests/browser/fixtures/localhost-cert.pem', import.meta.url)),
    ),
  },
  (request, response) => {
    if (request.method !== 'GET') submissions++;
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.end(
      '<form method="post"><label>Name<input name="name"></label><button>Submit</button></form>',
    );
  },
);
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const fixture = `https://localhost:${server.address().port}/`;
const probe = join(temporary, 'probe.cjs');
await writeFile(
  probe,
  `
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { randomUUID } = require('node:crypto');
const packaged = createRequire(process.argv[2] + '/package.json');
const { chromium } = packaged('playwright-core');
const { PDFDocument } = packaged('pdf-lib');
const original = chromium.launchPersistentContext.bind(chromium);
let launches = 0;
// Local self-signed fixture only. Production options keep certificate verification enabled.
chromium.launchPersistentContext = async (directory, options) => {
  launches++;
  assert.equal(options.channel, 'chrome');
  assert.equal(options.headless, false);
  assert.equal(options.chromiumSandbox, true);
  return original(directory, { ...options, ignoreHTTPSErrors: true });
};
const { startServer } = packaged('./dist/server.cjs');
(async () => {
  const instance = await startServer();
  try {
    assert.equal(launches, 0);
    const signal = new AbortController().signal;
    const observation = await instance.browser.open({ taskId: randomUUID(), jobId: randomUUID(),
      pageUrl: process.argv[3], allowedHosts: ['localhost'] }, signal);
    assert.equal(observation.access, 'AVAILABLE');
    const control = observation.controls.find((item) => item.label === 'Name');
    const result = await instance.browser.fill({ binding: observation.binding, formSnapshotId: observation.id,
      fields: [{ fieldRef: control.fieldRef, expectedValue: '', answer: ' Packaged Chrome ' }] }, signal);
    assert.equal(result.results[0].status, 'FILLED');
    assert.equal(result.results[0].readback, ' Packaged Chrome ');
    assert.equal(launches, 1);
    await instance.browser.closeSession(observation.binding.browserSessionId, signal);
    const record = () => ({ id: randomUUID(), version: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    const job = instance.service.upsertJob({ title: 'Packaged v2 acceptance', company: 'Fixture', text: 'Acceptance only', url: process.argv[3], sourceId: 'manual', sourceKey: randomUUID() });
    const opportunity = instance.service.store.put('opportunity', { ...record(), jobId: job.id, jobVersion: job.version, profileVersion: instance.service.profile().version,
      assessment: { value: 'MEDIUM', summary: 'Fixture', reasons: [], gaps: [], unknowns: [], evidenceIds: [] }, interest: 'UNKNOWN', handling: 'NEW' });
    const task = instance.service.prepare(opportunity);
    const work = instance.service.store.list('workItem').find(w => w.subject.id === task.id);
    const names = instance.tools.definitions(work).map(t => t.name);
    for (const name of ['open_application_form', 'read_application_form', 'fill_application_form', 'review_application_form', 'submit_application_form', 'verify_application_submission']) assert(names.includes(name));
    let material = instance.application.material(task.id);
    const resume = 'Packaged resume 中文正文';
    await instance.application.command('resume.edit', material.id, { operationId: randomUUID(), expectedVersion: material.version, input: { resumeVersion: material.resumeVersion, resumeText: resume } }, signal);
    material = instance.application.material(task.id);
    const pdf = await instance.application.command('resume.export', material.id, { operationId: randomUUID(), expectedVersion: material.version, input: { resumeVersion: material.resumeVersion, format: 'PDF' } }, signal);
    assert((await PDFDocument.load(instance.application.repository.file(pdf.fileId).bytes)).getPageCount() > 0);
    const txt = await instance.application.command('resume.export', material.id, { operationId: randomUUID(), expectedVersion: material.version, input: { resumeVersion: material.resumeVersion, format: 'TXT' } }, signal);
    assert.equal(new TextDecoder().decode(instance.application.repository.file(txt.fileId).bytes), resume);
    console.log(JSON.stringify({ packagedModule: packaged.resolve('playwright-core'), lazyLaunch: true,
      chrome: true, fillReadback: true, sixV2Tools: true, packagedPdfModule: packaged.resolve('pdf-lib'), pdf: true, txt: true }));
  } finally { await instance.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
`,
);
try {
  await new Promise((done, reject) => {
    const child = spawn(executable, [probe, archive, fixture], {
      cwd: temporary,
      windowsHide: true,
      stdio: 'inherit',
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        PAOCHI_SERVER_IMPORT: '1',
        DATA_DIR: join(temporary, 'data'),
        PORT: '0',
        HOST: '127.0.0.1',
        SOURCE_ENABLED: '0',
        MODEL_API_KEY: '',
        MODEL_NAME: '',
        MODEL_BASE_URL: '',
      },
    });
    child.once('error', reject);
    child.once('exit', (code) =>
      code === 0 ? done() : reject(new Error(`Packaged probe exited ${code}`)),
    );
  });
  if (submissions) throw new Error('Fixture received an unexpected submission');
  console.log(JSON.stringify({ submissions, result: 'PASS' }));
} finally {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  // Only delete the mkdtemp-created absolute directory, never an installed app or existing data.
  if (
    dirname(resolve(temporary)) !== resolve(tmpdir()) ||
    !basename(temporary).startsWith('paochi-packaged-browser-')
  )
    throw new Error('Refusing to remove a directory outside the smoke test temp root');
  await rm(temporary, { recursive: true, force: true });
}
