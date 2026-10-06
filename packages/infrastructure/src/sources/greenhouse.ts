import { z } from 'zod';
import type { SourcePort } from '../../../application/src/ports/source.js';
const job = z.object({
  id: z.number(),
  title: z.string(),
  absolute_url: z.string().url(),
  content: z.string().default(''),
  location: z.object({ name: z.string() }),
  updated_at: z.string().optional(),
});
function plain(html: string) {
  let s = html;
  for (let n = 0; n < 2; n++)
    s = s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  return s
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 50000);
}
export class GreenhouseSource implements SourcePort {
  private async readJson(path: string, signal: AbortSignal) {
    const r = await fetch(`https://boards-api.greenhouse.io/v1/boards/${path}`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      redirect: 'error',
    });
    if (!r.ok) throw new Error(`岗位来源 HTTP ${r.status}`);
    const text = await r.text();
    if (text.length > 12000000) throw new Error('来源响应过大');
    return JSON.parse(text) as unknown;
  }
  async scan(board: string, signal: AbortSignal) {
    if (!/^[a-zA-Z0-9_-]+$/.test(board)) throw new Error('无效来源标识');
    const data = z
      .object({ jobs: z.array(job) })
      .parse(await this.readJson(`${board}/jobs?content=true`, signal));
    const ordered = [...data.jobs].sort(
      (a, b) =>
        Number(/engineer|research|intern|graduate|software/i.test(b.title)) -
        Number(/engineer|research|intern|graduate|software/i.test(a.title)),
    );
    return ordered.slice(0, 30).map((j) => ({
      title: j.title,
      company: board,
      text: plain(j.content) || j.title,
      url: j.absolute_url,
      sourceKey: String(j.id),
      location: j.location.name,
    }));
  }
  async read(board: string, key: string, signal: AbortSignal) {
    if (!/^[a-zA-Z0-9_-]+$/.test(board) || !/^\d+$/.test(key)) throw new Error('无效岗位标识');
    const j = job.parse(await this.readJson(`${board}/jobs/${key}`, signal));
    return { text: plain(j.content), url: j.absolute_url, fetchedAt: new Date().toISOString() };
  }
}
