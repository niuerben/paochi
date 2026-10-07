import type { Entity, Kind } from '../../../contracts/src/domain/index.js';
import type { DomainEvent } from '../../../contracts/src/events/index.js';
export interface Store {
  get<K extends Kind>(kind: K, id: string): Entity<K> | undefined;
  list<K extends Kind>(kind: K): Entity<K>[];
  put<K extends Kind>(kind: K, entity: Entity<K>, eventType?: string): Entity<K>;
  remove(kind: Kind, id: string): void;
  transaction<T>(fn: () => T): T;
  once<T>(key: string, input: unknown, fn: () => T): T;
  receipt<T>(key: string, input: unknown): { result: T } | undefined;
  events(after: number, limit?: number): DomainEvent[];
  event(type: string, kind: string, id: string, data: unknown): void;
  backup(path: string): Promise<void>;
  maintain(): void;
  close(): void;
}
