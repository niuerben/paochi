import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { codexReasoningEffortSchema, type CodexModelOption, type Message } from '@paochi/contracts';

let binary: string | undefined;
async function discoverCodex() {
  if (binary) return binary;
  if (process.platform === 'win32') {
    try {
      const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        String.raw`$root = (Get-AppxPackage OpenAI.Codex -ErrorAction SilentlyContinue | Sort-Object Version -Descending | Select-Object -First 1).InstallLocation
         if ($root) { $root } else {
           Get-ChildItem "$env:ProgramFiles\WindowsApps\OpenAI.Codex_*" -Directory -ErrorAction SilentlyContinue |
             Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName
         }`],
        { encoding: 'utf8', windowsHide: true, timeout: 10000 });
      const root = stdout.trim();
      const desktop = join(root, 'app', 'resources', 'codex.exe');
      if (root && existsSync(desktop)) return binary = desktop;
    } catch { /* 无 Appx 模块时检查扩展 */ }
    const extensions = join(homedir(), '.vscode', 'extensions');
    if (existsSync(extensions)) {
      for (const dir of readdirSync(extensions).filter(n => n.startsWith('openai.chatgpt-')).sort().reverse()) {
        const exe = join(extensions, dir, 'bin', 'windows-x86_64', 'codex.exe');
        if (existsSync(exe)) return binary = exe;
      }
    }
  }
  return 'codex';
}

export class CodexAppServerBridge {
  private child?: ChildProcessWithoutNullStreams;
  private exited?: Promise<void>;
  private version?: string;
  private seq = 0;
  private pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  onEvent?: (method: string, params: any) => void;
  onExit?: (error: Error) => void;
  autonomousThread?: string;

