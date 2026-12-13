import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type LogLevel = 'HTTP' | 'CRUISE' | 'CRAWL' | 'SEARCH' | 'MODEL' | 'WARN' | 'ERROR';

const ANSI = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  blue: '\x1b[34m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  magenta: '\x1b[35m',
};

const TAG_COLOR: Record<LogLevel, string> = {
  HTTP: ANSI.cyan,
  CRUISE: ANSI.blue,
  CRAWL: ANSI.magenta,
  SEARCH: ANSI.cyan,
  MODEL: ANSI.green,
  WARN: ANSI.yellow,
  ERROR: ANSI.red,
};

function formatLocalTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export interface ServerLogger {
  log(level: LogLevel, message: string, detail?: string): void;
  http(method: string, path: string, status: number, durationMs: number, user?: string): void;
}

export function createServerLogger(options?: { logFilePath?: string; silent?: boolean }): ServerLogger {
  const logFilePath = options?.logFilePath;
  const silent = options?.silent ?? false;

  if (logFilePath) {
    mkdirSync(dirname(logFilePath), { recursive: true });
  }

  const emit = (level: LogLevel, message: string, detail?: string) => {
    const ts = formatLocalTimestamp();
    const tag = level.padEnd(6, ' ');
    const suffix = detail ? ` | ${detail}` : '';
    const plainLine = `[${ts}] ${tag} ${message}${suffix}`;

    if (logFilePath) {
      try {
        appendFileSync(logFilePath, `${plainLine}\n`, 'utf8');
      } catch {
        // Ignore file write errors so logging never breaks requests
      }
    }

    if (!silent) {
      const color = TAG_COLOR[level] ?? ANSI.cyan;
      const coloredLine = `${ANSI.dim}[${ts}]${ANSI.reset} ${color}${tag}${ANSI.reset} ${message}${detail ? ` ${ANSI.dim}| ${detail}${ANSI.reset}` : ''}`;
      if (level === 'ERROR') {
        console.error(coloredLine);
      } else {
        console.log(coloredLine);
      }
    }
  };

  return {
    log: emit,
    http(method: string, path: string, status: number, durationMs: number, user?: string) {
      const statusColor =
        status >= 500 ? ANSI.red : status >= 400 ? ANSI.yellow : ANSI.green;
      const paddedMethod = method.padEnd(4, ' ');
      const paddedPath = path.padEnd(32, ' ');
      const paddedMs = `${durationMs}ms`.padStart(6, ' ');
      const userInfo = user ? ` user=${user}` : '';

      const ts = formatLocalTimestamp();
      const plainLine = `[${ts}] HTTP   ${paddedMethod} ${paddedPath} ${status} ${paddedMs}${userInfo}`;

      if (logFilePath) {
        try {
          appendFileSync(logFilePath, `${plainLine}\n`, 'utf8');
        } catch {
          // Ignore file write errors
        }
      }

      if (!silent) {
        console.log(
          `${ANSI.dim}[${ts}]${ANSI.reset} ${ANSI.cyan}HTTP  ${ANSI.reset} ${paddedMethod} ${paddedPath} ${statusColor}${status}${ANSI.reset} ${ANSI.dim}${paddedMs}${userInfo}${ANSI.reset}`,
        );
      }
    },
  };
}
