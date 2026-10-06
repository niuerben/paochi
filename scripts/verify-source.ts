import { mkdir, writeFile } from 'node:fs/promises';
import { GreenhouseSource } from '../packages/infrastructure/src/sources/greenhouse.js';
const board = process.env.SOURCE_BOARD ?? 'anthropic';
const jobs = await new GreenhouseSource().scan(board, AbortSignal.timeout(20000));
await mkdir('tests/fixtures', { recursive: true });
await writeFile(
  'tests/fixtures/real-jobs.json',
  JSON.stringify(
    {
      verifiedAt: new Date().toISOString(),
      board,
      url: `https://boards-api.greenhouse.io/v1/boards/${board}/jobs?content=true`,
      sampleLimit: 30,
      jobs: jobs.slice(0, 5),
    },
    null,
    2,
  ),
);
console.log(`实测来源 ${board}: 采样 ${jobs.length} 个岗位，保存 5 个有原始链接的验收样本。`);
