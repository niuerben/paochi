import { createHash } from 'node:crypto';
import type { SqliteStore } from './store.js';
import type {
  ApplicationRepository,
  ApplicationRecords,
  Attempt,
  ResumeFile,
  SubmissionResult,
} from '../../../../application/src/ports/application-v2.js';
import { applicationMigration } from '../migrations/002.js';
import {
  structuredArtifactSchema,
  formFieldsProposalSchema,
  resumeExportOutput,
} from '../../../../contracts/src/materials/index.js';
import {
  observedApplicationReviewSchema,
  submissionAuthorizationSchema,
  applicationSubmissionResultSchema,
} from '../../../../contracts/src/application-form/index.js';
import { submissionReviewCardSchema } from '../../../../contracts/src/interaction/application-form.js';
import { applicationRevalidationReceiptSchema } from '../../../../contracts/src/application-form/revalidation.js';
import { verificationRecordSchema, manualSubmissionSchema } from '../../../../contracts/src/application-form/verification.js';
import { formBatchSchema } from '../../../../contracts/src/materials/form-batch.js';

const parsers = {
  formBatch: formBatchSchema,
  verification: verificationRecordSchema,
  manualSubmission: manualSubmissionSchema,
  material: structuredArtifactSchema,
  proposal: formFieldsProposalSchema,
  review: observedApplicationReviewSchema,
  authorization: submissionAuthorizationSchema,
  card: submissionReviewCardSchema,
  revalidation: applicationRevalidationReceiptSchema,
};
export class SqliteApplicationRepository implements ApplicationRepository {
  constructor(private store: SqliteStore) {
    store.transaction(() => store.db.exec(applicationMigration));
  }
  static async create(store: SqliteStore, backupPath: string) {
    if (!store.db.prepare('SELECT version FROM schema_migrations WHERE version=2').get())
      await store.backup(backupPath);
    return new SqliteApplicationRepository(store);
  }
  private parse<K extends keyof ApplicationRecords>(
    kind: K,
    payload: string,
  ): ApplicationRecords[K] {
    const value: unknown = JSON.parse(payload);
    return (
      kind === 'observation' || kind === 'write' || kind === 'reviewBasis'
        ? value
        : parsers[kind as keyof typeof parsers].parse(value)
    ) as ApplicationRecords[K];
  }
  get<K extends keyof ApplicationRecords>(kind: K, id: string) {
    const row = this.store.db
      .prepare('SELECT payload FROM application_v2_records WHERE kind=? AND id=?')
      .get(kind, id);
    return row ? this.parse(kind, String(row.payload)) : undefined;
  }
  list<K extends keyof ApplicationRecords>(kind: K) {
    return this.store.db
      .prepare('SELECT payload FROM application_v2_records WHERE kind=? ORDER BY rowid')
      .all(kind)
      .map((row) => this.parse(kind, String(row.payload)));
  }
  save<K extends keyof ApplicationRecords>(kind: K, value: ApplicationRecords[K]) {
    const parsed = this.parse(kind, JSON.stringify(value));
    if ((kind === 'revalidation' || kind === 'reviewBasis') && this.get(kind, parsed.id))
      throw new Error('Revalidation receipts are immutable');
    this.store.db
      .prepare(
        `INSERT INTO application_v2_records VALUES(?,?,1,?) ON CONFLICT(kind,id)
      DO UPDATE SET revision=revision+1,payload=excluded.payload`,
      )
      .run(
        kind,
        kind === 'observation'
          ? (parsed as ApplicationRecords['observation']).observationId
          : parsed.id,
        JSON.stringify(parsed),
      );
    this.store.event(`application-v2.${kind}.changed`, `application-v2.${kind}`, parsed.id, parsed);
  }
  transaction<T>(fn: () => T) {
    return this.store.transaction(fn);
  }
  attempt(id: string) {
    const row = this.store.db
      .prepare('SELECT payload FROM application_v2_attempts WHERE operation_id=?')
      .get(id);
    return row ? (JSON.parse(String(row.payload)) as Attempt) : undefined;
  }
  consumed(id: string) {
    const row = this.store.db
      .prepare('SELECT payload FROM application_v2_attempts WHERE authorization_id=?')
      .get(id);
    return row ? (JSON.parse(String(row.payload)) as Attempt) : undefined;
  }
  attempts() {
    return this.store.db
      .prepare('SELECT payload FROM application_v2_attempts ORDER BY rowid')
      .all()
      .map((row) => JSON.parse(String(row.payload)) as Attempt);
  }
  claim(value: Attempt) {
    return (
      this.store.db
        .prepare('INSERT OR IGNORE INTO application_v2_attempts VALUES(?,?,?)')
        .run(value.operationId, value.authorizationId, JSON.stringify(value)).changes === 1
    );
  }
  finish(id: string, result: SubmissionResult) {
    const attempt = this.attempt(id);
    if (!attempt) throw new Error('Submission attempt missing');
    if (attempt.result && !['UNKNOWN', 'WAITING_VERIFICATION'].includes(attempt.result.status)) return;
    this.store.db
      .prepare('UPDATE application_v2_attempts SET payload=? WHERE operation_id=?')
      .run(
        JSON.stringify({ ...attempt, result: applicationSubmissionResultSchema.parse(result) }),
        id,
      );
  }
  saveFile(file: ResumeFile, bytes: Uint8Array) {
    this.store.db
      .prepare('INSERT INTO application_v2_files VALUES(?,?,?,?)')
      .run(
        file.fileId,
        JSON.stringify(resumeExportOutput.parse(file)),
        bytes,
        createHash('sha256').update(bytes).digest('hex'),
      );
  }
  file(id: string) {
    const row = this.store.db.prepare('SELECT * FROM application_v2_files WHERE id=?').get(id);
    return row
      ? {
          file: resumeExportOutput.parse(JSON.parse(String(row.payload))),
          bytes: new Uint8Array(row.bytes as Uint8Array),
          sha256: String(row.sha256),
        }
      : undefined;
  }
  files() {
    return this.store.db
      .prepare('SELECT payload FROM application_v2_files')
      .all()
      .map((row) => resumeExportOutput.parse(JSON.parse(String(row.payload))));
  }
}
