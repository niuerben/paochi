import { expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? sources(join(directory, entry.name)) : /\.tsx?$/.test(entry.name) ? [join(directory, entry.name)] : []);
}
it('checks actual package boundaries rather than matching application in a contract filename', () => {
  const packages = resolve('packages');
  const allowed = { contracts: ['contracts'], domain: ['domain', 'contracts'], application: ['application', 'contracts', 'domain'], agent: ['agent', 'application', 'contracts', 'domain'], sdk: ['sdk', 'contracts'] };
  for (const [area, dependencies] of Object.entries(allowed)) {
    for (const file of sources(join(packages, area, 'src'))) {
      for (const match of readFileSync(file, 'utf8').matchAll(/from\s+['"]([^'"]+)['"]/g)) {
        const name = match[1];
        if (name.startsWith('.')) {
          const target = relative(packages, resolve(dirname(file), name)).split(sep)[0];
          expect(dependencies, `${file}: ${name}`).toContain(target);
        } else {
          expect(name, `${file}: ${name}`).not.toMatch(/playwright|hono|react/);
          if (area === 'contracts' || area === 'domain') expect(name).not.toMatch(/^node:/);
        }
      }
    }
  }
});
