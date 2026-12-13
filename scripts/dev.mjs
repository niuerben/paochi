import { spawn } from 'node:child_process';

const isWin = process.platform === 'win32';
const pnpmCmd = isWin ? 'pnpm.cmd' : 'pnpm';

const serverProc = spawn(pnpmCmd, ['exec', 'tsx', 'watch', 'apps/server/src/index.ts'], {
  stdio: 'inherit',
  shell: isWin,
});

const webProc = spawn(pnpmCmd, ['--filter', '@paochi/web', 'dev'], {
  stdio: 'inherit',
  shell: isWin,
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
