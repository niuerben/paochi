import { describe, it, expect } from 'vitest';
import { cardSchema, respondInput } from '../src/infrastructure/automation/interaction.js';
import { known } from '../src/foundations/common.js';
import { z } from 'zod';
import { toolSpecs } from '../src/agent/tools.js';

describe('contracts', () => {
  it('represents unknown separately from false or empty', () => {
    const s = known(z.string());
    expect(s.parse({ status: 'unknown' })).toEqual({ status: 'unknown' });
    expect(s.safeParse({ status: 'known' }).success).toBe(false);
  });
  it('requires a real option or text response', () => {
    expect(respondInput.safeParse({}).success).toBe(false);
    expect(respondInput.safeParse({ text: '   ' }).success).toBe(false);
  });
  it('keeps stable tool schemas and source resource constraints', () => {
    expect(Object.keys(toolSpecs)).toHaveLength(5);
    expect('update_preference' in toolSpecs).toBe(true);
    expect('read_public_source' in toolSpecs).toBe(false);
    expect('list_evidence' in toolSpecs).toBe(false);
    expect('get_jobs' in toolSpecs).toBe(true);
    expect('create_task' in toolSpecs).toBe(true);
    expect('rerank_jobs' in toolSpecs).toBe(true);
    expect('push_jobs' in toolSpecs).toBe(true);
    expect(cardSchema.shape.options.element.shape.intent.safeParse('run_shell').success).toBe(
      false,
    );
  });
});
