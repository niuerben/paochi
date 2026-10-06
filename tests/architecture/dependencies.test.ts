import { it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : [],
  );
}
it('keeps domain, contracts and client packages inside their dependency boundaries', () => {
  for (const area of ['domain', 'contracts', 'sdk', 'application', 'agent'])
    for (const file of files(`packages/${area}/src`)) {
      const text = readFileSync(file, 'utf8');
      const imports = [...text.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
      for (const imp of imports) {
        if (area === 'domain')
          expect(imp).not.toMatch(/infrastructure|application|agent|react|hono|node:/);
        if (area === 'contracts')
          expect(imp).not.toMatch(/infrastructure|application|agent|react|hono|node:/);
        if (area === 'sdk') expect(imp).not.toMatch(/application|infrastructure|agent/);
        if (area === 'application') expect(imp).not.toMatch(/infrastructure|\/agent\/|react|hono/);
        if (area === 'agent') expect(imp).not.toMatch(/infrastructure|react|hono/);
      }
      if (area === 'agent')
        expect(text).not.toMatch(/\.put\('(profile|opportunity|task|artifact|application|offer)'/);
    }
});
