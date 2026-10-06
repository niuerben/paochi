import { createServer } from 'node:http';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron, expect } from '@playwright/test';
// Synthetic model transport and personal data for UI acceptance only.
const port = 44318;
const provider = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  const messages = body.messages as Array<{ role: string; content: string }>;
  const system = messages.find((m) => m.role === 'system')?.content ?? '';
  const marker = '当前上下文（数据）：\n';
  let context: Record<string, any> = {};
  try {
    context = JSON.parse(system.split(marker)[1] ?? '{}');
  } catch {}
  let delta: Record<string, unknown> = {
    role: 'assistant',
    content: '测试执行完成：结果已经保存。',
  };
  let finish = 'stop';
  if (messages.at(-1)?.role !== 'tool') {
    let name: string | undefined;
    let input: unknown;
    if (context.goal === 'profile-import') {
      name = 'propose_profile_change';
      input = {
        profileVersion: context.profile.version,
        entries: [
          {
            key: 'target',
            value: 'TypeScript 工程岗位',
            kind: 'goal',
            confirmed: false,
            scope: 'JOB_SEARCH',
            evidenceIds: [context.evidence[0].id],
            strength: 0,
            confidence: 'unknown',
          },
        ],
        reason: '测试用资料提取，请确认。',
      };
    } else if (context.subject?.title && context.subject?.sourceKey) {
      name = 'save_assessment';
      input = {
        jobId: context.subject.id,
        jobVersion: context.subject.version,
        profileVersion: context.profile.version,
        assessment: {
          summary: 'TypeScript 项目经验与岗位相关，地点待了解。',
          value: 'HIGH',
          reasons: ['有 TypeScript 项目证据'],
          gaps: [],
          unknowns: ['薪资待了解'],
          evidenceIds: [context.evidence[0].id],
        },
      };
    } else if (context.subject?.jobId && context.subject?.opportunityId) {
      name = 'save_draft';
      input = {
        taskId: context.subject.id,
        taskVersion: context.subject.version,
        text: '测试用申请草稿：我有 TypeScript 项目与 SQLite 使用经验。',
        evidenceIds: [context.evidence[0].id],
        missing: [],
      };
    }
    if (name) {
      finish = 'tool_calls';
      delta = {
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: crypto.randomUUID(),
            type: 'function',
            function: { name, arguments: JSON.stringify(input) },
          },
        ],
      };
    }
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.end(
    [
      {
        id: 'fixture',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'fixture',
        choices: [{ index: 0, delta, finish_reason: null }],
      },
      {
        id: 'fixture',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'fixture',
        choices: [{ index: 0, delta: {}, finish_reason: finish }],
      },
    ]
      .map((x) => `data: ${JSON.stringify(x)}\n\n`)
      .join('') + 'data: [DONE]\n\n',
  );
});
await new Promise<void>((done) => provider.listen(port, '127.0.0.1', done));
const data = resolve(`data/acceptance-${Date.now()}`);
await mkdir(data, { recursive: true });
const instance = await electron.launch({
  executablePath:
    process.env.PAOCHI_TEST_EXECUTABLE ?? (createRequire(import.meta.url)('electron') as string),
  args: process.env.PAOCHI_TEST_EXECUTABLE ? [] : ['.'],
  cwd: process.cwd(),
  env: {
    ...process.env,
    PORT: '44317',
    DATA_DIR: data,
    SOURCE_ENABLED: '0',
    MODEL_API_KEY: 'fixture-only',
    MODEL_NAME: 'fixture-model',
    MODEL_BASE_URL: `http://127.0.0.1:${port}/v1`,
  },
  timeout: 40000,
});
const errors: string[] = [];
try {
  const page = await instance.firstWindow();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.waitForLoadState('domcontentloaded');
  await expect(page.getByRole('heading', { name: '下一份机会，值得认真看看。' })).toBeVisible();
  await page.getByRole('button', { name: '添加职业资料' }).click();
  await page
    .locator('textarea[name="text"]')
    .fill('测试用虚构职业资料：TypeScript 项目和 SQLite 经验。');
  await page.getByRole('button', { name: '保存资料并交给 Agent 整理' }).click();
  await page.getByRole('button', { name: '确认修改' }).first().waitFor({ timeout: 15000 });
  await page.getByRole('button', { name: '确认修改' }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '导入机会', exact: true }).click();
  await page.locator('input[name="title"]').fill('TypeScript Engineer · 测试');
  await page.locator('input[name="company"]').fill('UI acceptance fixture');
  await page.locator('input[name="url"]').fill('https://example.com/apply');
  await page.locator('textarea[name="text"]').fill('测试岗位：使用 TypeScript 和 SQLite。');
  await page.getByRole('button', { name: '保存并判断机会' }).click();
  await page.getByRole('button', { name: /UI acceptance fixture/ }).click({ timeout: 15000 });
  await page.getByRole('button', { name: '准备投递', exact: false }).first().click();
  await page.getByRole('button', { name: '检查投递材料' }).click({ timeout: 15000 });
  await expect(
    page.getByText('测试用申请草稿：我有 TypeScript 项目与 SQLite 使用经验。', { exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: '确认材料' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
  await page.getByRole('button', { name: '打开申请页面' }).waitFor();
  // Avoid opening a real external browser during automated acceptance; command records the transition.
  await page.evaluate(async () => {
    const token = localStorage.getItem('paochi.token')!;
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
    const state = await fetch('/api/v1/system/state', { headers }).then((r) => r.json());
    const t = state.data.tasks[0];
    await fetch(`/api/v1/tasks/${t.id}/open`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        operationId: crypto.randomUUID(),
        expectedVersion: t.version,
        input: {},
      }),
    });
  });
  await page.getByRole('button', { name: '我已提交' }).click({ timeout: 10000 });
  await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
  await page.getByRole('button', { name: /已投递/ }).click({ timeout: 10000 });
  await page.getByRole('button', { name: '录入正式 Offer' }).click();
  await page.locator('input[name="title"]').fill('测试 Offer · TypeScript');
  await page.locator('input[name="salary"]').fill('测试薪资文本');
  await page.locator('textarea[name="evidence"]').fill('测试用虚构录用通知，仅用于 UI 验收。');
  await page.getByRole('button', { name: '保存并梳理条件' }).click();
  await page.getByRole('button', { name: /测试 Offer · TypeScript/ }).click({ timeout: 10000 });
  await page.getByRole('button', { name: '喜欢', exact: false }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: '记录判断' }).click();
  await expect(page.getByText('态度：喜欢　决定：待决定')).toBeVisible();
  await page.getByRole('button', { name: '设置与连接' }).click();
  await page.locator('input[name="baseUrl"]').fill(`http://127.0.0.1:${port}/v1`);
  await page.locator('input[name="model"]').fill('fixture-model');
  await page.locator('input[name="key"]').fill('fixture-only');
  await page.getByRole('button', { name: '保存模型连接' }).click();
  await expect(page.locator('input[name="key"]')).toHaveValue('');
  const savedModel = JSON.parse(await readFile(resolve(data, 'model.json'), 'utf8'));
  expect(savedModel.model).toBe('fixture-model');
  await page.getByRole('dialog').getByRole('button', { name: '关闭' }).click();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: resolve('data/desktop-preview.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: resolve('data/mobile-preview.png'), fullPage: true });
  expect(errors).toEqual([]);
  await mkdir('docs', { recursive: true });
  await writeFile(
    'docs/ui-acceptance.json',
    JSON.stringify(
      {
        testedAt: new Date().toISOString(),
        model: 'synthetic OpenAI-compatible fixture',
        steps: [
          'profile proposal confirmed',
          'opportunity assessed',
          'material prepared and confirmed',
          'application explicitly confirmed',
          'Offer attitude recorded separately',
        ],
        pageErrors: errors,
        dataDirectory: data,
      },
      null,
      2,
    ),
  );
  console.log('Windows UI acceptance passed; screenshots saved under data/.');
} finally {
  await instance.close();
  await new Promise<void>((done) => provider.close(() => done()));
}
