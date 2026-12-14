import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const apiOnly = process.argv.includes('--api-only');
const tsx = fileURLToPath(import.meta.resolve('tsx/cli'));
const vite = fileURLToPath(new URL('./bin/vite.js', import.meta.resolve('vite/package.json')));
const serverProc = spawn(process.execPath, [
  tsx, 'watch', 'apps/server/src/index.ts', ...(apiOnly ? ['--api-only'] : []),
], { stdio: 'inherit' });

const webProc = spawn(process.execPath, [vite], {
  cwd: 'apps/web',
  stdio: [process.stdin.isTTY ? 'inherit' : 'ignore', 'inherit', 'inherit'],
});

const shutdown = () => {
  serverProc.kill('SIGTERM');
  webProc.kill('SIGTERM');
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

serverProc.on('exit', (code) => {
  if (code !== null && code !== 0) {
    webProc.kill('SIGTERM');
    process.exit(code);
  }
});

webProc.on('exit', (code) => {
  if (code !== null && code !== 0) {
    serverProc.kill('SIGTERM');
    process.exit(code);
  }
});