  async connect(cwd = homedir()) {
    const exe = await discoverCodex();
    const args = ['app-server', '--listen', 'stdio://'];

    const child = this.child = spawn(exe, args, { cwd, windowsHide: true, stdio: 'pipe' });
    this.exited = new Promise(resolve => child.once('close', () => resolve()));
    child.stderr.setEncoding('utf8').on('data', (message: string) => {
      if (message.includes('unknown variant') && message.includes('priority')) {
        this.close(new Error('本机 Codex 版本无法解析 service_tier = "priority"，请更新 Codex 或安装桌面版'));
      }
    });
    child.stdin.on('error', () => this.close());
    child.once('error', error => this.close(error));
    child.once('exit', () => this.close());
    createInterface({ input: child.stdout }).on('line', line => {
      try { this.receive(JSON.parse(line)); } catch (error) { this.close(error as Error); }
    });
    const result = await this.request('initialize', {
      clientInfo: { name: 'Codex Desktop', title: 'Codex Desktop', version: '1.0.0' },
      capabilities: { experimentalApi: true },
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'initialized' }) + '\n');
    return this.version = result.userAgent?.split('/')[1]?.split(' ')[0] as string | undefined;
  }

  request(method: string, params: object, timeout = 60000): Promise<any> {
    return new Promise((resolve, reject) => {
      if (!this.child) return reject(new Error('Codex 未连接'));
      const id = ++this.seq;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex ${method} 超时`));
      }, timeout);
      this.pending.set(id, {
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: error => { clearTimeout(timer); reject(error); },
      });
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  private receive({ id, method, params, error, result }: any) {
    if (id == null) return this.onEvent?.(method, params);
    if (method) {
      const allow = !!this.autonomousThread && this.autonomousThread === params?.threadId;
      let response;
      if (method === 'item/permissions/requestApproval') {
        response = { result: { permissions: allow ? params.permissions : {}, scope: 'turn' } };
      } else if (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(method)) {
        response = { result: { decision: allow ? 'accept' : 'decline' } };
      } else response = { error: { code: -32601, message: 'Unsupported request' } };
      this.child?.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, ...response }) + '\n');
      return;
    }
    const pending = this.pending.get(id);
    this.pending.delete(id);
    if (error) pending?.reject(new Error(error.message));
    else pending?.resolve(result);
  }

  close(error = new Error('Codex app-server 已退出')) {
    if (!this.child) return;
    this.child.stdin.end();
    this.child.kill();
    this.child = undefined;
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
    this.onExit?.(error);
  }

  async importHistory(options: { cwd: string; model: string }, messages: Message[]) {
    if (!messages.length) return this.request('thread/start', { ...options, ephemeral: false });
    // 仅 response_item 对模型可见。桌面历史还需要对应的轮次和消息事件。
    const id = randomUUID();
    const timestamp = messages[0].createdAt;
    const path = join(tmpdir(), `rollout-${timestamp.slice(0, 19).replaceAll(':', '-')}-${id}.jsonl`);
    const rows: string[] = [];
    const add = (time: string, type: string, payload: object) =>
      rows.push(JSON.stringify({ timestamp: time, type, payload }));
    add(timestamp, 'session_meta', { id, timestamp, cwd: options.cwd, originator: 'Codex Desktop',
      cli_version: this.version ?? 'unknown', source: 'vscode' });
    let turnId: string | undefined;
    for (const message of messages) {
      const { text, createdAt, role } = message;
      if (role === 'tool') throw new Error('工具记录缺少调用标识，无法无损导入');
      if (turnId && role === 'user') add(createdAt, 'event_msg', { type: 'task_complete', turn_id: turnId });
      if (!turnId || role === 'user') {
        turnId = randomUUID();
        add(createdAt, 'event_msg', { type: 'task_started', turn_id: turnId,
          started_at: Math.floor(Date.parse(createdAt) / 1000), collaboration_mode_kind: 'default' });
      }
      add(createdAt, 'response_item', this.historyItem(message));
      add(createdAt, 'event_msg', role === 'user'
        ? { type: 'user_message', message: text, images: [], local_images: [], text_elements: [] }
        : { type: 'agent_message', message: text, phase: 'final_answer' });
      if (role === 'assistant') {
        add(createdAt, 'event_msg', { type: 'task_complete', turn_id: turnId, last_agent_message: text });
        turnId = undefined;
      }
    }
    if (turnId) add(messages.at(-1)!.createdAt, 'event_msg', { type: 'task_complete', turn_id: turnId });
    writeFileSync(path, rows.join('\n') + '\n', { flag: 'wx', mode: 0o600 });
    try {
      const result = await this.request('thread/fork', { ...options, threadId: id, path, ephemeral: false });
      const actual = result.thread.turns.flatMap((turn: any) => turn.items);
      if (actual.length !== messages.length || messages.some(({ role, text }, index) => {
        const item = actual[index];
        return role === 'user' ? item.type !== 'userMessage' || item.content[0]?.text !== text
          : item.type !== 'agentMessage' || item.text !== text;
      })) {
        await this.request('thread/archive', { threadId: result.thread.id });
        throw new Error('Codex 历史导入核对失败，原会话已保留');
      }
      return result;
    } finally { unlinkSync(path); }
  }

  historyItem({ role, text }: Message) {
    if (role === 'tool') throw new Error('工具记录缺少调用标识，无法无损导入');
    return { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }],
      phase: role === 'assistant' ? 'final_answer' : undefined };
  }

  async release(threadId?: string) {
    if (this.child && threadId) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const closed = new Promise<void>(resolve => {
        this.onEvent = (method, params) => {
          if (method === 'thread/closed' && params.threadId === threadId) resolve();
        };
        timer = setTimeout(resolve, 3500);
      });
      try {
        const result = await this.request('thread/unsubscribe', { threadId }, 2500);
        if (result.status === 'unsubscribed') await Promise.race([closed, this.exited]);
      } catch { /* 进程退出也会释放订阅 */ } finally { clearTimeout(timer); }
    }
    const child = this.child;
    child?.stdin.end();
    const stop = setTimeout(() => child?.kill(), 2000);
    try { await this.exited; } finally { clearTimeout(stop); }
  }

  async nameThread(threadId: string, name: string) {
    await this.request('thread/name/set', { threadId, name });
    const path = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'state_5.sqlite');
    for (const wait of [100, 300, 600]) {
      await delay(wait);
      const { thread } = await this.request('thread/read', { threadId, includeTurns: false });
      if (thread.id !== threadId || thread.name !== name) continue;
      if (!existsSync(path)) return;
      const db = new DatabaseSync(path);
      try {
        db.exec('PRAGMA busy_timeout=1000');
        // 本机 fork 线程的 name/set 可能只更新 session_index，禁止覆盖已有名称。
        if (wait === 600) {
          db.prepare('UPDATE threads SET name=? WHERE id=? AND archived=0 AND name IS NULL').run(name, threadId);
        }
        if (db.prepare('SELECT 1 FROM threads WHERE id=? AND name=? AND archived=0').get(threadId, name)) return;
      } finally { db.close(); }
    }
    throw new Error('Codex 对话名称未持久化');
  }

  readThread(threadId: string) {
    return this.request('thread/read', { threadId, includeTurns: true });
  }

  interrupt(threadId: string, turnId: string) {
    return this.request('turn/interrupt', { threadId, turnId });
  }

  async catalog() {

    let connected = false;
    let cliVersion;
    let live: any[] = [];
    try {
      cliVersion = await this.connect();
      connected = !!(await this.request('account/read', {})).account;
      let cursor: string | undefined;
      do {
        const page = await this.request('model/list', { limit: 200, cursor });
        live.push(...page.data);
        cursor = page.nextCursor;
      } while (cursor);
    } catch { /* 离线仍返回缓存 */ } finally { await this.release(); }
    return { connected, cliVersion, models: this.modelOptions(live), syncedAt: new Date().toISOString() };
  }

  modelOptions(live: any[] = []) {
    const models = new Map<string, CodexModelOption>();
    for (const file of ['magpie-models.json', 'models_cache.json', 'magpie-desktop-models.json', 'live']) {
      const source = file.startsWith('magpie') ? 'magpie' : 'codex';
      let rows = live;
      if (file !== 'live') {
        try { rows = JSON.parse(readFileSync(join(homedir(), '.codex', file), 'utf8').replace(/^\uFEFF/, '')).models; }
        catch { continue; }
      }
      if (!Array.isArray(rows)) continue;
      for (const row of rows) {
        const slug = row?.slug ?? row?.model ?? row?.id;
        if (typeof slug !== 'string' || !slug.trim()) continue;
        const previous = models.get(slug);
        const levels = (row.supported_reasoning_levels ?? row.supportedReasoningEfforts ?? [])
          .map((l: any) => l?.effort ?? l?.reasoningEffort ?? l).filter((l: unknown) => typeof l === 'string');
        const supportedReasoningLevels = [...new Set<string>([...(previous?.supportedReasoningLevels ?? []), ...levels])];
        if (previous) {
          if (file === 'models_cache.json' && !slug.includes('/')) previous.source = 'codex';
          previous.supportedReasoningLevels = supportedReasoningLevels;
          continue;
        }
        const level = codexReasoningEffortSchema.safeParse(row.default_reasoning_level ?? row.defaultReasoningEffort);
        models.set(slug, { slug, source, supportedReasoningLevels, displayName: row.display_name || row.displayName || slug,
          defaultReasoningLevel: level.success ? level.data : null });
      }
    }
    return [...models.values()];
  }
}
