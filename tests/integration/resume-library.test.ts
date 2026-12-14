import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { SqliteStore } from '../../packages/infrastructure/src/store.js';
import { createServerApp } from '../../apps/server/src/http/app.js';

async function createSamplePdfBytes(text: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText(text, { x: 50, y: 750, size: 12, font });
  return doc.save();
}

async function registerCookie(app: ReturnType<typeof createServerApp>, username: string, password: string) {
  const res = await app.request('/api/v1/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  return res.headers.get('set-cookie')?.split(';')[0] ?? '';
}

describe('Multi-Resume Library: PDF Upload, Preview, Reorder/Primary Sync, Compare, Delete, and Isolation', () => {
  const stores: SqliteStore[] = [];
  const tempDirs: string[] = [];

  afterEach(() => {
    while (stores.length > 0) {
      try {
        stores.pop()?.close();
      } catch {}
    }
    while (tempDirs.length > 0) {
      const d = tempDirs.pop();
      if (d) rmSync(d, { recursive: true, force: true });
    }
  });

  it('uploads multiple PDFs, streams PDF binary, syncs top/primary on reorder, compares two resumes, deletes cleanly, and isolates users', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'paochi-resumes-'));
    tempDirs.push(dir);
    const store = new SqliteStore(':memory:');
    stores.push(store);

    const app = createServerApp({ store, model: null, resumeDir: dir });
    const cookieA = await registerCookie(app, 'alice_resume', 'pass123');
    const cookieB = await registerCookie(app, 'bob_resume', 'pass123');

    // 1. Upload Resume 1 (Frontend)
    const pdf1 = await createSamplePdfBytes('Senior React TypeScript Frontend Engineer 6 years experience');
    const form1 = new FormData();
    form1.append('file', new File([pdf1], 'frontend_2026.pdf', { type: 'application/pdf' }));
    const up1 = await app.request('/api/v1/resumes/upload', {
      method: 'POST',
      headers: { cookie: cookieA },
      body: form1,
    });
    expect(up1.status).toBe(200);
    const r1 = ((await up1.json()) as { data: { id: string; fileName: string; hasPdf: boolean; isPrimary: boolean; direction: string } }).data;
    expect(r1.fileName).toBe('frontend_2026.pdf');
    expect(r1.hasPdf).toBe(true);
    expect(r1.isPrimary).toBe(true);

    // Stream PDF back
    const pdfRes = await app.request(`/api/v1/resumes/${r1.id}/pdf`, { headers: { cookie: cookieA } });
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get('content-type')).toContain('application/pdf');
    expect((await pdfRes.arrayBuffer()).byteLength).toBeGreaterThan(100);

    // User B cannot access User A's PDF or list
    const bList = ((await (await app.request('/api/v1/resumes', { headers: { cookie: cookieB } })).json()) as { data: unknown[] }).data;
    expect(bList).toHaveLength(0);
    const bPdf = await app.request(`/api/v1/resumes/${r1.id}/pdf`, { headers: { cookie: cookieB } });
    expect(bPdf.status).toBe(404);

    // 2. Upload Resume 2 (AI Agent) -> becomes new #1 (top/primary)
    const pdf2 = await createSamplePdfBytes('LLM AI Agent Engineer Python LangGraph RAG FastAPI');
    const form2 = new FormData();
    form2.append('file', new File([pdf2], 'ai_agent.pdf', { type: 'application/pdf' }));
    const up2 = await app.request('/api/v1/resumes/upload', {
      method: 'POST',
      headers: { cookie: cookieA },
      body: form2,
    });
    expect(up2.status).toBe(200);
    const r2 = ((await up2.json()) as { data: { id: string; direction: string; isPrimary: boolean } }).data;
    expect(r2.direction).toBe('AI Agent');
    expect(r2.isPrimary).toBe(true);

    // 3. Reorder: drag r1 back to top (#1) -> r1 becomes primary & synced to /api/v1/resume
    const reorderRes = await app.request('/api/v1/resumes/reorder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: cookieA },
      body: JSON.stringify({ orderedIds: [r1.id, r2.id] }),
    });
    expect(reorderRes.status).toBe(200);
    const ordered = ((await reorderRes.json()) as { data: Array<{ id: string; isPrimary: boolean }> }).data;
    expect(ordered[0]!.id).toBe(r1.id);
    expect(ordered[0]!.isPrimary).toBe(true);
    expect(ordered[1]!.isPrimary).toBe(false);

    const activeResume = ((await (await app.request('/api/v1/resume', { headers: { cookie: cookieA } })).json()) as {
      data: { content: string };
    }).data;
    expect(activeResume.content).toContain('React');

    // 4. Compare two resumes
    const cmpRes = await app.request('/api/v1/resumes/compare', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: cookieA },
      body: JSON.stringify({ resumeIds: [r1.id, r2.id] }),
    });
    expect(cmpRes.status).toBe(200);
    const cmp = ((await cmpRes.json()) as { data: { summary: string; differences: string[]; recommendation: string } }).data;
    expect(cmp.differences.length).toBeGreaterThanOrEqual(2);
    expect(cmp.recommendation).toContain('frontend_2026.pdf');

    // 5. Delete r1 -> r2 automatically promoted to primary (#1) and r1 PDF deleted
    const delRes = await app.request(`/api/v1/resumes/${r1.id}`, {
      method: 'DELETE',
      headers: { cookie: cookieA },
    });
    expect(delRes.status).toBe(200);
    const afterDel = ((await delRes.json()) as { data: { deleted: true; resumes: Array<{ id: string; isPrimary: boolean }> } }).data;
    expect(afterDel.resumes).toHaveLength(1);
    expect(afterDel.resumes[0]!.id).toBe(r2.id);
    expect(afterDel.resumes[0]!.isPrimary).toBe(true);
    const deletedPdf = await app.request(`/api/v1/resumes/${r1.id}/pdf`, { headers: { cookie: cookieA } });
    expect(deletedPdf.status).toBe(404);
  });
});
