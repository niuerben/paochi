import type { Store } from '../../../application/src/ports/store.js';
export function summarizeSession(store: Store, sessionId: string) {
  const session = store.get('session', sessionId);
  if (!session) return;
  const messages = store.list('message').filter((m) => m.sessionId === sessionId);
  const through = Math.max(0, messages.length - 12);
  if (through <= session.summaryThrough) return;
  const summary = messages
    .slice(0, through)
    .map((m) => `${m.role}: ${m.text.slice(0, 600)}`)
    .join('\n')
    .slice(-6000);
  store.put('session', { ...session, summary, summaryThrough: through });
}
