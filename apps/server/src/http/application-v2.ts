import type { Hono } from 'hono';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { CareerService } from '../../../../packages/application/src/services/career.js';
import { command } from '../../../../packages/contracts/src/common/index.js';
import { materialApiContracts } from '../../../../packages/contracts/src/api/materials.js';
import { DomainError, requireVersion } from '../../../../packages/domain/src/common.js';
import { verificationRequestSchema } from '../../../../packages/contracts/src/application-form/verification.js';
import { applicationV2ApiOutputs } from '../../../../packages/contracts/src/api/application-v2.js';

export function registerApplicationV2Routes(
  app: Hono<{ Variables: { deviceId: string } }>,
  service: CareerService,
) {
  const application = service.applicationV2;
  if (!application) return;
  const result = (data: unknown) => ({ ok: true, data, requestId: randomUUID() });
  app.post('/api/v1/tasks/:id/verification', async c => {
    const input = verificationRequestSchema.parse(await c.req.json());
    c.header('Cache-Control', 'no-store');
    try {
      const data = await application.verification(c.req.param('id'), input,
        AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(60000)]));
      return c.json(result(applicationV2ApiOutputs['POST tasks/:id/verification'].parse(data)));
    } finally { input.code = ''; }
  });
  app.post('/api/v1/tasks/:id/verify-browser-submission', async c => {
    c.header('Cache-Control', 'no-store');
    const data = await application.verifyBrowserSubmission(c.req.param('id'),
      AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(60000)]));
    return c.json(result(applicationV2ApiOutputs['POST tasks/:id/verify-browser-submission'].parse(data)));
  });
  const routes = [
    ['tasks/:id/form-questions', 'form.questions'],
    ['material-field-proposals/:id/respond', 'proposal.respond'],
    ['artifacts/:id/form-fields/:fieldId/edit', 'field.edit'],
    ['artifacts/:id/resume/edit', 'resume.edit'],
    ['artifacts/:id/confirm', 'material.confirm'],
    ['artifacts/:id/resume/export', 'resume.export'],
  ] as const;
  for (const [path, action] of routes)
    app.post(`/api/v1/${path}`, async (c) => {
      const cmd = command.parse(await c.req.json());
      const id = c.req.param('id')! + (action === 'field.edit' ? `/${c.req.param('fieldId')}` : '');
      const data = await application.command(
        action,
        id,
        cmd,
        AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(60000)]),
      );
      const contract = materialApiContracts[`POST ${path}`];
      return c.json(result(contract.output.parse(data)));
    });
  app.get('/api/v1/artifacts/:id/form-fields/:fieldId/copy', (c) =>
    c.json(
      result(
        materialApiContracts['GET artifacts/:id/form-fields/:fieldId/copy'].output.parse(
          application.copy(c.req.param('id'), c.req.param('fieldId')),
        ),
      ),
    ),
  );
  // Binary file capability is intentionally separate from JSON output contracts.
  app.get('/api/v1/files/:id', (c) => {
    const file = application.repository.file(c.req.param('id'));
    if (!file) throw new DomainError('NOT_FOUND', '文件不存在', 404);
    c.header('Content-Type', file.file.mimeType);
    c.header('Content-Disposition', `attachment; filename="${file.file.fileName}"`);
    c.header('Cache-Control', 'no-store');
    return c.body(new Uint8Array(file.bytes).buffer);
  });
  app.post('/api/v1/tasks/:id/resume-browser', async (c) => {
    const cmd = command.parse(await c.req.json());
    const task = service.require('task', c.req.param('id'));
    if (!application.isV2(task.id)) throw new DomainError('SUBJECT_MISMATCH', '不是 v2 任务');
    const identity = { action: 'resume-browser', target: task.id, input: cmd };
    const previous = service.store.receipt(`command:${cmd.operationId}`, identity);
    if (previous) return c.json(result(previous.result));
    requireVersion(task.version, cmd.expectedVersion);
    const work = service.store
      .list('workItem')
      .find((w) => w.subject.id === task.id && w.status === 'WAITING_INPUT');
    const refreshed = work
      ? await application.refreshExpiredReview(
          work,
          AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(60000)]),
          () => {
            const current = service.require('workItem', work.id);
            if (current.status !== 'WAITING_INPUT' || current.generation !== work.generation)
              throw new DomainError('LEASE_REVOKED', '执行已停止', 409);
          },
        )
      : false;
    const output = service.store.once(`command:${cmd.operationId}`, identity, () => {
      requireVersion(task.version, cmd.expectedVersion);
      if (['CANCELLED', 'COMPLETED', 'FAILED'].includes(task.status))
        throw new DomainError('RELATION_CONFLICT', '任务已结束', 409);
      const waiting = service.store
        .list('workItem')
        .filter(
          (w) =>
            w.subject.kind === 'task' && w.subject.id === task.id && w.status === 'WAITING_INPUT',
        );
      if (!waiting.length)
        throw new DomainError('RELATION_CONFLICT', '当前任务没有等待恢复的工作', 409);
      for (const w of refreshed ? [] : waiting)
        service.store.put('workItem', {
          ...w,
          status: 'QUEUED',
          payload: {
            ...w.payload,
            response: { ...((w.payload.response as object) || {}), resumed: true },
          },
        });
      return { resumed: true };
    });
    return c.json(result(z.object({ resumed: z.literal(true) }).parse(output)));
  });
}
