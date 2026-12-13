import { describe, expect, it, vi } from 'vitest';
import { PaochiClient, SyncSubscriber } from '@paochi/sdk';

const now = '2026-12-10T00:10:00Z';
const reqId = '99999999-9999-4999-8999-999999999999';
const meta = (id = '11111111-1111-4111-8111-111111111111') => ({
  id,
  version: 1,
  createdAt: now,
  updatedAt: now,
});

describe('Paochi SDK client', () => {
  it('validates and parses system health, preference, resume, and message responses', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/v1/system/health')) {
        return new Response(
          JSON.stringify({
            ok: true,
            requestId: reqId,
            data: { ready: true, modelConfigured: true, processId: 1234 },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/preference/update')) {
        return new Response(
          JSON.stringify({
            ok: true,
            requestId: reqId,
            data: {
              ...meta('22222222-2222-4222-8222-222222222222'),
              promptText: '不推外包',
            },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/resume/update')) {
        return new Response(
          JSON.stringify({
            ok: true,
            requestId: reqId,
            data: {
              ...meta('33333333-3333-4333-8333-333333333333'),
              content: '5年 React 全栈',
              isActive: true,
            },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/sessions/messages')) {
        return new Response(
          JSON.stringify({
            ok: true,
            requestId: reqId,
            data: {
              ...meta('44444444-4444-4444-8444-444444444444'),
              sessionId: '55555555-5555-4555-8555-555555555555',
              type: 'MAIN',
              subject: {
                kind: 'conversation',
                id: '55555555-5555-4555-8555-555555555555',
                version: 1,
              },
              status: 'SUCCEEDED',
              reason: 'USER_MESSAGE',
              payload: { text: '你好' },
              dedupeKey: 'msg-1',
              generation: 1,
              attempts: 1,
              maxAttempts: 3,
            },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ ok: false, requestId: reqId, error: { code: 'NOT_FOUND', message: 'Not found', retryable: false } }),
        { status: 404 },
      );
    });

    const client = new PaochiClient({ baseUrl: 'http://localhost:3210', fetchImpl: fetchMock });
    const health = await client.getHealth();
    expect(health.ready).toBe(true);
    expect(health.modelConfigured).toBe(true);

    const pref = await client.updatePreference({ promptText: '不推外包' });
    expect(pref.promptText).toBe('不推外包');

    const resume = await client.updateResume({ content: '5年 React 全栈' });
    expect(resume.content).toBe('5年 React 全栈');

    const task = await client.sendMessage({ text: '你好' });
    expect(task.type).toBe('MAIN');
  });

  it('rejects invalid server payloads at SDK boundary', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(JSON.stringify({ ok: true, data: { ready: 'yes' } }), { status: 200 });
    });

    const client = new PaochiClient({ baseUrl: 'http://localhost:3210', fetchImpl: fetchMock });
    await expect(client.getHealth()).rejects.toThrow();
  });

  it('tracks cursor in SyncSubscriber polling fallback', async () => {
    let callCount = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      callCount += 1;
      const url = String(input);
      if (callCount === 1) {
        expect(url).toContain('after=0');
        return new Response(
          JSON.stringify({
            ok: true,
            requestId: reqId,
            data: [
              {
                cursor: 7,
                type: 'preference.updated',
                entityKind: 'preference',
                entityId: '22222222-2222-4222-8222-222222222222',
                at: now,
                data: {
                  ...meta('22222222-2222-4222-8222-222222222222'),
                  promptText: '只看上海',
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      expect(url).toContain('after=7');
      return new Response(JSON.stringify({ ok: true, requestId: reqId, data: [] }), { status: 200 });
    });

    const client = new PaochiClient({ baseUrl: 'http://localhost:3210', fetchImpl: fetchMock });
    const received: number[] = [];
    const subscriber = new SyncSubscriber(client, {
      onEvents: (events) => {
        for (const ev of events) received.push(ev.cursor);
      },
    });

    await subscriber.pollOnce();
    expect(subscriber.getCursor()).toBe(7);
    await subscriber.pollOnce();
    expect(received).toEqual([7]);
  });
});
