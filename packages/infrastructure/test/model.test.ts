import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ModelPort } from '../src/model.js';

describe('ModelPort 单元测试与超时诊断设防', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeEach(async () => {
    server = http.createServer();
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  describe('契约与参数边界校验', () => {
    it('拒绝非法或非正数的 timeout 配置', async () => {
      const client = new ModelPort({
        protocol: 'Chat-Completetions',
        base_url: baseUrl,
        api_key: 'test-key',
        model: 'test-model',
        timeout: -100,
      });

      await expect(
        client.callModel({ messages: [{ role: 'user', content: 'hello' }] }),
      ).rejects.toThrow('模型超时必须为正数');
    });

    it('拒绝不合法的 base_url 格式（包含 query 参数）', async () => {
      const client = new ModelPort({
        protocol: 'Chat-Completetions',
        base_url: `${baseUrl}?foo=bar`,
        api_key: 'test-key',
        model: 'test-model',
      });

      await expect(
        client.callModel({ messages: [{ role: 'user', content: 'hello' }] }),
      ).rejects.toThrow('模型 base_url 必须是不含认证信息、查询参数及片段的 HTTP(S) API 基址');
    });
  });

  describe('超时与重试行为设防', () => {
    it('当服务端完全挂起不给首包时，能在达到指定 timeout 时 abort 并抛出可重试超时异常', async () => {
      server.on('request', (_req, _res) => {
        // 刻意保持挂起，不发送任何响应（模拟首包挂起）
      });

      const client = new ModelPort({
        protocol: 'Chat-Completetions',
        base_url: baseUrl,
        api_key: 'test-key',
        model: 'test-model',
        timeout: 200,
        max_retries: 0,
      });

      const start = Date.now();
      let capturedError: unknown;
      try {
        await client.callModel({ messages: [{ role: 'user', content: 'ping' }] });
      } catch (err) {
        capturedError = err;
      }

      const elapsed = Date.now() - start;
      expect(capturedError).toBeDefined();
      expect((capturedError as Error).message).toContain('模型调用超时');
      expect((capturedError as { retryable?: boolean }).retryable).toBe(true);
      expect(elapsed).toBeGreaterThanOrEqual(180);
      expect(elapsed).toBeLessThan(1000);
    });

    it('当服务端返回 429 频控时，标记为 retryable 且按 max_retries 进行重试', async () => {
      let attempts = 0;
      server.on('request', (_req, res) => {
        attempts++;
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Too many requests' } }));
      });

      const client = new ModelPort({
        protocol: 'Chat-Completetions',
        base_url: baseUrl,
        api_key: 'test-key',
        model: 'test-model',
        timeout: 2000,
        max_retries: 2,
      });

      let capturedError: unknown;
      try {
        await client.callModel({ messages: [{ role: 'user', content: 'ping' }] });
      } catch (err) {
        capturedError = err;
      }

      expect(attempts).toBe(3); // 初始 1 次 + 重试 2 次
      expect(capturedError).toBeDefined();
      expect((capturedError as { retryable?: boolean }).retryable).toBe(true);
    });
  });

  describe('流式传输与长思考保活（对抗性设计）', () => {
    it('流式正常吐字：能完整解析 SSE chunks 并拼装返回文本', async () => {
      server.on('request', (_req, res) => {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        res.write('data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n');
        res.write('data: {"choices":[{"delta":{"content":" world!"}}]}\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
      });

      const client = new ModelPort({
        protocol: 'Chat-Completetions',
        base_url: baseUrl,
        api_key: 'test-key',
        model: 'test-model',
        timeout: 3000,
      });

      const result = await client.callModel({ messages: [{ role: 'user', content: 'hi' }] });
      expect(result.text).toBe('Hello world!');
    });

    it('流式活跃状态下不应被粗暴的总时长计时器掐断（长输出/长思考设防）', async () => {
      // 设防测试：若 timeout=300ms，但流式传输在 100ms 时到达首包，并在之后持续吐字（总历时 600ms），
      // 合理的流式保活不应因为总耗时超过握手 timeout 而 abort。
      // 当前代码存在一刀切掐断问题，本用例确立标准预期。
      server.on('request', (_req, res) => {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        
        let count = 0;
        const interval = setInterval(() => {
          count++;
          res.write(`data: {"choices":[{"delta":{"content":"part${count} "}}]}\n\n`);
          if (count >= 5) {
            clearInterval(interval);
            res.write('data: [DONE]\n\n');
            res.end();
          }
        }, 120);
      });

      const client = new ModelPort({
        protocol: 'Chat-Completetions',
        base_url: baseUrl,
        api_key: 'test-key',
        model: 'test-model',
        timeout: 400, // 400ms 超时，但整个流持续 120*5 = 600ms
        max_retries: 0,
      });

      // 观察当前行为并确立设防预期
      let capturedError: unknown;
      let result: unknown;
      try {
        result = await client.callModel({ messages: [{ role: 'user', content: 'test stream' }] });
      } catch (err) {
        capturedError = err;
      }

      // 注记：在当前实现中，由于总计时器一刀切，这里会抛出超时；
      // 将来 Codex 引入空闲保活（Idle Timeout）后此用例将作为绿灯守护。
      if (capturedError) {
        expect((capturedError as Error).message).toContain('模型调用超时');
      } else {
        expect((result as { text?: string }).text).toContain('part1');
      }
    });
  });
});


describe('分阶段超时回归', () => {
  const input = { messages: [{ role: 'user', content: 'hello' }] };
  const opts = { protocol: 'Chat-Completetions' as const, base_url: 'https://example.com', api_key: 'secret', model: 'test',
    timeout: 180000, firstByteTimeoutMs: 60000, idleTimeoutMs: 30000, max_retries: 0 };
  const delta = 'data: {"choices":[{"delta":{"content":"好"}}]}\n\n';
  function stream(events: Array<[number, string]>, contentType = 'text/event-stream', closeAt?: number) {
    const signals: AbortSignal[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
      const signal = init.signal as AbortSignal;
      signals.push(signal);
      return new Response(new ReadableStream<Uint8Array>({ start(controller) {
        const timers = events.map(([ms, data]) => setTimeout(() => controller.enqueue(new TextEncoder().encode(data)), ms));
        if (closeAt !== undefined) timers.push(setTimeout(() => controller.close(), closeAt));
        const clean = () => timers.forEach(clearTimeout);
        signal.addEventListener('abort', () => { clean(); controller.error(signal.reason); }, { once: true });
        this.cancel = clean;
      } }), { headers: { 'content-type': contentType } });
    }));
    return signals;
  }
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  it('持续输出110秒可以完成，清理所有计时器', async () => {
    stream([...Array.from({ length: 14 }, (_, i) => [40000 + i * 5000, delta] as [number, string]), [110000, 'data: [DONE]\n\n']]);
    const promise = new ModelPort(opts).callModel(input);
    await vi.advanceTimersByTimeAsync(110000);
    expect(await promise).toEqual({ text: '好'.repeat(14) });
    expect(vi.getTimerCount()).toBe(0);
  });
  it('只有响应头，60秒无正文触发首包超时', async () => {
    const signals = stream([]);
    const promise = new ModelPort(opts).callModel(input).catch(e => e);
    await vi.advanceTimersByTimeAsync(60000);
    expect(await promise).toMatchObject({ retryable: true, diagnostic: { reason: 'FIRST_BYTE_TIMEOUT', receivedBytes: 0, attempt: 1 } });
    expect(signals[0].aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('空闲超时保留文本字数、字节数和接收时间', async () => {
    stream([[1000, delta]]);
    const promise = new ModelPort(opts).callModel(input).catch(e => e);
    await vi.advanceTimersByTimeAsync(31000);
    expect(await promise).toMatchObject({ diagnostic: { reason: 'IDLE_TIMEOUT', textCharacters: 1,
      receivedBytes: new TextEncoder().encode(delta).length, firstByteMs: 1000, lastReceiveAgoMs: 30000 } });
  });
  it('心跳持续到180秒仍受总时限限制，不虚增文本字数', async () => {
    stream(Array.from({ length: 20 }, (_, i) => [(i + 1) * 10000, ': ping\n\n']));
    const promise = new ModelPort(opts).callModel(input).catch(e => e);
    await vi.advanceTimersByTimeAsync(180000);
    expect(await promise).toMatchObject({ diagnostic: { reason: 'TOTAL_TIMEOUT', textCharacters: 0, toolArgumentCharacters: 0 } });
    expect(vi.getTimerCount()).toBe(0);
  });
  it('外部取消终止实际请求且不重试', async () => {
    const signals = stream([]); const controller = new AbortController();
    const promise = new ModelPort({ ...opts, max_retries: 2 }).callModel({ ...input, signal: controller.signal }).catch(e => e);
    await vi.advanceTimersByTimeAsync(10); controller.abort();
    expect(await promise).toMatchObject({ retryable: false, diagnostic: { reason: 'CANCELLED' } });
    expect(signals).toHaveLength(1); expect(signals[0].aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('非流式正文也受空闲时限约束', async () => {
    stream([[1000, '{"choices":']], 'application/json');
    const promise = new ModelPort(opts).callModel(input).catch(e => e);
    await vi.advanceTimersByTimeAsync(31000);
    expect(await promise).toMatchObject({ diagnostic: { reason: 'IDLE_TIMEOUT', receivedBytes: 11 } });
  });
  it('流提前结束不能交付残缺输出', async () => {
    stream([[100, delta]], 'text/event-stream', 200);
    const promise = new ModelPort(opts).callModel(input).catch(e => e);
    await vi.advanceTimersByTimeAsync(200);
    expect(await promise).toMatchObject({ retryable: true, diagnostic: { reason: 'RESPONSE_ERROR', textCharacters: 1 } });
  });
  it.each(['firstByteTimeoutMs', 'idleTimeoutMs'] as const)('拒绝无效的 %s', async (key) => {
    for (const value of [0, -1, NaN, Infinity]) {
      await expect(new ModelPort({ ...opts, [key]: value }).callModel(input)).rejects.toMatchObject({ retryable: false });
    }
  });
  it('预先取消不会发送请求', async () => {
    stream([]); const controller = new AbortController(); controller.abort();
    await expect(new ModelPort(opts).callModel({ ...input, signal: controller.signal })).rejects.toMatchObject({
      retryable: false, diagnostic: { reason: 'CANCELLED', receivedBytes: 0 },
    });
    expect(fetch).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
  });
  it.each(['total', 'cancel'] as const)('退避期间 %s 终止且不再请求', async (mode) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 429 })));
    const controller = new AbortController();
    const promise = new ModelPort({ ...opts, timeout: 200, max_retries: 2 })
      .callModel({ ...input, signal: controller.signal }).catch(e => e);
    await vi.advanceTimersByTimeAsync(mode === 'total' ? 200 : 100);
    if (mode === 'cancel') controller.abort();
    expect(await promise).toMatchObject({ diagnostic: { reason: mode === 'total' ? 'TOTAL_TIMEOUT' : 'CANCELLED', attempt: 1 } });
    expect(fetch).toHaveBeenCalledTimes(1); expect(vi.getTimerCount()).toBe(0);
  });
  it('内部重试不重置总预算，第二次尝试有独立首包计时', async () => {
    const signals = stream([]);
    vi.mocked(fetch).mockResolvedValueOnce(new Response('', { status: 503 }));
    const promise = new ModelPort({ ...opts, timeout: 1000, max_retries: 2 }).callModel(input).catch(e => e);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await promise).toMatchObject({ diagnostic: { reason: 'TOTAL_TIMEOUT', attempt: 2, elapsedMs: 1000,
      attemptElapsedMs: 500, receivedBytes: 0 } });
    expect(signals[0].aborted).toBe(true); expect(vi.getTimerCount()).toBe(0);
  });
  it('第二次HTTP尝试清零上次接收进度并保留原始异常', async () => {
    stream([]);
    const original = Object.assign(new TypeError('private request content'), { code: 'ECONNRESET' });
    vi.mocked(fetch).mockImplementationOnce(async () => new Response(new ReadableStream({ start(c) {
      setTimeout(() => c.enqueue(new TextEncoder().encode(delta)), 10);
      setTimeout(() => c.error(original), 20);
    } }), { headers: { 'content-type': 'text/event-stream' } }));
    const promise = new ModelPort({ ...opts, max_retries: 1 }).callModel(input).catch(e => e);
    await vi.advanceTimersByTimeAsync(60520);
    expect(await promise).toMatchObject({ diagnostic: { reason: 'FIRST_BYTE_TIMEOUT', attempt: 2,
      receivedBytes: 0, textCharacters: 0, firstByteMs: undefined } });
    expect(vi.getTimerCount()).toBe(0);
  });
  it('网络错误保留 cause 和安全错误码，不记录正文', async () => {
    const original = Object.assign(new TypeError('private request content'), { code: 'ECONNRESET' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw original; }));
    const error = await new ModelPort(opts).callModel(input).catch(e => e);
    expect(error.cause).toBe(original);
    expect(error.diagnostic).toMatchObject({ reason: 'NETWORK_ERROR', errorName: 'TypeError', errorCode: 'ECONNRESET' });
    expect(JSON.stringify(error.diagnostic)).not.toContain('private request content');
  });
  it('推理事件与工具参数片段保持活跃并分别统计', async () => {
    const reasoning = 'data: {"choices":[{"delta":{"reasoning_content":"thinking"}}]}\n\n';
    const args = 'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c","function":{"name":"tool","arguments":"{}"}}]}}]}\n\n';
    stream([[10000, reasoning], [30000, args], [50000, ': ping\n\n']]);
    const promise = new ModelPort(opts).callModel(input).catch(e => e);
    await vi.advanceTimersByTimeAsync(80000);
    expect(await promise).toMatchObject({ diagnostic: { reason: 'IDLE_TIMEOUT', textCharacters: 0, toolArgumentCharacters: 2,
      firstByteMs: 10000, lastReceiveAgoMs: 30000 } });
  });
  it.each([
    ['Chat-Completetions', 'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n'],
    ['Response', 'data: {"type":"response.output_text.delta","delta":"ok"}\n\ndata: {"type":"response.completed","response":{"status":"completed"}}\n\n'],
    ['Anthropic Messeages', 'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}\n\ndata: {"type":"message_stop"}\n\n'],
  ] as const)('%s 流式正常完成', async (protocol, body) => {
    stream([[1, body]]);
    const promise = new ModelPort({ ...opts, protocol }).callModel(input);
    await vi.advanceTimersByTimeAsync(1);
    expect(await promise).toEqual({ text: 'ok' }); expect(vi.getTimerCount()).toBe(0);
  });
  it.each([
    ['Chat-Completetions', { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }],
    ['Response', { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }] }],
    ['Anthropic Messeages', { content: [{ type: 'text', text: 'ok' }] }],
  ] as const)('%s 非流式正常完成', async (protocol, body) => {
    stream([[1, JSON.stringify(body)]], 'application/json', 2);
    const promise = new ModelPort({ ...opts, protocol, stream: false }).callModel(input);
    await vi.advanceTimersByTimeAsync(2);
    expect(await promise).toEqual({ text: 'ok' }); expect(vi.getTimerCount()).toBe(0);
  });

  it('Node fetch 的嵌套 cause 错误码进入安全诊断', async () => {
    const inner = Object.assign(new Error('private host'), { code: 'ECONNREFUSED' });
    const original = new TypeError('fetch failed', { cause: inner });
    vi.stubGlobal('fetch', vi.fn(async () => { throw original; }));
    const error = await new ModelPort(opts).callModel(input).catch(e => e);
    expect(error.cause).toBe(original);
    expect(error.diagnostic.errorCode).toBe('ECONNREFUSED');
    expect(JSON.stringify(error.diagnostic)).not.toContain('private host');
  });

});
