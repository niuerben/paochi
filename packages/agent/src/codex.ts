import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Message, CodexReasoningEffort } from '@paochi/contracts';
import type { SqliteStore } from '../../infrastructure/src/store.js';
import { CodexAppServerBridge } from '../../infrastructure/src/codex-app-server.js';

const activeThreads = new Set<string>();
export class CodexThreadBusy extends Error {}

// 同一会话拉取和发送共用互斥键，切换线程 ID 时也不会重入。
const pulls = new Map<string, Promise<number>>();

type DesktopTurn = {
  status: string;
  items: Array<{ type: string; text?: string; phase?: string; content?: { type: string; text?: string }[] }>;
};

async function pullHistory(store: SqliteStore, userId: string, sessionId: string, bridge: CodexAppServerBridge) {
  const binding = store.getCodexThread(userId, sessionId);
  if (!binding) return 0;
  const { codexThreadId, lastSyncedSeq } = binding;
  const { thread } = await bridge.readThread(codexThreadId);
  if (thread.id !== codexThreadId || store.getCodexThread(userId, sessionId)?.codexThreadId !== codexThreadId) {
    throw new Error('Codex 会话映射已更改，请重试');
  }
  const remote: Pick<Message, 'role' | 'text'>[] = [];
  for (const turn of thread.turns as DesktopTurn[]) {
    if (turn.status === 'inProgress') throw new CodexThreadBusy('桌面版正在回复，请在完成后重试');
    for (const item of turn.items) {
      if (item.type === 'userMessage') {
        const text = item.content?.filter(c => c.type === 'text').map(c => c.text).join('');
        if (!text) throw new Error('Codex 对话含无法无损同步的非文本输入');
        remote.push({ role: 'user', text });
      } else if (item.type === 'agentMessage' && item.phase !== 'commentary' && item.text) {
        remote.push({ role: 'assistant', text: item.text });
      }
    }
  }
  const local = store.codexHistory(userId, sessionId, 0);
  // 未送出的泡池消息可能夹在两轮桌面对话之间，不能参与远端位置计算。
  const known = local.filter(row => row.seq <= lastSyncedSeq || row.message.codexThreadId === codexThreadId);
  if (known.some(({ message }, i) => remote[i]?.role !== message.role || remote[i].text !== message.text)) {
    throw new Error('Codex 与泡池已同步的历史顺序不一致，已暂停同步以保留两端记录');
  }
  const added = remote.slice(known.length);
  for (const item of added) {
    const now = new Date().toISOString();
    const message: Message = { ...item, id: randomUUID(), sessionId, version: 1, createdAt: now, updatedAt: now,
      runtimeType: 'codex', codexThreadId, modelLabel: binding.modelSlug };
    await store.appendMessage(message, userId);
    await store.appendEvent({ type: 'message.created', entityKind: 'message', entityId: message.id,
      version: 1, data: message, createdAt: now, userId });
  }
  let through = lastSyncedSeq;
  for (const row of store.codexHistory(userId, sessionId, lastSyncedSeq)) {
    if (row.message.codexThreadId !== codexThreadId) break;
    through = row.seq;
  }
  if (through > lastSyncedSeq) store.markCodexSynced(userId, sessionId, codexThreadId, through);
  return added.length;
}

export async function syncCodexThreadToPaochi(store: SqliteStore, userId: string, sessionId: string) {
  const key = JSON.stringify([userId, sessionId]);
  const existing = pulls.get(key);
  if (existing) return existing;
  const binding = store.getCodexThread(userId, sessionId);
  if (!binding || activeThreads.has(key)) return 0;
  const bridge = new CodexAppServerBridge();
  const pending = bridge.connect(binding.cwd).then(() => pullHistory(store, userId, sessionId, bridge))
    .finally(() => bridge.release()).finally(() => pulls.delete(key));
  pulls.set(key, pending);
  return pending;
}

