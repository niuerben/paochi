import { describe, it, expect } from 'vitest';
import { cardSchema, respondInput } from '../../packages/contracts/src/interaction/index.js';
import { known } from '../../packages/contracts/src/common/index.js';
import { z } from 'zod';
import { toolSpecs } from '../../packages/contracts/src/tools/index.js';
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
    expect(Object.keys(toolSpecs)).toHaveLength(10);
    expect(
      toolSpecs.read_public_source.input.safeParse({
        sourceId: crypto.randomUUID(),
        resourceId: '../../.env',
      }).success,
    ).toBe(false);
    expect(cardSchema.shape.options.element.shape.intent.safeParse('run_shell').success).toBe(
      false,
    );
  });
});
