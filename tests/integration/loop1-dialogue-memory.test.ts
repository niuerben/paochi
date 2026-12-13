import { afterEach, describe, expect, it } from 'vitest';
import { PaochiClient } from '@paochi/sdk';
import { SqliteStore } from '../../packages/infrastructure/src/store.js';
import { createServerApp } from '../../apps/server/src/http/app.js';

describe('Loop 1: Dialogue & Memory end-to-end', () => {
  const stores: SqliteStore[] = [];

  afterEach(() => {
    while (stores.length > 0) {
      stores.pop()?.close();
    }
  });

  it('persists Resume, Preference, Session, and Message through HTTP + SDK + MainAgent + SqliteStore', async () => {
    const store = new SqliteStore(':memory:');
    stores.push(store);

    let modelCalls = 0;
    const mockModel = {
      configured: true,
      async callModel(input: { messages: Array<{ role: string; content: string }> }) {
        modelCalls += 1;
        const systemContent = input.messages.find((m) => m.role === 'system')?.content ?? '';
        expect(systemContent).toContain('React 19');
        expect(systemContent).toContain('拒绝外包');

        if (modelCalls === 1) {
          return {
            text: '',
            tool_calls: [
              {
                id: 'tc-1',
                name: 'update_preference',
                arguments: JSON.stringify({ promptText: '拒绝外包，优先上海 AI 工作台团队' }),
              },
            ],
          };
        }
        return {
          text: '已为你更新偏好：拒绝外包，优先上海 AI 工作台团队。',
          tool_calls: [],
        };
      },
    };

    const app = createServerApp({ store, model: mockModel as never });
    const client = new PaochiClient({
      baseUrl: 'http://localhost',
      fetchImpl: (input, init) => app.request(String(input).replace('http://localhost', ''), init),
    });

    const resume = await client.updateResume({ content: '6年 React 19 与 TypeScript 前端架构经验' });
    expect(resume.content).toContain('React 19');

    const pref = await client.updatePreference({ promptText: '拒绝外包' });
    expect(pref.promptText).toBe('拒绝外包');

    const task = await client.sendMessage({ text: '帮我把上海 AI 工作台团队优先级调高，别推外包' });
    expect(task.status).toBe('SUCCEEDED');

    const state = await client.getState();
    expect(state.preference.promptText).toBe('拒绝外包，优先上海 AI 工作台团队');
    expect(state.resume.content).toContain('React 19');
    expect(state.messages.some((m) => m.role === 'user' && m.text.includes('上海'))).toBe(true);
    expect(state.messages.some((m) => m.role === 'assistant' && m.text.includes('已更新求职偏好'))).toBe(true);

    const events = await client.listSyncEvents(0);
    expect(events.length).toBeGreaterThanOrEqual(3);
  });
});
