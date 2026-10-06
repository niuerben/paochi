import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { SqliteStore } from '../packages/infrastructure/src/sqlite/repositories/store.js';
const [backup, target] = process.argv.slice(2);
if (!backup || !target)
  throw new Error('用法：pnpm exec tsx scripts/restore.ts <备份文件> <新的空数据目录>');
const dir = resolve(target);
mkdirSync(dir, { recursive: true });
const path = join(dir, 'app.sqlite');
if (existsSync(path) || existsSync(join(dir, 'instance.lock')))
  throw new Error('请选择新的空数据目录');
copyFileSync(resolve(backup), path);
const store = new SqliteStore(path);
const result = store.db.prepare('PRAGMA integrity_check').get();
store.close();
console.log(result);
