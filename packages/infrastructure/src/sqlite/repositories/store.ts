import { DatabaseSync, backup } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { schemas, type Entity, type Kind } from '../../../../contracts/src/domain/index.js';
import type { Store } from '../../../../application/src/ports/store.js';
import type { DomainEvent } from '../../../../contracts/src/events/index.js';
import { DomainError } from '../../../../domain/src/common.js';
import { migration } from '../migrations/001.js';
export const digest = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
export class SqliteStore implements Store {
  readonly db: DatabaseSync;
  private depth = 0;
  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    this.db.exec(migration);
  }
  get<K extends Kind>(kind: K, id: string): Entity<K> | undefined {
    const r = this.db.prepare('SELECT payload FROM entities WHERE kind=? AND id=?').get(kind, id);
    return r ? this.decode(kind, String(r.payload)) : undefined;
  }
  list<K extends Kind>(kind: K): Entity<K>[] {
    return this.db
      .prepare('SELECT payload FROM entities WHERE kind=? ORDER BY rowid')
      .all(kind)
      .map((r) => this.decode(kind, String(r.payload)));
  }
  private decode<K extends Kind>(kind: K, text: string): Entity<K> {
    return schemas[kind].parse(JSON.parse(text)) as Entity<K>;
  }
  put<K extends Kind>(kind: K, entity: Entity<K>, eventType = `${kind}.changed`): Entity<K> {
    return this.transaction(() => {
      const parsed = schemas[kind].parse(entity) as Entity<K>;
      const old = this.get(kind, parsed.id);
      const saved = {
        ...parsed,
        version: old ? old.version + 1 : 1,
        updatedAt: new Date().toISOString(),
      } as Entity<K>;
      this.db
        .prepare(
          'INSERT INTO entities(kind,id,version,payload) VALUES(?,?,?,?) ON CONFLICT(kind,id) DO UPDATE SET version=excluded.version,payload=excluded.payload',
        )
        .run(kind, saved.id, saved.version, JSON.stringify(saved));
      if (eventType) this.event(eventType, kind, saved.id, saved);
      return saved;
    });
  }
  remove(kind: Kind, id: string) {
    this.db.prepare('DELETE FROM entities WHERE kind=? AND id=?').run(kind, id);
  }
  transaction<T>(fn: () => T): T {
    if (this.depth) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    this.depth++;
    try {
      const result = fn();
      if (result && typeof result === 'object' && 'then' in result)
        throw new Error('Transactions must be synchronous');
      this.db.exec('COMMIT');
      return result;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    } finally {
      this.depth--;
    }
  }
  once<T>(key: string, input: unknown, fn: () => T): T {
    return this.transaction(() => {
      const hash = digest(input);
      const existing = this.db
        .prepare('SELECT inputHash,result FROM operations WHERE key=?')
        .get(key);
      if (existing) {
        if (existing.inputHash !== hash)
          throw new DomainError('OPERATION_CONFLICT', '操作编号已用于其他内容', 409);
        return JSON.parse(String(existing.result)) as T;
      }
      const result = fn();
      this.db
        .prepare('INSERT INTO operations VALUES(?,?,?)')
        .run(key, hash, JSON.stringify(result ?? null));
      return result;
    });
  }
  receipt<T>(key: string, input: unknown): { result: T } | undefined {
    const row = this.db.prepare('SELECT inputHash,result FROM operations WHERE key=?').get(key);
    if (!row) return undefined;
    if (row.inputHash !== digest(input)) throw new DomainError('OPERATION_CONFLICT', '操作编号已用于其他内容', 409);
    return { result: JSON.parse(String(row.result)) as T };
  }
  event(type: string, kind: string, id: string, data: unknown) {
    this.db
      .prepare('INSERT INTO events(type,entityKind,entityId,at,data) VALUES(?,?,?,?,?)')
      .run(type, kind, id, new Date().toISOString(), JSON.stringify(data));
  }
  events(after: number, limit = 200): DomainEvent[] {
    return this.db
      .prepare('SELECT * FROM events WHERE cursor>? ORDER BY cursor LIMIT ?')
      .all(after, limit)
      .map((r) => ({
        cursor: Number(r.cursor),
        type: String(r.type),
        entityKind: String(r.entityKind),
        entityId: String(r.entityId),
        at: String(r.at),
        data: JSON.parse(String(r.data)),
      }));
  }
  async backup(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    await backup(this.db, path);
  }
  maintain() {
    this.db.exec('PRAGMA wal_checkpoint(PASSIVE)');
  }
  close() {
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally {
      this.db.close();
    }
  }
}