export async function runCodexTurn(store: SqliteStore, user: { id: string; username: string }, sessionId: string,
  input: { text: string; modelSlug?: string; reasoningEffort?: CodexReasoningEffort },
  publish: (method: string, params: unknown) => void) {
  const { id: userId, username } = user;
  if (!/^[\p{L}\p{N}_.@-]+$/u.test(username) || username.endsWith('.')) throw new Error('用户名无法用作运行目录');
  const cwd = join(homedir(), 'Documents', 'Codex', 'paochi-' + username);
  mkdirSync(cwd, { recursive: true });
  if (realpathSync(cwd).toLowerCase() !== cwd.toLowerCase()) throw new Error('运行目录不能是链接');
  const previous = store.getCodexThread(userId, sessionId);
  const model = input.modelSlug ?? previous?.modelSlug ?? 'gpt-6.1-sol';
  const bridge = new CodexAppServerBridge();
  const option = bridge.modelOptions().find(item => item.slug === model);
  const levels = option?.supportedReasoningLevels;
  const effort = [input.reasoningEffort, previous?.modelSlug === model ? previous.reasoningEffort : undefined,
    option?.defaultReasoningLevel, 'medium', 'high', 'low'].find(value =>
      value && (!levels?.length || levels.includes(value)));
  if (!effort) throw new Error('该模型没有泡池支持的推理强度');
  const key = JSON.stringify([userId, sessionId]);
  if (pulls.has(key)) await pulls.get(key);
  if (activeThreads.has(key)) throw new CodexThreadBusy('该对话正在处理中，请稍后重试');
  activeThreads.add(key);
  let acquired: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let taskId: string | undefined;
  try {
    await bridge.connect(cwd);
    const options = { cwd, model, approvalPolicy: 'never', sandbox: 'danger-full-access' };
    if (previous) await pullHistory(store, userId, sessionId, bridge);
    const history = store.codexHistory(userId, sessionId, 0);
    let rebuild = Boolean(
      previous &&
        history.some(
          row => row.seq > previous.lastSyncedSeq && row.message.codexThreadId !== previous.codexThreadId,
        ),
    );
    if (previous && !rebuild) {
      for (let attempt = 0; ; attempt++) {
        try {
          await bridge.request('thread/resume', { ...options, threadId: previous.codexThreadId });
          acquired = previous.codexThreadId;
          break;
        } catch (error) {
          if (!(error instanceof Error) || !/already has an active writer/i.test(error.message)) throw error;
          if (attempt >= 1) {
            // 桌面版持续持有旧线程写锁时，自动基于完整历史无损热切换到无锁新线程，避免阻断用户发言。
            rebuild = true;
            break;
          }
          await delay(400);
        }
      }
    }
    if (!acquired) {
      const result = await bridge.importHistory(options, history.map(row => row.message));
      acquired = result.thread.id as string;
      try {
        await bridge.nameThread(acquired, `泡池 ${username} 用户对话`);
      } catch (error) {
        await bridge.request('thread/archive', { threadId: acquired }).catch(() => {});
        throw error;
      }
    }
    const threadId = acquired;
    store.saveCodexThread(userId, sessionId, threadId, cwd, model, effort);
    let synced = history.at(-1)?.seq ?? previous?.lastSyncedSeq ?? 0;
    store.markCodexSynced(userId, sessionId, threadId, synced);
    if (previous && rebuild) {
      try {
        const { thread } = await bridge.readThread(previous.codexThreadId);
        const count = thread.turns.flatMap((turn: DesktopTurn) => turn.items)
          .filter((item: DesktopTurn['items'][number]) => item.type === 'userMessage' ||
            (item.type === 'agentMessage' && item.phase !== 'commentary')).length;
        const expected = history.filter(row => row.seq <= previous.lastSyncedSeq ||
          row.message.codexThreadId === previous.codexThreadId).length;
        if (count !== expected) throw new Error('旧线程在重建期间有新增内容，请手动核对');
        await bridge.request('thread/archive', { threadId: previous.codexThreadId }, 5000);
      } catch (error) {
        console.warn('新线程已接管，旧 Codex 线程暂未归档，请在桌面版核对并归档', previous.codexThreadId, error);
      }
    }
    bridge.autonomousThread = threadId;
    const task = await store.createTask({ sessionId, type: 'MAIN', reason: 'USER_MESSAGE',
      payload: { ...input, modelSlug: model, reasoningEffort: effort, runtimeType: 'codex', codexThreadId: threadId }, dedupeKey: 'codex:' + randomUUID() }, userId);
    taskId = task.id;
    await store.updateTaskProgress(task.id, 'RUNNING', {});
    const persist = async (role: Message['role'], text: string) => {
      const now = new Date().toISOString();
      const message: Message = { id: randomUUID(), sessionId, version: 1, createdAt: now, updatedAt: now,
        role, text, runtimeType: 'codex', modelLabel: model, codexThreadId: threadId, taskId: task.id };
      await store.appendMessage(message, userId);
      // 不能越过并发写入的其他运行时消息。
      const next = store.codexHistory(userId, sessionId, synced)[0];
      if (next?.message.id === message.id) {
        synced = next.seq;
        store.markCodexSynced(userId, sessionId, threadId, synced);
      }
      await store.appendEvent({ type: 'message.created', entityKind: 'message', entityId: message.id,
        version: 1, data: message, createdAt: now, userId });
    };
    let turnId: string | undefined;
    let reply = '';
    const done = new Promise<void>((resolve, reject) => {
      bridge.onExit = reject;
      bridge.onEvent = (method, params) => {
        if (params?.threadId !== threadId || !/^(turn|item)\//.test(method)) return;
        const id = params.turnId ?? params.turn?.id;
        if (turnId && id && id !== turnId) return;
        if (method === 'item/completed' && params.item.type === 'agentMessage' && params.item.phase !== 'commentary') {
          reply = params.item.text;
        }
        publish(method, params);
        if (method === 'turn/completed') {
          if (params.turn.status === 'completed') resolve();
          else reject(new Error(params.turn.error?.message ?? params.turn.status));
        }
      };
    });
    // 进程也可能在 turn/start 应答前退出。
    void done.catch(() => {});
    const { turn } = await bridge.request('turn/start', { threadId, model, effort, input: [{ type: 'text', text: input.text }] });
    turnId = turn.id;
    await persist('user', input.text);
    timer = setTimeout(() => {
      void bridge.interrupt(threadId, turn.id).finally(() => bridge.close(new Error('Codex 对话超时'))).catch(() => {});
    }, 600000);
    await done;
    if (!reply) {
      const { thread: snapshot } = await bridge.readThread(threadId);
      reply = snapshot.turns.find((t: any) => t.id === turn.id)?.items.findLast((i: any) => i.type === 'agentMessage' && i.phase !== 'commentary')?.text;
    }
    if (!reply) throw new Error('Codex 未返回最终回复');
    await persist('assistant', reply);
    return await store.updateTaskProgress(task.id, 'SUCCEEDED', {});
  } catch (error) {
    if (taskId) await store.updateTaskProgress(taskId, 'FAILED', {});
    throw error;
  } finally {
    clearTimeout(timer);
    try { await bridge.release(acquired); } finally { activeThreads.delete(key); }
  }
}
