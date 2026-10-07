import { build } from 'esbuild';
import { build as viteBuild } from 'vite';
import { mkdir } from 'node:fs/promises';
await mkdir('dist', { recursive: true });
await viteBuild({ configFile: 'apps/web/vite.config.ts' });
await build({
  entryPoints: ['apps/server/src/bootstrap/main.ts'],
  outfile: 'dist/server.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  sourcemap: true,
  external: ['node:*', 'playwright-core'],
});
await build({
  entryPoints: ['apps/desktop/src/main/index.ts'],
  outfile: 'dist/desktop.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  external: ['electron', 'node:*'],
});
await build({
  entryPoints: ['apps/desktop/src/preload/index.ts'],
  outfile: 'dist/preload.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
});
