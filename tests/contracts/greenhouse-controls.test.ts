import { describe, expect, it } from 'vitest';
import { formFieldDefinitionSchema, formFieldSchema } from '../../packages/contracts/src/materials/index.js';

const field = () => ({ id: crypto.randomUUID(), label: 'Year', required: true,
  category: 'FACT' as const, type: 'TEXT' as const, numeric: { min: 2000, max: 2030, step: 1 } });
describe('user-authorized Greenhouse control contract revision', () => {
  it('preserves all 244 countries and rejects over-limit or duplicate options', () => {
    const choice = { ...field(), numeric: undefined, type: 'CHOICE', choices: Array.from({ length: 244 }, (_, i) => `Country ${i}`) };
    expect(formFieldDefinitionSchema.parse(choice).choices).toEqual(choice.choices);
    expect(formFieldDefinitionSchema.safeParse({ ...choice, choices: Array.from({ length: 1001 }, (_, i) => `${i}`) }).success).toBe(false);
    expect(formFieldDefinitionSchema.safeParse({ ...choice, choices: ['A', 'A'] }).success).toBe(false);
  });
  it('validates numeric text against range and step without changing its representation', () => {
    const current = { ...field(), version: 1, answer: '2026', evidenceIds: [crypto.randomUUID()], status: 'DRAFT' };
    expect(formFieldSchema.parse(current).answer).toBe('2026');
    for (const answer of ['abc', 'Infinity', '1999', '2031', '2026.5'])
      expect(formFieldSchema.safeParse({ ...current, answer }).success).toBe(false);
    expect(formFieldSchema.safeParse({ ...current, numeric: { step: 'any' }, answer: '2.5' }).success).toBe(true);
    expect(formFieldDefinitionSchema.safeParse({ ...field(), type: 'URL' }).success).toBe(false);
  });
});
