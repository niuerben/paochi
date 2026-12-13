import { afterEach, describe, expect, it } from 'vitest';
import { PaochiClient } from '@paochi/sdk';
import { SqliteStore } from '../../packages/infrastructure/src/store.js';
import { ModelPort } from '../../packages/infrastructure/src/model.js';
import { createServerApp } from '../../apps/server/src/http/app.js';

const apiKey = (process.env.TEST_MODEL_API_KEY || '').trim();
const baseUrl = (process.env.TEST_MODEL_BASE_URL || '').trim();
const modelName = (process.env.TEST_MODEL_NAME || '').trim();
const protocol = (process.env.TEST_MODEL_PROTOCOL || 'Response') as
  | 'Response'
  | 'Chat-Completetions'
  | 'Anthropic Messeages';

const hasLiveModel = Boolean(apiKey && baseUrl && modelName);

describe.skipIf(!hasLiveModel)('Loop 1: Live LLM Dialogue Smoke', () => {
  const stores: SqliteStore[] = [];

  afterEach(() => {
    while (stores.length > 0) {
      stores.pop()?.close();
    }
  });

  it('executes real multi-turn dialogue, updates Preference via tool, and recalls Resume + Preference from Context', async () => {
    const store = new SqliteStore(':memory:');
    stores.push(store);

    const liveModel = Object.assign(
      new ModelPort({
        protocol,
        base_url: baseUrl,
        api_key: apiKey,
        model: modelName,
      }),
      { configured: true },
    );

    const app = createServerApp({ store, model: liveModel as never });
    const client = new PaochiClient({
      baseUrl: 'http://localhost',
      fetchImpl: (input, init) => app.request(String(input).replace('http://localhost', ''), init),
    });

    await client.updateResume({
      content: '6年高级前端工程师，核心技术栈：React 19、TypeScript、Vite、Electron，主导过 AI 工作台项目。',
    });
    await client.updatePreference({
      promptText: '期望城市上海，薪资 30k 以上',
    });

    // Turn 1: Pure Q&A referencing Resume
    const t1 = await client.sendMessage({ text: '根据我的简历，我投 AI 工作台前端岗位有什么核心优势？简短回答。' });
    expect(t1.status).toBe('SUCCEEDED');

    // Turn 2: Preference correction triggering update_preference tool
    const t2 = await client.sendMessage({
      text: '请帮我把求职偏好更新为：期望城市上海，拒绝外包，薪资底线 35k 以上。',
    });
    expect(t2.status).toBe('SUCCEEDED');

    const afterPref = await client.getPreference();
    expect(afterPref.promptText).toMatch(/35|外包/);

    // Turn 3: Memory recall from Context
    const t3 = await client.sendMessage({ text: '我刚刚更新的薪资底线是多少？我简历里的主要框架是什么？' });
    expect(t3.status).toBe('SUCCEEDED');

    const state = await client.getState();
    const assistantReplies = state.messages.filter((m) => m.role === 'assistant');
    expect(assistantReplies.length).toBeGreaterThanOrEqual(3);
    const lastReply = assistantReplies[assistantReplies.length - 1]?.text ?? '';
    expect(lastReply).toMatch(/35/);
    expect(lastReply).toMatch(/React/i);
  });
});
