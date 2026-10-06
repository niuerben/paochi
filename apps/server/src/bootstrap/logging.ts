import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
export function createLogger(dataDirectory: string) {
  const directory = join(dataDirectory, 'logs');
  mkdirSync(directory, { recursive: true });
  const file = join(directory, 'server.log');
  return (level: 'INFO' | 'ERROR', event: string, details: Record<string, unknown> = {}) => {
    if (existsSync(file) && statSync(file).size >= 1024 * 1024) {
      if (existsSync(`${file}.3`)) unlinkSync(`${file}.3`);
      for (let n = 2; n >= 1; n--)
        if (existsSync(`${file}.${n}`)) renameSync(`${file}.${n}`, `${file}.${n + 1}`);
      renameSync(file, `${file}.1`);
    }
    appendFileSync(
      file,
      JSON.stringify({ at: new Date().toISOString(), level, event, details }) + '\n',
    );
  };
}
