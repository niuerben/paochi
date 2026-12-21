import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import {
  type PreferenceWeight, type WeightAdjustment, adjustPreferenceWeightInputSchema, normalizeWeightKey,
  companyDirectoryInputSchema, companyDirectorySchema, messageSchema, preferenceSchema, resumeSchema, sessionSchema, syncEventOutput,
  type CompanyDirectory, type CompanyDirectoryInput, type CompanyStorePort,
  companyRoleEvidenceSchema, cruiseStateSchema, type CompanyRoleEvidence, type CruiseState,
  type Message, type Preference, type PreferenceStorePort, type Resume, type ResumeStorePort, type Session, type SnapshotStorePort,
  checkpointSchema, jobBatchSchema, jobExportSchema, jobSchema, jobQuerySchema, runSchema, taskSchema, toolExecutionSchema,
  recommendationSchema, recommendationStatusSchema, type Recommendation, type RecommendationStatus, type RecommendationStorePort,
  type Checkpoint, type JobBatch, type JobBatchStorePort, type JobExport, type Run,
  type RuntimeStorePort, type RuntimeWriteOwner, type Task, type TaskType, type ToolExecution, type Job, type JobQuery, type JobStorePort,
  type InterviewCampaign, type InterviewQuestion, interviewCampaignSchema, interviewQuestionSchema,
} from '@paochi/contracts';

export class SqliteStore implements RuntimeStorePort, JobBatchStorePort, JobStorePort, CompanyStorePort, RecommendationStorePort, PreferenceStorePort, ResumeStorePort, SnapshotStorePort {
  private readonly db: DatabaseSync;

  constructor(path = resolve('data/app.sqlite')) {
    if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true });
    this.db = new DatabaseSync(path);
    try {
      this.db.exec(`
        PRAGMA busy_timeout = 5000;
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS preferences (
          id TEXT PRIMARY KEY NOT NULL,
          version INTEGER NOT NULL,
          prompt_text TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_preferences_version ON preferences(version DESC);

        CREATE TABLE IF NOT EXISTS resumes (
          id TEXT PRIMARY KEY NOT NULL,
          version INTEGER NOT NULL,
          content TEXT NOT NULL,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_resumes_version ON resumes(is_active, version DESC);
        CREATE TABLE IF NOT EXISTS runtime_records (
          kind TEXT NOT NULL,
          id TEXT NOT NULL,
          version INTEGER NOT NULL,
          payload TEXT NOT NULL,
          task_id TEXT GENERATED ALWAYS AS
            (CASE WHEN kind = 'task' THEN id ELSE json_extract(payload, '$.taskId') END) STORED,
          task_type TEXT GENERATED ALWAYS AS
            (CASE WHEN kind = 'task' THEN json_extract(payload, '$.type') ELSE NULL END) STORED,
          PRIMARY KEY (kind, id)
        );
        CREATE INDEX IF NOT EXISTS runtime_records_task ON runtime_records(task_id);
        CREATE INDEX IF NOT EXISTS idx_runtime_records_queue ON runtime_records(task_type, version, id) WHERE kind = 'task';

        CREATE TABLE IF NOT EXISTS collection_batches (
          kind TEXT NOT NULL,
          id TEXT NOT NULL,
          version INTEGER NOT NULL,
          payload TEXT NOT NULL,
          task_id TEXT GENERATED ALWAYS AS (json_extract(payload, '$.taskId')) STORED,
          company TEXT GENERATED ALWAYS AS (json_extract(payload, '$.company')) STORED,
          PRIMARY KEY (kind, id)
        );
        CREATE INDEX IF NOT EXISTS collection_batches_task_company ON collection_batches(task_id, company);

        CREATE TABLE IF NOT EXISTS jobs (
          id TEXT PRIMARY KEY NOT NULL,
          payload TEXT NOT NULL,
          user_id TEXT NOT NULL DEFAULT 'default',
          company TEXT GENERATED ALWAYS AS (json_extract(payload, '$.company')) STORED NOT NULL,
          platform_job_id TEXT GENERATED ALWAYS AS (json_extract(payload, '$.platformJobId')) STORED,
          content_hash TEXT GENERATED ALWAYS AS (json_extract(payload, '$.contentHash')) STORED NOT NULL,
          title TEXT GENERATED ALWAYS AS (json_extract(payload, '$.title')) STORED NOT NULL,
          text TEXT GENERATED ALWAYS AS (json_extract(payload, '$.text')) STORED NOT NULL,
          status TEXT GENERATED ALWAYS AS (json_extract(payload, '$.status')) STORED NOT NULL,
          updated_at TEXT GENERATED ALWAYS AS (json_extract(payload, '$.updatedAt')) STORED NOT NULL
        );
        CREATE INDEX IF NOT EXISTS jobs_company_status ON jobs(company, status, updated_at DESC, id);

        CREATE TABLE IF NOT EXISTS user_cruise_settings (
          user_id TEXT PRIMARY KEY NOT NULL,
          quiet_mode_enabled INTEGER NOT NULL DEFAULT 0,
          quiet_start INTEGER NOT NULL DEFAULT 23,
          quiet_end INTEGER NOT NULL DEFAULT 7,
          enabled INTEGER NOT NULL DEFAULT 1,
          scheduled_search INTEGER NOT NULL DEFAULT 1,
          auto_filter_low_match INTEGER NOT NULL DEFAULT 1,
          prebuild_resume INTEGER NOT NULL DEFAULT 1,
          auto_follow_up INTEGER NOT NULL DEFAULT 1,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS preference_weights (
          user_id TEXT NOT NULL, target_type TEXT NOT NULL, target_key TEXT NOT NULL,
          score INTEGER NOT NULL CHECK(score BETWEEN -100 AND 100),
          hard_block INTEGER NOT NULL, reason TEXT, updated_at TEXT NOT NULL,
          PRIMARY KEY(user_id, target_type, target_key)
        );
        CREATE TABLE IF NOT EXISTS dislike_signals (
          id TEXT PRIMARY KEY NOT NULL,
          user_id TEXT NOT NULL,
          job_id TEXT NOT NULL,
          reason TEXT NOT NULL DEFAULT '',
          processed INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_dislike_signals_user ON dislike_signals(user_id, processed, created_at);

        CREATE TABLE IF NOT EXISTS resume_library (
          id TEXT PRIMARY KEY NOT NULL,
          user_id TEXT NOT NULL,
          file_name TEXT NOT NULL,
          file_size_bytes INTEGER NOT NULL DEFAULT 0,
          pdf_path TEXT,
          direction TEXT NOT NULL DEFAULT '通用方向',
          score INTEGER NOT NULL DEFAULT 85,
          summary TEXT NOT NULL DEFAULT '',
          fit_roles_json TEXT NOT NULL DEFAULT '[]',
          target_companies TEXT NOT NULL DEFAULT '',
          tags_json TEXT NOT NULL DEFAULT '[]',
          content TEXT NOT NULL DEFAULT '',
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_resume_library_user_sort ON resume_library(user_id, sort_order ASC, updated_at DESC);

        CREATE TABLE IF NOT EXISTS companies (
          id TEXT PRIMARY KEY NOT NULL,
          name TEXT UNIQUE NOT NULL,
          aliases_json TEXT NOT NULL DEFAULT '[]',
          internship_url TEXT,
          campus_url TEXT,
          ats_url TEXT,
          social_url TEXT,
          status TEXT NOT NULL DEFAULT 'VERIFIED',
          last_searched_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_companies_name ON companies(name);
        CREATE INDEX IF NOT EXISTS idx_companies_search_schedule ON companies(last_searched_at ASC, status);

        CREATE TABLE IF NOT EXISTS company_role_evidence (
          company TEXT NOT NULL, source TEXT NOT NULL, payload TEXT NOT NULL,
          PRIMARY KEY(company, source)
        );
        CREATE TABLE IF NOT EXISTS user_cruise_state (
          owner TEXT NOT NULL, role TEXT NOT NULL, company TEXT NOT NULL, payload TEXT NOT NULL,
          PRIMARY KEY(owner, role, company)
        );

        CREATE TABLE IF NOT EXISTS recommendations (
          id TEXT PRIMARY KEY NOT NULL,
          job_id TEXT NOT NULL,
          task_id TEXT,
          score REAL NOT NULL,
          reason TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'PENDING',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY(job_id) REFERENCES jobs(id)
        );
        CREATE INDEX IF NOT EXISTS idx_recommendations_query ON recommendations(status, score DESC);
        CREATE INDEX IF NOT EXISTS idx_recommendations_job_id ON recommendations(job_id);

        CREATE TABLE IF NOT EXISTS sessions (
          id TEXT PRIMARY KEY NOT NULL,
          payload TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS codex_threads (
          user_id TEXT NOT NULL, session_id TEXT NOT NULL, thread_id TEXT NOT NULL UNIQUE,
          cwd TEXT NOT NULL, model_slug TEXT NOT NULL, reasoning_effort TEXT NOT NULL,
          PRIMARY KEY (user_id, session_id)
        );
        CREATE TABLE IF NOT EXISTS messages (
          id TEXT PRIMARY KEY NOT NULL,
          session_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          payload TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_messages_session_seq ON messages(session_id, seq ASC);

        CREATE TABLE IF NOT EXISTS sync_events (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          id TEXT NOT NULL,
          type TEXT NOT NULL,
          entity_kind TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          version INTEGER NOT NULL,
          created_at TEXT NOT NULL,
          data_json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS model_configs (
          user_id TEXT PRIMARY KEY NOT NULL,
          protocol TEXT NOT NULL,
          base_url TEXT NOT NULL,
          model TEXT NOT NULL,
          api_key TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY NOT NULL,
          username TEXT UNIQUE NOT NULL,
          password_hash TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS user_sessions (
          token_hash TEXT PRIMARY KEY NOT NULL,
          user_id TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY(user_id) REFERENCES users(id)
        );
        CREATE TABLE IF NOT EXISTS interview_posts (id TEXT PRIMARY KEY NOT NULL, user_id TEXT NOT NULL, source TEXT NOT NULL, source_url TEXT NOT NULL, company TEXT NOT NULL, job_title TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL, content_hash TEXT NOT NULL, fetched_at TEXT NOT NULL, UNIQUE(user_id, source_url));
        CREATE TABLE IF NOT EXISTS interview_campaigns (user_id TEXT NOT NULL, company TEXT NOT NULL, job_title TEXT NOT NULL, written_test_summary TEXT, written_test_pass_hint TEXT, round_hints_json TEXT NOT NULL, heatmap_json TEXT NOT NULL, synced_at TEXT NOT NULL, PRIMARY KEY(user_id, company, job_title));
        CREATE TABLE IF NOT EXISTS interview_questions (id TEXT PRIMARY KEY NOT NULL, user_id TEXT NOT NULL, company TEXT NOT NULL, job_title TEXT NOT NULL, round TEXT NOT NULL, category TEXT NOT NULL, question TEXT NOT NULL, question_key TEXT NOT NULL, answer_outline TEXT NOT NULL, frequency INTEGER NOT NULL, sources_json TEXT NOT NULL, mastery TEXT NOT NULL DEFAULT 'unprepared', updated_at TEXT NOT NULL, UNIQUE(user_id, company, job_title, question_key));
        CREATE TABLE IF NOT EXISTS company_job_tags (company_id TEXT NOT NULL, job_tag TEXT NOT NULL, display_name TEXT NOT NULL, aliases_json TEXT NOT NULL DEFAULT '[]', keywords_json TEXT NOT NULL DEFAULT '[]', related_tags_json TEXT NOT NULL DEFAULT '[]', excluded_tags_json TEXT NOT NULL DEFAULT '[]', evidence_count INTEGER NOT NULL DEFAULT 0, last_evidence_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(company_id, job_tag));
      `);
      if (!this.db.prepare("SELECT 1 FROM pragma_table_info('codex_threads') WHERE name='last_synced_seq'").get()) {
        this.db.exec('ALTER TABLE codex_threads ADD COLUMN last_synced_seq INTEGER NOT NULL DEFAULT 0');
      }
      try {
        this.db.exec("ALTER TABLE companies ADD COLUMN internship_url TEXT;");
      } catch {}
      try {
        this.db.exec("ALTER TABLE companies ADD COLUMN ats_url TEXT;");
      } catch {}
      try {
        this.db.exec("ALTER TABLE companies ADD COLUMN last_searched_at TEXT;");
      } catch {}
      try {
        this.db.exec("ALTER TABLE company_job_tags ADD COLUMN keywords_json TEXT NOT NULL DEFAULT '[]';");
      } catch {}
      try {
        this.db.exec("ALTER TABLE runtime_records ADD COLUMN task_type TEXT GENERATED ALWAYS AS (CASE WHEN kind = 'task' THEN json_extract(payload, '$.type') ELSE NULL END) STORED;");
      } catch {}
      for (const table of ['preferences', 'resumes', 'sessions', 'messages', 'sync_events', 'recommendations', 'runtime_records', 'jobs']) {
        try {
          this.db.exec(`ALTER TABLE ${table} ADD COLUMN user_id TEXT NOT NULL DEFAULT 'default';`);
        } catch {}
      }
      for (const [table, columns] of Object.entries({
        interview_posts: ['company_id TEXT', 'raw_job_title TEXT', "job_tags_json TEXT NOT NULL DEFAULT '[]'", 'primary_job_tag TEXT', "company_match_status TEXT NOT NULL DEFAULT 'unresolved'", "job_match_status TEXT NOT NULL DEFAULT 'unresolved'", "relevance_status TEXT NOT NULL DEFAULT 'quarantine'", "evidence_json TEXT NOT NULL DEFAULT '{}'", 'classified_at TEXT'],
        interview_questions: ['company_id TEXT', "job_tags_json TEXT NOT NULL DEFAULT '[]'", 'primary_job_tag TEXT', 'source_post_id TEXT', 'evidence_span TEXT', 'provenance TEXT', "relevance_status TEXT NOT NULL DEFAULT 'accepted'"],
        interview_campaigns: ['company_id TEXT', "job_tags_json TEXT NOT NULL DEFAULT '[]'", 'primary_job_tag TEXT', "relevance_status TEXT NOT NULL DEFAULT 'accepted'"],
      })) {
        for (const column of columns) { try { this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column}`); } catch {} }
      }
      try {
        this.db.exec('DROP INDEX IF EXISTS jobs_company_platform_id;');
        this.db.exec('DROP INDEX IF EXISTS jobs_content_hash;');
      } catch {}
      this.db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS jobs_user_company_platform_id ON jobs(user_id, company, platform_job_id);
        CREATE UNIQUE INDEX IF NOT EXISTS jobs_user_content_hash ON jobs(user_id, content_hash);
        CREATE INDEX IF NOT EXISTS jobs_user_status ON jobs(user_id, status, updated_at DESC, id);
      `);
      try {
        const cols = this.db.prepare("PRAGMA table_info(model_configs)").all() as Array<{ name: string }>;
        if (!cols.some((col) => col.name === 'user_id')) {
          this.db.exec(`
            CREATE TABLE model_configs_v2 (
              user_id TEXT PRIMARY KEY NOT NULL,
              protocol TEXT NOT NULL,
              base_url TEXT NOT NULL,
              model TEXT NOT NULL,
              api_key TEXT NOT NULL,
              updated_at TEXT NOT NULL
            );
            INSERT INTO model_configs_v2 (user_id, protocol, base_url, model, api_key, updated_at)
            SELECT 'default', protocol, base_url, model, api_key, updated_at FROM model_configs;
            DROP TABLE model_configs;
            ALTER TABLE model_configs_v2 RENAME TO model_configs;
          `);
        }
      } catch {}
      this.seedDefaultCompanies();
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }

  private seedDefaultCompanies(): void {
    this.transaction(() => {
      let seeds: Array<{
        id: string;
        name: string;
        aliases: string[];
        campusUrl?: string;
        socialUrl?: string;
        internshipUrl?: string;
        atsUrl?: string;
      }> = [];

      try {
        const currentFile = fileURLToPath(import.meta.url);
        let seedPath = resolve(dirname(currentFile), 'seeds/companies.json');
        if (!existsSync(seedPath)) {
          seedPath = resolve(dirname(currentFile), 'seeds/tech_companies.json');
        }
        if (existsSync(seedPath)) {
          seeds = JSON.parse(readFileSync(seedPath, 'utf8'));
        }
      } catch {}

      if (!seeds.length) return;

      const now = new Date().toISOString();
      const insert = this.db.prepare(`
        INSERT INTO companies (id, name, aliases_json, campus_url, social_url, internship_url, ats_url, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'VERIFIED', ?, ?)
        ON CONFLICT(name) DO UPDATE SET
          campus_url = COALESCE(excluded.campus_url, companies.campus_url),
          social_url = COALESCE(excluded.social_url, companies.social_url),
          internship_url = COALESCE(excluded.internship_url, companies.internship_url),
          ats_url = COALESCE(excluded.ats_url, companies.ats_url),
          updated_at = excluded.updated_at
      `);

      for (const s of seeds) {
        insert.run(
          s.id,
          s.name,
          JSON.stringify(s.aliases || []),
          s.campusUrl ?? null,
          s.socialUrl ?? null,
          s.internshipUrl ?? null,
          s.atsUrl ?? null,
          now,
          now,
        );
      }
    });
  }

  async lookupCompany(nameOrAlias: string): Promise<CompanyDirectory | undefined> {
    const trimmed = nameOrAlias.trim();
    if (!trimmed) return undefined;

    const row = this.db
      .prepare(
        `SELECT * FROM companies 
         WHERE name = ? 
            OR EXISTS (SELECT 1 FROM json_each(companies.aliases_json) WHERE value = ?)
         LIMIT 1`,
      )
      .get(trimmed, trimmed) as any;

    if (!row) return undefined;

    return companyDirectorySchema.parse({
      id: row.id,
      name: row.name,
      aliases: JSON.parse(row.aliases_json || '[]'),
      campusUrl: row.campus_url ?? undefined,
      socialUrl: row.social_url ?? undefined,
      internshipUrl: row.internship_url ?? undefined,
      atsUrl: row.ats_url ?? undefined,
      status: row.status,
      lastSearchedAt: row.last_searched_at ?? undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  }

  async registerCompany(company: CompanyDirectoryInput): Promise<CompanyDirectory> {
    const input = companyDirectoryInputSchema.parse(company);
    const now = new Date().toISOString();

    return this.transaction(() => {
      const existing = this.db.prepare('SELECT * FROM companies WHERE name = ?').get(input.name) as any;

      if (existing) {
        const existingAliases: string[] = JSON.parse(existing.aliases_json || '[]');
        const mergedAliases = Array.from(new Set([...existingAliases, ...input.aliases]));

        this.db
          .prepare(
            `UPDATE companies SET 
               aliases_json = ?,
               campus_url = COALESCE(?, campus_url),
               social_url = COALESCE(?, social_url),
               internship_url = COALESCE(?, internship_url),
               ats_url = COALESCE(?, ats_url),
               updated_at = ?
             WHERE id = ?`,
          )
          .run(
            JSON.stringify(mergedAliases),
            input.campusUrl ?? null,
            input.socialUrl ?? null,
            input.internshipUrl ?? null,
            input.atsUrl ?? null,
            now,
            existing.id,
          );

        return companyDirectorySchema.parse({
          id: existing.id,
          name: existing.name,
          aliases: mergedAliases,
          campusUrl: input.campusUrl ?? existing.campus_url ?? undefined,
          socialUrl: input.socialUrl ?? existing.social_url ?? undefined,
          internshipUrl: input.internshipUrl ?? existing.internship_url ?? undefined,
          atsUrl: input.atsUrl ?? existing.ats_url ?? undefined,
          status: existing.status,
          createdAt: existing.created_at,
          updatedAt: now,
        });
      }

      const id = randomUUID();
      this.db
        .prepare(
          `INSERT INTO companies (id, name, aliases_json, campus_url, social_url, internship_url, ats_url, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'VERIFIED', ?, ?)`,
        )
        .run(
          id,
          input.name,
          JSON.stringify(input.aliases),
          input.campusUrl ?? null,
          input.socialUrl ?? null,
          input.internshipUrl ?? null,
          input.atsUrl ?? null,
          now,
          now,
        );

      return companyDirectorySchema.parse({
        id,
        name: input.name,
        aliases: input.aliases,
        campusUrl: input.campusUrl,
        socialUrl: input.socialUrl,
        internshipUrl: input.internshipUrl,
        atsUrl: input.atsUrl,
        status: 'VERIFIED',
        createdAt: now,
        updatedAt: now,
      });
    });
  }

  recordCompanyRole(item: CompanyRoleEvidence): void {
    const value = companyRoleEvidenceSchema.parse(item);
    this.db.prepare(`INSERT INTO company_role_evidence VALUES (?, ?, ?)
      ON CONFLICT(company, source) DO UPDATE SET payload=excluded.payload
      WHERE json_extract(excluded.payload,'$.observedAt') >= json_extract(payload,'$.observedAt')`)
      .run(value.company, value.source, JSON.stringify(value));
  }

  listCompanyRoles(): CompanyRoleEvidence[] {
    return this.db.prepare('SELECT payload FROM company_role_evidence ORDER BY json_extract(payload, \'$.observedAt\') DESC')
      .all().map(row => companyRoleEvidenceSchema.parse(JSON.parse(String(row.payload))));
  }

  getCruiseState(owner: string, role: string): CruiseState[] {
    return this.db.prepare('SELECT payload FROM user_cruise_state WHERE owner=? AND role=?')
      .all(owner, role).map(row => cruiseStateSchema.parse(JSON.parse(String(row.payload))));
  }

  saveCruiseState(owner: string, state: CruiseState): void {
    const value = cruiseStateSchema.parse(state);
    this.db.prepare(`INSERT INTO user_cruise_state VALUES (?,?,?,?)
      ON CONFLICT(owner,role,company) DO UPDATE SET payload=excluded.payload`)
      .run(owner, value.role, value.company, JSON.stringify(value));
  }

  async listCompanies(limit = 100): Promise<CompanyDirectory[]> {
    const rows = this.db.prepare('SELECT * FROM companies ORDER BY updated_at DESC LIMIT ?').all(limit) as any[];
    return rows.map((row) =>
      companyDirectorySchema.parse({
        id: row.id,
        name: row.name,
        aliases: JSON.parse(row.aliases_json || '[]'),
        campusUrl: row.campus_url ?? undefined,
        socialUrl: row.social_url ?? undefined,
        internshipUrl: row.internship_url ?? undefined,
        atsUrl: row.ats_url ?? undefined,
        status: row.status,
        lastSearchedAt: row.last_searched_at ?? undefined,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }),
    );
  }

  async getNextCompanyToSearch(cooldownMs = 0, nowMs = Date.now()): Promise<CompanyDirectory | undefined> {
    const row = (
      cooldownMs > 0
        ? this.db
            .prepare(
              `SELECT * FROM companies 
               WHERE status = 'VERIFIED' 
                 AND (last_searched_at IS NULL OR last_searched_at <= ?)
               ORDER BY last_searched_at ASC NULLS FIRST 
               LIMIT 1`,
            )
            .get(new Date(nowMs - cooldownMs).toISOString())
        : this.db
            .prepare(
              `SELECT * FROM companies 
               WHERE status = 'VERIFIED' 
               ORDER BY last_searched_at ASC NULLS FIRST 
               LIMIT 1`,
            )
            .get()
    ) as any;
    if (!row) return undefined;
    return companyDirectorySchema.parse({
      id: row.id,
      name: row.name,
      aliases: JSON.parse(row.aliases_json || '[]'),
      campusUrl: row.campus_url ?? undefined,
      socialUrl: row.social_url ?? undefined,
      internshipUrl: row.internship_url ?? undefined,
      atsUrl: row.ats_url ?? undefined,
      status: row.status,
      lastSearchedAt: row.last_searched_at ?? undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  }

  async markCompanySearched(id: string, searchedAt = new Date().toISOString()): Promise<void> {
    this.db
      .prepare('UPDATE companies SET last_searched_at = ?, updated_at = ? WHERE id = ?')
      .run(searchedAt, searchedAt, id);
  }

  async getCompanyById(id: string): Promise<CompanyDirectory | undefined> {
    const row = this.db.prepare('SELECT * FROM companies WHERE id = ?').get(id) as any;
    if (!row) return undefined;
    return companyDirectorySchema.parse({
      id: row.id,
      name: row.name,
      aliases: JSON.parse(row.aliases_json || '[]'),
      campusUrl: row.campus_url ?? undefined,
      socialUrl: row.social_url ?? undefined,
      internshipUrl: row.internship_url ?? undefined,
      atsUrl: row.ats_url ?? undefined,
      status: row.status,
      lastSearchedAt: row.last_searched_at ?? undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  }

  async listPreferenceWeights(userId = 'default'): Promise<PreferenceWeight[]> {
    const rows = this.db.prepare(`SELECT target_type AS targetType, target_key AS targetKey, score,
      hard_block AS hardBlock, reason, updated_at AS updatedAt FROM preference_weights WHERE user_id = ?`).all(userId);
    return rows.map(row => ({
      targetType: row.targetType as PreferenceWeight['targetType'], targetKey: String(row.targetKey),
      score: Number(row.score), hardBlock: !!row.hardBlock, reason: row.reason == null ? undefined : String(row.reason),
      updatedAt: String(row.updatedAt),
    }));
  }

  private applyWeights(userId: string, items: WeightAdjustment[]) {
    const read = this.db.prepare('SELECT score, hard_block FROM preference_weights WHERE user_id=? AND target_type=? AND target_key=?');
    const write = this.db.prepare(`INSERT INTO preference_weights
      (user_id,target_type,target_key,score,hard_block,reason,updated_at) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(user_id,target_type,target_key) DO UPDATE SET score=excluded.score,
        hard_block=excluded.hard_block, reason=excluded.reason, updated_at=excluded.updated_at`);
    for (const item of items) {
      const key = normalizeWeightKey(item.targetType, item.targetKey);
      const old = read.get(userId, item.targetType, key);
      const before = Number(old?.score ?? 0);
      const unlock = item.delta > 0 && item.hardBlock === false;
      const reset = unlock && (old?.hard_block || before <= -80);
      const score = Math.max(-100, Math.min(100, (reset ? Math.max(0, before) : before) + item.delta));
      const blocked = item.hardBlock === true || (!!old?.hard_block && !unlock);
      write.run(userId, item.targetType, key, score, Number(blocked), item.reason ?? null, new Date().toISOString());
    }
  }

  async adjustPreferenceWeights(owner: string | WeightAdjustment[], items?: WeightAdjustment[]) {
    const userId = typeof owner === 'string' ? owner : 'default';
    if (Array.isArray(owner)) items = owner;
    const validated = adjustPreferenceWeightInputSchema.parse({ items });
    this.transaction(() => this.applyWeights(userId, validated.items));
    return this.listPreferenceWeights(userId);
  }

  private recordAchievement(userId: string, jobId: string) {
    const row = this.db.prepare('SELECT payload FROM jobs WHERE id=? AND user_id=?').get(jobId, userId);
    if (row) this.applyWeights(userId, [{
      targetType: 'company', targetKey: JSON.parse(String(row.payload)).company, delta: 15, reason: 'ACHIEVED',
    }]);
  }

  async getLatestPreference(userId = 'default'): Promise<Preference | undefined> {
    const row = this.db
      .prepare('SELECT id, version, prompt_text, created_at, updated_at FROM preferences WHERE user_id = ? ORDER BY version DESC, updated_at DESC LIMIT 1')
      .get(userId) as any;
    if (!row) return undefined;
    return preferenceSchema.parse({
      id: row.id,
      version: Number(row.version),
      promptText: row.prompt_text,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  }

  async savePreference(preference: Preference, userId = 'default'): Promise<void> {
    const parsed = preferenceSchema.parse(preference);
    this.db
      .prepare(`
        INSERT INTO preferences (id, version, prompt_text, created_at, updated_at, user_id)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          version = excluded.version,
          prompt_text = excluded.prompt_text,
          updated_at = excluded.updated_at,
          user_id = excluded.user_id
      `)
      .run(parsed.id, parsed.version, parsed.promptText, parsed.createdAt, parsed.updatedAt, userId);
  }

  async getLatestResume(userId = 'default'): Promise<Resume | undefined> {
    const row = this.db
      .prepare('SELECT id, version, content, is_active, created_at, updated_at FROM resumes WHERE user_id = ? AND is_active = 1 ORDER BY version DESC, updated_at DESC LIMIT 1')
      .get(userId) as any;
    if (!row) return undefined;
    const resume = resumeSchema.parse({
      id: row.id,
      version: Number(row.version),
      content: row.content,
      isActive: Boolean(row.is_active),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
    // 仅在主简历正文一致时复用分析。内部特征不扩展对外 Resume 契约。
    const primary = this.listResumeLibrary(userId)[0];
    if (primary?.content === resume.content && !/工程定位偏向|已完成简历内容解析/.test(primary.summary)) {
      const { direction, fitRoles, tags, fileName } = primary;
      Object.defineProperty(resume, 'analysis', { value: { direction, fitRoles, tags, fileName } });
    }
    return resume;
  }

  refreshResumeAnalysis(userId: string, id: string, analysis: import('./resume-analyzer.js').ResumeAnalysisResult) {
    this.db.prepare(`UPDATE resume_library SET direction=?, score=?, summary=?, fit_roles_json=?,
      target_companies=?, tags_json=?, updated_at=? WHERE user_id=? AND id=?`)
      .run(analysis.direction, analysis.score, analysis.summary, JSON.stringify(analysis.fitRoles),
        analysis.targetCompanies, JSON.stringify(analysis.tags), new Date().toISOString(), userId, id);
  }

  async saveResume(resume: Resume, userId = 'default'): Promise<void> {
    const parsed = resumeSchema.parse(resume);
    this.db
      .prepare(`
        INSERT INTO resumes (id, version, content, is_active, created_at, updated_at, user_id)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          version = excluded.version,
          content = excluded.content,
          is_active = excluded.is_active,
          updated_at = excluded.updated_at,
          user_id = excluded.user_id
      `)
      .run(parsed.id, parsed.version, parsed.content, parsed.isActive ? 1 : 0, parsed.createdAt, parsed.updatedAt, userId);
  }

  private mapResumeLibraryRows(rows: any[]) {
    return rows.map((row, idx) => ({
      id: String(row.id),
      fileName: String(row.file_name),
      fileSizeBytes: Number(row.file_size_bytes ?? 0),
      hasPdf: Boolean(row.pdf_path),
      pdfPath: row.pdf_path ? String(row.pdf_path) : undefined,
      direction: String(row.direction || '通用方向'),
      score: Number(row.score ?? 85),
      summary: String(row.summary || ''),
      fitRoles: JSON.parse(row.fit_roles_json || '[]') as string[],
      targetCompanies: String(row.target_companies || ''),
      tags: JSON.parse(row.tags_json || '[]') as string[],
      content: String(row.content || ''),
      sortOrder: idx,
      isPrimary: idx === 0,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    }));
  }

  listResumeLibrary(userId = 'default') {
    const rows = this.db
      .prepare('SELECT * FROM resume_library WHERE user_id = ? ORDER BY sort_order ASC, created_at DESC')
      .all(userId) as any[];
    return this.mapResumeLibraryRows(rows);
  }

  getResumeLibraryItem(id: string, userId = 'default') {
    const all = this.listResumeLibrary(userId);
    return all.find((item) => item.id === id);
  }

  private async syncPrimaryToResumesTable(userId: string) {
    const all = this.listResumeLibrary(userId);
    const top = all[0];
    if (!top) return;
    const current = await this.getLatestResume(userId);
    const now = new Date().toISOString();
    await this.saveResume(
      {
        id: current?.id ?? randomUUID(),
        version: (current?.version ?? 0) + 1,
        createdAt: current?.createdAt ?? now,
        updatedAt: now,
        content: top.content,
        isActive: true,
      },
      userId,
    );
  }

  async addResumeLibraryItem(
    input: {
      id?: string;
      fileName: string;
      fileSizeBytes: number;
      pdfPath?: string;
      direction: string;
      score: number;
      summary: string;
      fitRoles: string[];
      targetCompanies: string;
      tags: string[];
      content: string;
      makePrimary?: boolean;
    },
    userId = 'default',
  ) {
    const itemId = input.id ?? randomUUID();
    const now = new Date().toISOString();
    const existing = this.listResumeLibrary(userId);
    const shouldBeTop = input.makePrimary !== false || existing.length === 0;

    this.transaction(() => {
      if (shouldBeTop) {
        this.db.prepare('UPDATE resume_library SET sort_order = sort_order + 1 WHERE user_id = ?').run(userId);
      }
      const sortOrder = shouldBeTop ? 0 : existing.length;
      this.db
        .prepare(`
          INSERT INTO resume_library (
            id, user_id, file_name, file_size_bytes, pdf_path, direction, score, summary,
            fit_roles_json, target_companies, tags_json, content, sort_order, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          itemId,
          userId,
          input.fileName,
          input.fileSizeBytes,
          input.pdfPath ?? null,
          input.direction,
          Math.max(0, Math.min(100, Math.round(input.score))),
          input.summary,
          JSON.stringify(input.fitRoles),
          input.targetCompanies,
          JSON.stringify(input.tags),
          input.content.slice(0, 30000),
          sortOrder,
          now,
          now,
        );
    });

    await this.syncPrimaryToResumesTable(userId);
    return this.getResumeLibraryItem(itemId, userId)!;
  }

  async reorderResumeLibrary(orderedIds: string[], userId = 'default') {
    const existing = this.listResumeLibrary(userId);
    const existingIds = new Set(existing.map((item) => item.id));
    const validOrdered = orderedIds.filter((id) => existingIds.has(id));
    const remaining = existing.map((item) => item.id).filter((id) => !validOrdered.includes(id));
    const finalOrder = [...validOrdered, ...remaining];
    const now = new Date().toISOString();

    this.transaction(() => {
      const stmt = this.db.prepare('UPDATE resume_library SET sort_order = ?, updated_at = ? WHERE id = ? AND user_id = ?');
      finalOrder.forEach((id, idx) => {
        stmt.run(idx, now, id, userId);
      });
    });

    await this.syncPrimaryToResumesTable(userId);
    return this.listResumeLibrary(userId);
  }

  async setPrimaryResume(id: string, userId = 'default') {
    const existing = this.listResumeLibrary(userId);
    if (!existing.some((item) => item.id === id)) {
      throw new Error('RESUME_NOT_FOUND');
    }
    const orderedIds = [id, ...existing.filter((item) => item.id !== id).map((item) => item.id)];
    return this.reorderResumeLibrary(orderedIds, userId);
  }

  async deleteResumeLibraryItem(id: string, userId = 'default') {
    const target = this.getResumeLibraryItem(id, userId);
    if (!target) return { deleted: false, pdfPath: undefined as string | undefined, resumes: this.listResumeLibrary(userId) };
    this.db.prepare('DELETE FROM resume_library WHERE id = ? AND user_id = ?').run(id, userId);
    const remaining = this.listResumeLibrary(userId);
    const now = new Date().toISOString();
    this.transaction(() => {
      const stmt = this.db.prepare('UPDATE resume_library SET sort_order = ?, updated_at = ? WHERE id = ? AND user_id = ?');
      remaining.forEach((item, idx) => {
        stmt.run(idx, now, item.id, userId);
      });
    });
    await this.syncPrimaryToResumesTable(userId);
    return { deleted: true, pdfPath: target.pdfPath, resumes: this.listResumeLibrary(userId) };
  }

  getModelConfig(userId = 'default'):
    | {
        protocol: 'Response' | 'Chat-Completetions' | 'Anthropic Messeages';
        baseUrl: string;
        model: string;
        key: string;
        updatedAt: string;
      }
    | undefined {
    const row = this.db
      .prepare('SELECT protocol, base_url, model, api_key, updated_at FROM model_configs WHERE user_id = ?')
      .get(userId) as
      | { protocol: string; base_url: string; model: string; api_key: string; updated_at: string }
      | undefined;
    if (!row) return undefined;
    const protocol =
      row.protocol === 'Response' ||
      row.protocol === 'Chat-Completetions' ||
      row.protocol === 'Anthropic Messeages'
        ? row.protocol
        : 'Chat-Completetions';
    return {
      protocol,
      baseUrl: row.base_url,
      model: row.model,
      key: row.api_key,
      updatedAt: row.updated_at,
    };
  }

  saveModelConfig(
    config: {
      protocol: 'Response' | 'Chat-Completetions' | 'Anthropic Messeages';
      baseUrl: string;
      model: string;
      key: string;
    },
    userId = 'default',
  ): void {
    const now = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO model_configs (user_id, protocol, base_url, model, api_key, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          protocol = excluded.protocol,
          base_url = excluded.base_url,
          model = excluded.model,
          api_key = excluded.api_key,
          updated_at = excluded.updated_at
      `)
      .run(userId, config.protocol, config.baseUrl, config.model, config.key, now);
  }

  createUser(username: string, password: string): { id: string; username: string; createdAt: string } {
    const normalized = username.trim();
    const existing = this.db.prepare('SELECT id FROM users WHERE username = ?').get(normalized);
    if (existing) {
      throw new Error('USER_EXISTS');
    }
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    const salt = randomBytes(16).toString('hex');
    const derived = scryptSync(password, salt, 64).toString('hex');
    const passwordHash = `${salt}:${derived}`;
    this.db
      .prepare('INSERT INTO users (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)')
      .run(id, normalized, passwordHash, createdAt);
    return { id, username: normalized, createdAt };
  }

  verifyUser(username: string, password: string): { id: string; username: string; createdAt: string } | undefined {
    const row = this.db
      .prepare('SELECT id, username, password_hash, created_at FROM users WHERE username = ?')
      .get(username.trim()) as
      | { id: string; username: string; password_hash: string; created_at: string }
      | undefined;
    if (!row) return undefined;
    const [salt, storedHex] = row.password_hash.split(':');
    if (!salt || !storedHex) return undefined;
    const derived = scryptSync(password, salt, 64);
    const stored = Buffer.from(storedHex, 'hex');
    if (derived.length !== stored.length || !timingSafeEqual(derived, stored)) {
      return undefined;
    }
    return { id: row.id, username: row.username, createdAt: row.created_at };
  }

  listUsers(): Array<{ id: string; username: string }> {
    const rows = this.db.prepare("SELECT id, username FROM users WHERE id != 'guest'").all() as Array<{
      id: string;
      username: string;
    }>;
    return rows;
  }

  createUserSession(userId: string, ttlMs = 7 * 24 * 60 * 60 * 1000): { token: string; expiresAt: string } {
    const token = randomBytes(32).toString('hex');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const now = Date.now();
    const createdAt = new Date(now).toISOString();
    const expiresAt = new Date(now + ttlMs).toISOString();
    this.db
      .prepare('INSERT INTO user_sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run(tokenHash, userId, expiresAt, createdAt);
    return { token, expiresAt };
  }

  getUserBySessionToken(token: string): { id: string; username: string; createdAt: string } | undefined {
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const row = this.db
      .prepare(`
        SELECT u.id, u.username, u.created_at, s.expires_at
        FROM user_sessions s
        JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ?
      `)
      .get(tokenHash) as
      | { id: string; username: string; created_at: string; expires_at: string }
      | undefined;
    if (!row) return undefined;
    if (Date.parse(row.expires_at) <= Date.now()) {
      this.db.prepare('DELETE FROM user_sessions WHERE token_hash = ?').run(tokenHash);
      return undefined;
    }
    return { id: row.id, username: row.username, createdAt: row.created_at };
  }

  deleteUserSession(token: string): void {
    const tokenHash = createHash('sha256').update(token).digest('hex');
    this.db.prepare('DELETE FROM user_sessions WHERE token_hash = ?').run(tokenHash);
  }

  revokeUserSessions(userId: string): void {
    this.db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(userId);
  }

  hasActiveSession(userId: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM user_sessions WHERE user_id = ? AND expires_at > ? LIMIT 1')
      .get(userId, new Date().toISOString());
  }

  cancelUserTasks(userId: string): void {
    this.transaction(() => {
      const rows = this.db.prepare(`SELECT id FROM runtime_records
        WHERE kind = 'task' AND user_id = ? AND json_extract(payload, '$.status') IN ('QUEUED', 'RUNNING')`).all(userId);
      const now = new Date().toISOString();
      for (const row of rows) {
        const task = this.requireTask(String(row.id));
        if (task.status === 'RUNNING' && task.lastRunId) {
          const run = this.read('run', task.lastRunId, runSchema);
          if (run && !run.finishedAt) {
            this.write('run', runSchema.parse({ ...run, version: run.version + 1, updatedAt: now,
              finishedAt: now, error: 'SESSION_ENDED' }));
          }
        }
        this.write('task', taskSchema.parse({ ...task, version: task.version + 1, updatedAt: now,
          status: 'CANCELLED', leaseUntil: undefined, error: 'SESSION_ENDED' }));
      }
    });
  }

  async getSession(sessionId: string, userId = 'default'): Promise<Session | undefined> {
    const row = this.db
      .prepare('SELECT payload FROM sessions WHERE id = ? AND user_id = ?')
      .get(sessionId, userId) as { payload: string } | undefined;
    if (!row) return undefined;
    return sessionSchema.parse(JSON.parse(row.payload));
  }

  async saveSession(session: Session, userId = 'default'): Promise<void> {
    const parsed = sessionSchema.parse(session);
    this.db
      .prepare(`
        INSERT INTO sessions (id, payload, updated_at, user_id)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          payload = excluded.payload,
          updated_at = excluded.updated_at,
          user_id = excluded.user_id
      `)
      .run(parsed.id, JSON.stringify(parsed), parsed.updatedAt, userId);
  }

  async listSessions(userId = 'default'): Promise<Session[]> {
    const rows = this.db
      .prepare('SELECT payload FROM sessions WHERE user_id = ? ORDER BY updated_at DESC')
      .all(userId) as Array<{ payload: string }>;
    return rows.map((r) => sessionSchema.parse(JSON.parse(r.payload)));
  }

  codexSessionIds(userId: string) {
    return this.db.prepare('SELECT session_id FROM codex_threads WHERE user_id=?').all(userId)
      .map(row => String(row.session_id));
  }

  getCodexThread(userId: string, sessionId: string) {
    return this.db.prepare(`SELECT thread_id AS codexThreadId, cwd, model_slug AS modelSlug,
      reasoning_effort AS reasoningEffort, last_synced_seq AS lastSyncedSeq FROM codex_threads WHERE user_id=? AND session_id=?`)
      .get(userId, sessionId) as { codexThreadId: string; lastSyncedSeq: number; cwd: string; modelSlug: string; reasoningEffort: string } | undefined;
  }

  saveCodexThread(userId: string, sessionId: string, threadId: string, cwd: string, model: string, effort: string) {
    this.db.prepare(`INSERT INTO codex_threads (user_id, session_id, thread_id, cwd, model_slug, reasoning_effort)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, session_id) DO UPDATE SET
      last_synced_seq=CASE WHEN thread_id=excluded.thread_id THEN last_synced_seq ELSE 0 END,
      thread_id=excluded.thread_id, cwd=excluded.cwd, model_slug=excluded.model_slug, reasoning_effort=excluded.reasoning_effort`)
      .run(userId, sessionId, threadId, cwd, model, effort);
  }

  codexHistory(userId: string, sessionId: string, after: number) {
    const rows = this.db.prepare(`SELECT seq, payload FROM messages WHERE user_id=? AND session_id=? AND seq>? ORDER BY seq`)
      .all(userId, sessionId, after) as { seq: number; payload: string }[];
    return rows.map(row => ({ seq: row.seq, message: messageSchema.parse(JSON.parse(row.payload)) }));
  }

  markCodexSynced(userId: string, sessionId: string, threadId: string, seq: number) {
    this.db.prepare(`UPDATE codex_threads SET last_synced_seq=max(last_synced_seq, ?)
      WHERE user_id=? AND session_id=? AND thread_id=?`).run(seq, userId, sessionId, threadId);
  }

  async getMessages(sessionId: string, limit = 100, userId = 'default'): Promise<Message[]> {
    const rows = this.db
      .prepare('SELECT payload FROM messages WHERE session_id = ? AND user_id = ? ORDER BY seq ASC LIMIT ?')
      .all(sessionId, userId, limit) as Array<{ payload: string }>;
    return rows.map((r) => messageSchema.parse(JSON.parse(r.payload)));
  }

  async listAllMessages(limit = 200, userId = 'default'): Promise<Message[]> {
    const rows = this.db
      .prepare(`SELECT payload FROM (SELECT payload, rowid AS position FROM messages WHERE user_id = ?
        ORDER BY rowid DESC LIMIT ?) ORDER BY position`)
      .all(userId, limit) as Array<{ payload: string }>;
    return rows.map((r) => messageSchema.parse(JSON.parse(r.payload)));
  }

  async appendMessage(message: Message, userId = 'default'): Promise<void> {
    const parsed = messageSchema.parse(message);
    const row = this.db
      .prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM messages WHERE session_id = ? AND user_id = ?')
      .get(parsed.sessionId, userId) as { max_seq: number } | undefined;
    const nextSeq = Number(row?.max_seq ?? 0) + 1;
    this.db
      .prepare(`
        INSERT INTO messages (id, session_id, seq, payload, created_at, user_id)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          payload = excluded.payload,
          user_id = excluded.user_id
      `)
      .run(parsed.id, parsed.sessionId, nextSeq, JSON.stringify(parsed), parsed.createdAt, userId);
  }

  async appendEvent(input: {
    type: string;
    entityKind: string;
    entityId: string;
    version: number;
    data: unknown;
    createdAt?: string;
    userId?: string;
  }) {
    const id = randomUUID();
    const at = input.createdAt ?? new Date().toISOString();
    const userId = input.userId ?? 'default';
    const info = this.db
      .prepare(`
        INSERT INTO sync_events (id, type, entity_kind, entity_id, version, created_at, data_json, user_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(id, input.type, input.entityKind, input.entityId, input.version, at, JSON.stringify(input.data), userId);
    const cursor = Number(info.lastInsertRowid);
    return syncEventOutput.parse({
      cursor,
      type: input.type,
      entityKind: input.entityKind,
      entityId: input.entityId,
      at,
      data: input.data,
    });
  }

  async listEvents(afterCursor = 0, userId = 'default') {
    const rows = this.db
      .prepare('SELECT seq, type, entity_kind, entity_id, created_at, data_json FROM sync_events WHERE seq > ? AND user_id = ? ORDER BY seq ASC')
      .all(afterCursor, userId) as Array<{
        seq: number;
        type: string;
        entity_kind: string;
        entity_id: string;
        created_at: string;
        data_json: string;
      }>;
    return rows.map((r) =>
      syncEventOutput.parse({
        cursor: Number(r.seq),
        type: r.type,
        entityKind: r.entity_kind,
        entityId: r.entity_id,
        at: r.created_at,
        data: JSON.parse(r.data_json),
      }),
    );
  }

  forUser(userId: string): SqliteStore {
    const target = this;
    return new Proxy(target, {
      get(obj, prop, receiver) {
        if (prop === 'listPreferenceWeights') return () => obj.listPreferenceWeights(userId);
        if (prop === 'adjustPreferenceWeights') return (id: string | WeightAdjustment[], items?: WeightAdjustment[]) =>
          obj.adjustPreferenceWeights(userId, Array.isArray(id) ? id : items);
        if (prop === 'updateRecommendationStatus') return (id: string, status: RecommendationStatus) =>
          obj.updateRecommendationStatus(id, status, userId);
        if (prop === 'getLatestPreference') return () => obj.getLatestPreference(userId);
        if (prop === 'savePreference') return (pref: Preference) => obj.savePreference(pref, userId);
        if (prop === 'getLatestResume') return () => obj.getLatestResume(userId);
        if (prop === 'listResumeLibrary') return () => obj.listResumeLibrary(userId);
        if (prop === 'saveResume') return (res: Resume) => obj.saveResume(res, userId);
        if (prop === 'getSession') return (sessionId: string) => obj.getSession(sessionId, userId);
        if (prop === 'saveSession') return (session: Session) => obj.saveSession(session, userId);
        if (prop === 'listSessions') return () => obj.listSessions(userId);
        if (prop === 'getMessages') return (sessionId: string, limit?: number) => obj.getMessages(sessionId, limit, userId);
        if (prop === 'listAllMessages') return (limit?: number) => obj.listAllMessages(limit, userId);
        if (prop === 'appendMessage') return (msg: Message) => obj.appendMessage(msg, userId);
        if (prop === 'claimNextTask') return (types: TaskType[], duration: number) => obj.claimNextTask(types, duration, userId);
        if (prop === 'createTask') return (input: Parameters<RuntimeStorePort['createTask']>[0]) => obj.createTask(input, userId);
        if (prop === 'listTasksByUser') return (limit?: number) => obj.listTasksByUser(userId, limit);
        if (prop === 'saveRecommendations') return (items: Recommendation[]) => obj.saveRecommendations(items, userId);
        if (prop === 'listRecommendations') return (options?: { status?: RecommendationStatus; limit?: number; includeDismissed?: boolean }) => obj.listRecommendations(options, userId);
        if (prop === 'dismissRecommendations') return (jobIds: string[]) => obj.dismissRecommendations(jobIds, userId);
        if (prop === 'upsertJob') return (job: Job) => obj.upsertJob(job, userId);
        if (prop === 'saveJobs') return (jobs: Job[]) => obj.saveJobs(jobs, userId);
        if (prop === 'recallJobs') return (query: JobQuery) => obj.recallJobs(query, userId);
        if (prop === 'recallJobsPage') return (query: { status?: 'ALL' | 'OPEN' | 'CLOSED'; keyword?: string; limit?: number; offset?: number }) => obj.recallJobsPage(query, userId);
        if (prop === 'getJobById') return (id: string) => obj.getJobById(id, userId);
        if (prop === 'recordDislikeSignals') return (items: Array<{ jobId: string; reason?: string }>, threshold?: number) => obj.recordDislikeSignals(items, userId, threshold);
        if (prop === 'getCruiseSettings') return () => obj.getCruiseSettings(userId);
        if (prop === 'saveCruiseSettings') return (patch: Record<string, unknown>) => obj.saveCruiseSettings(patch, userId);
        if (prop === 'listInterviewBank') return () => obj.listInterviewBank(userId);
        if (prop === 'listCompanyJobTags') return (companyId: string) => obj.listCompanyJobTags(companyId);
        if (prop === 'upsertCompanyJobTag') return (companyId: string, entry: Parameters<SqliteStore['upsertCompanyJobTag']>[1]) => obj.upsertCompanyJobTag(companyId, entry);
        if (prop === 'getInterviewCampaign') return (company: string, jobTitle: string, jobTags?: string[]) => obj.getInterviewCampaign(userId, company, jobTitle, jobTags);
        if (prop === 'upsertInterviewCampaign') return (campaign: InterviewCampaign, posts: any[]) => obj.upsertInterviewCampaign(userId, campaign, posts);
        if (prop === 'updateInterviewQuestionMastery') return (id: string, mastery: InterviewQuestion['mastery']) => obj.updateInterviewQuestionMastery(userId, id, mastery);
        const val = Reflect.get(obj, prop, receiver);
        return typeof val === 'function' ? val.bind(obj) : val;
      },
    });
  }

  resolveInterviewCompanyId(name: string): string {
    const normalized = name.trim();
    const row = this.db.prepare('SELECT id FROM companies WHERE name=? OR EXISTS (SELECT 1 FROM json_each(aliases_json) WHERE value=?) LIMIT 1').get(normalized, normalized) as { id?: string } | undefined;
    if (row?.id) return row.id;
    const id = `company_${createHash('sha256').update(normalized.toLowerCase()).digest('hex').slice(0, 24)}`;
    const now = new Date().toISOString();
    this.db.prepare('INSERT OR IGNORE INTO companies (id,name,aliases_json,status,created_at,updated_at) VALUES (?,?,?,\'CANDIDATE\',?,?)').run(id, normalized, '[]', now, now);
    return id;
  }

  listCompanyJobTags(companyId: string) {
    return (this.db.prepare('SELECT job_tag, display_name, aliases_json, keywords_json, evidence_count FROM company_job_tags WHERE company_id=? ORDER BY evidence_count DESC, job_tag ASC').all(companyId) as any[]).map(row => ({
      jobTag: row.job_tag,
      displayName: row.display_name,
      aliases: JSON.parse(row.aliases_json || '[]'),
      keywords: JSON.parse(row.keywords_json || '[]'),
      evidenceCount: Number(row.evidence_count ?? 0),
    }));
  }

  upsertCompanyJobTag(companyId: string, entry: { jobTag: string; displayName?: string; rawJobTitle: string; keywords?: string[]; evidenceDelta?: number }) {
    const now = new Date().toISOString();
    const existing = this.db.prepare('SELECT aliases_json, keywords_json, evidence_count, display_name FROM company_job_tags WHERE company_id=? AND job_tag=?').get(companyId, entry.jobTag) as any;
    const aliases = Array.from(new Set([...(existing ? JSON.parse(existing.aliases_json || '[]') : []), entry.rawJobTitle].filter(Boolean)));
    const keywords = Array.from(new Set([...(existing ? JSON.parse(existing.keywords_json || '[]') : []), ...(entry.keywords ?? [])].filter(Boolean)));
    const evidenceDelta = entry.evidenceDelta ?? 1;
    const createdAt = existing ? String(existing.created_at ?? now) : now;
    this.db.prepare(`
      INSERT INTO company_job_tags (company_id, job_tag, display_name, aliases_json, keywords_json, evidence_count, last_evidence_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(company_id, job_tag) DO UPDATE SET
        display_name=excluded.display_name,
        aliases_json=excluded.aliases_json,
        keywords_json=excluded.keywords_json,
        evidence_count=company_job_tags.evidence_count + excluded.evidence_count,
        last_evidence_at=excluded.last_evidence_at,
        updated_at=excluded.updated_at
    `).run(companyId, entry.jobTag, entry.displayName ?? existing?.display_name ?? entry.jobTag, JSON.stringify(aliases), JSON.stringify(keywords), evidenceDelta, now, createdAt, now);
    return this.listCompanyJobTags(companyId).find(item => item.jobTag === entry.jobTag);
  }

  listInterviewBank(userId = 'default') {
    const campaigns = (this.db.prepare("SELECT * FROM interview_campaigns WHERE user_id=? AND COALESCE(relevance_status,'accepted')='accepted' ORDER BY synced_at DESC").all(userId) as any[]).map(r => interviewCampaignSchema.parse({ company:r.company, jobTitle:r.job_title, companyId:r.company_id ?? undefined, jobTags:JSON.parse(r.job_tags_json || '[]'), primaryJobTag:r.primary_job_tag ?? undefined, writtenTestSummary:r.written_test_summary ?? undefined, writtenTestPassHint:r.written_test_pass_hint ?? undefined, roundHints:JSON.parse(r.round_hints_json), heatmap:JSON.parse(r.heatmap_json), questions:[] , syncedAt:r.synced_at }));
    const questions = (this.db.prepare("SELECT * FROM interview_questions WHERE user_id=? AND COALESCE(relevance_status,'accepted')='accepted' ORDER BY updated_at DESC").all(userId) as any[]).map(r => interviewQuestionSchema.parse({ id:r.id, company:r.company, jobTitle:r.job_title, companyId:r.company_id ?? undefined, jobTags:JSON.parse(r.job_tags_json || '[]'), primaryJobTag:r.primary_job_tag ?? undefined, sourcePostId:r.source_post_id ?? undefined, evidenceSpan:r.evidence_span ?? undefined, provenance:r.provenance ?? undefined, relevanceStatus:r.relevance_status ?? 'accepted', round:r.round, category:r.category, question:r.question, answerOutline:r.answer_outline, frequency:r.frequency, sources:JSON.parse(r.sources_json), mastery:r.mastery, updatedAt:r.updated_at }));
    for (const c of campaigns) c.questions = questions.filter(q => q.company === c.company && q.jobTitle === c.jobTitle);
    return { campaigns, questions };
  }
  getInterviewCampaign(userId: string, company: string, jobTitle: string, jobTags?: string[]) {
    const bank = this.listInterviewBank(userId);
    const exact = bank.campaigns.find(c => c.company === company && c.jobTitle === jobTitle && c.questions.length > 0);
    if (exact) return exact;
    if (!jobTags?.length) return bank.campaigns.find(c => c.company === company && c.jobTitle === jobTitle);
    const companyId = this.resolveInterviewCompanyId(company);
    const tagSet = new Set(jobTags.map(t => t.toLowerCase()));
    const byCompanyAndTag = bank.campaigns.find(c =>
      c.questions.length > 0
      && (c.companyId === companyId || c.company.toLowerCase() === company.trim().toLowerCase())
      && (c.jobTags ?? []).some(t => tagSet.has(t.toLowerCase())),
    );
    if (byCompanyAndTag) return byCompanyAndTag;
    const matchedQuestions = bank.questions.filter(q =>
      (q.companyId === companyId || q.company.toLowerCase() === company.trim().toLowerCase())
      && (q.jobTags ?? []).some(t => tagSet.has(t.toLowerCase())),
    );
    if (!matchedQuestions.length) return undefined;
    const heat = new Map<string, { written: number; round1: number; round2: number; hr: number }>();
    for (const q of matchedQuestions) {
      const counts = heat.get(q.category) ?? { written: 0, round1: 0, round2: 0, hr: 0 };
      counts[q.round] += Math.max(1, q.frequency);
      heat.set(q.category, counts);
    }
    return interviewCampaignSchema.parse({
      company,
      jobTitle,
      companyId,
      jobTags,
      primaryJobTag: jobTags[0],
      writtenTestSummary: '已直接命中本地面试库同公司同方向缓存题库。',
      writtenTestPassHint: '优先准备高频核心真题。',
      roundHints: { written: '笔试编程与基础题', round1: '专业基础与项目追问', round2: '业务深挖与综合场景', hr: '动机、沟通与综合素养' },
      heatmap: [...heat.entries()].map(([topic, counts]) => ({ topic, counts })),
      questions: matchedQuestions,
      syncedAt: matchedQuestions[0]?.updatedAt ?? new Date().toISOString(),
    });
  }
  upsertInterviewCampaign(userId: string, campaign: InterviewCampaign, posts: any[]) {
    const c = interviewCampaignSchema.parse(campaign); const now = c.syncedAt ?? new Date().toISOString();
    const companyId = c.companyId ?? this.resolveInterviewCompanyId(c.company);
    this.transaction(() => { const tagUpsert = this.db.prepare("INSERT INTO company_job_tags (company_id,job_tag,display_name,aliases_json,keywords_json,evidence_count,last_evidence_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(company_id,job_tag) DO UPDATE SET aliases_json=excluded.aliases_json,keywords_json=excluded.keywords_json,evidence_count=company_job_tags.evidence_count+excluded.evidence_count,last_evidence_at=excluded.last_evidence_at,updated_at=excluded.updated_at"); for (const tag of c.jobTags ?? []) { const existing = this.db.prepare("SELECT aliases_json,keywords_json FROM company_job_tags WHERE company_id=? AND job_tag=?").get(companyId, tag) as any; const aliases = Array.from(new Set([...(existing ? JSON.parse(existing.aliases_json || "[]") : []), c.jobTitle])); const keywords = Array.from(new Set([...(existing ? JSON.parse(existing.keywords_json || "[]") : []), tag, c.jobTitle])); tagUpsert.run(companyId, tag, tag, JSON.stringify(aliases), JSON.stringify(keywords), posts.length, now, now, now); } const p = this.db.prepare("INSERT INTO interview_posts (id,user_id,source,source_url,company,job_title,title,content,content_hash,fetched_at,company_id,raw_job_title,job_tags_json,primary_job_tag,company_match_status,job_match_status,relevance_status,evidence_json,classified_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id,source_url) DO UPDATE SET content=excluded.content,title=excluded.title,content_hash=excluded.content_hash,fetched_at=excluded.fetched_at,company_id=excluded.company_id,job_tags_json=excluded.job_tags_json,primary_job_tag=excluded.primary_job_tag,relevance_status=excluded.relevance_status,evidence_json=excluded.evidence_json,classified_at=excluded.classified_at"); for (const x of posts) p.run(x.id,userId,x.source,x.sourceUrl,c.company,c.jobTitle,x.title,x.content,x.contentHash,x.fetchedAt,companyId,c.jobTitle,JSON.stringify(c.jobTags ?? []),c.primaryJobTag ?? null, 'exact','exact','accepted','{}',now);
      this.db.prepare("INSERT INTO interview_campaigns (user_id,company,job_title,written_test_summary,written_test_pass_hint,round_hints_json,heatmap_json,synced_at,company_id,job_tags_json,primary_job_tag,relevance_status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id,company,job_title) DO UPDATE SET written_test_summary=excluded.written_test_summary,written_test_pass_hint=excluded.written_test_pass_hint,round_hints_json=excluded.round_hints_json,heatmap_json=excluded.heatmap_json,synced_at=excluded.synced_at,company_id=excluded.company_id,job_tags_json=excluded.job_tags_json,primary_job_tag=excluded.primary_job_tag,relevance_status=excluded.relevance_status").run(userId,c.company,c.jobTitle,c.writtenTestSummary??null,c.writtenTestPassHint??null,JSON.stringify(c.roundHints),JSON.stringify(c.heatmap),now,companyId,JSON.stringify(c.jobTags ?? []),c.primaryJobTag ?? null,'accepted');
       const q = this.db.prepare("INSERT INTO interview_questions (id,user_id,company,job_title,round,category,question,question_key,answer_outline,frequency,sources_json,mastery,updated_at,company_id,job_tags_json,primary_job_tag,source_post_id,evidence_span,provenance,relevance_status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id,company,job_title,question_key) DO UPDATE SET id=excluded.id,round=excluded.round,category=excluded.category,question=excluded.question,answer_outline=excluded.answer_outline,frequency=excluded.frequency,sources_json=excluded.sources_json,updated_at=excluded.updated_at,company_id=excluded.company_id,job_tags_json=excluded.job_tags_json,primary_job_tag=excluded.primary_job_tag,source_post_id=excluded.source_post_id,evidence_span=excluded.evidence_span,provenance=excluded.provenance,relevance_status=excluded.relevance_status"); for (const x of c.questions) { const key = createHash('sha256').update(x.question.trim().toLowerCase()).digest('hex'); const existing = this.db.prepare('SELECT id FROM interview_questions WHERE user_id=? AND company=? AND job_title=? AND question_key=?').get(userId,c.company,c.jobTitle,key) as any; const id = existing?.id ?? randomUUID(); q.run(id,userId,c.company,c.jobTitle,x.round,x.category,x.question,key,x.answerOutline,x.frequency,JSON.stringify(x.sources),x.mastery??'unprepared',now,companyId,JSON.stringify(x.jobTags ?? c.jobTags ?? []),x.primaryJobTag ?? c.primaryJobTag ?? null,x.sourcePostId ?? null,x.evidenceSpan ?? x.question,x.provenance ?? null,'accepted'); } });
    return this.getInterviewCampaign(userId,c.company,c.jobTitle)!;
  }
  updateInterviewQuestionMastery(userId: string, questionId: string, mastery: InterviewQuestion['mastery']) { this.db.prepare('UPDATE interview_questions SET mastery=?,updated_at=? WHERE id=? AND user_id=?').run(mastery,new Date().toISOString(),questionId,userId); return (this.db.prepare('SELECT * FROM interview_questions WHERE id=? AND user_id=?').get(questionId,userId) as any) ? this.listInterviewBank(userId).questions.find(q=>q.id===questionId) : undefined; }

  // RecommendationStorePort 实现
  async saveRecommendations(items: Recommendation[], userId = 'default'): Promise<void> {
    const values = items.map(item => recommendationSchema.parse(item));
    const insert = this.db.prepare(`
      INSERT INTO recommendations (id, job_id, task_id, score, reason, status, created_at, updated_at, user_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        score = excluded.score,
        reason = excluded.reason,
        status = excluded.status,
        updated_at = excluded.updated_at,
        user_id = excluded.user_id
    `);
    this.transaction(() => {
      for (const rec of values) {
        if (rec.status === 'ACHIEVED' && !this.db.prepare(
          "SELECT 1 FROM recommendations WHERE user_id=? AND job_id=? AND status='ACHIEVED'",
        ).get(userId, rec.jobId)) this.recordAchievement(userId, rec.jobId);
        insert.run(
          rec.id,
          rec.jobId,
          rec.taskId ?? null,
          rec.score,
          rec.reason,
          rec.status,
          rec.createdAt,
          rec.updatedAt,
          userId,
        );
      }
    });
  }

  async listRecommendations(
    options?: { status?: RecommendationStatus; limit?: number; includeDismissed?: boolean },
    userId = 'default',
  ): Promise<Recommendation[]> {
    if (options?.status !== undefined) recommendationStatusSchema.parse(options.status);
    if (options?.limit !== undefined && (!Number.isInteger(options.limit) || options.limit < 0)) throw new Error('INVALID_LIMIT');
    let sql = 'SELECT * FROM recommendations WHERE user_id = ?';
    const params: (string | number)[] = [userId];
    if (options?.status) {
      sql += ' AND status = ?';
      params.push(options.status);
    } else if (!options?.includeDismissed) {
      sql += " AND status != 'DISMISSED'";
    }
    sql += ' ORDER BY score DESC, created_at DESC, id ASC';
    if (options?.limit !== undefined) {
      sql += ' LIMIT ?';
      params.push(options.limit);
    }
    const rows = this.db.prepare(sql).all(...params) as any[];
    return rows.map((r) =>
      recommendationSchema.parse({
        id: r.id,
        version: 1,
        jobId: r.job_id,
        taskId: r.task_id ?? undefined,
        score: r.score,
        reason: r.reason,
        status: r.status,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      }),
    );
  }

  async dismissRecommendations(jobIds: string[], userId = 'default'): Promise<number> {
    if (jobIds.length === 0) return 0;
    const now = new Date().toISOString();
    const placeholders = jobIds.map(() => '?').join(',');
    const result = this.db
      .prepare(
        `UPDATE recommendations SET status = 'DISMISSED', updated_at = ? WHERE user_id = ? AND job_id IN (${placeholders}) AND status != 'DISMISSED'`,
      )
      .run(now, userId, ...jobIds);
    return Number(result.changes ?? 0);
  }

  async updateRecommendationStatus(id: string, status: RecommendationStatus, userId = 'default'): Promise<void> {
    recommendationStatusSchema.parse(status);
    this.transaction(() => {
      const row = this.db.prepare('SELECT job_id,status FROM recommendations WHERE id=? AND user_id=?').get(id, userId);
      if (!row) throw new Error(`Recommendation not found: ${id}`);
      if (status === row.status) return;
      this.db.prepare('UPDATE recommendations SET status=?, updated_at=? WHERE id=? AND user_id=?')
        .run(status, new Date().toISOString(), id, userId);
      if (status === 'ACHIEVED') this.recordAchievement(userId, String(row.job_id));
    });
  }

  async upsertJob(job: Job, userId = 'default'): Promise<void> {
    this.transaction(() => this.upsertJobInTransaction(job, userId));
  }

  async saveJobs(jobs: Job[], userId = 'default'): Promise<void> {
    this.transaction(() => {
      for (const job of jobs) {
        this.upsertJobInTransaction(job, userId);
      }
    });
  }

  private upsertJobInTransaction(job: Job, userId = 'default'): void {
    const value = jobSchema.parse(job);
      const byIdRow = this.db.prepare('SELECT payload FROM jobs WHERE id = ? AND user_id = ?').get(value.id, userId) as any;
      const byId = byIdRow ? (JSON.parse(byIdRow.payload) as Job) : undefined;

      let byKey: Job | undefined;
      if (value.platformJobId) {
        const byKeyRow = this.db
          .prepare('SELECT payload FROM jobs WHERE user_id = ? AND company = ? AND platform_job_id = ?')
          .get(userId, value.company, value.platformJobId) as any;
        if (byKeyRow) byKey = JSON.parse(byKeyRow.payload) as Job;
      }

      const byHashRow = this.db
        .prepare('SELECT payload FROM jobs WHERE user_id = ? AND content_hash = ?')
        .get(userId, value.contentHash) as any;
      const byHash = byHashRow ? (JSON.parse(byHashRow.payload) as Job) : undefined;

      if (byHash) {
        if (byId && byHash.id !== byId.id) {
          throw new Error('JOB_IDENTITY_CONFLICT');
        }
        if (byKey && byHash.id !== byKey.id) {
          throw new Error('JOB_IDENTITY_CONFLICT');
        }
      }

      if (byKey && byId && byKey.id !== byId.id) {
        throw new Error('JOB_IDENTITY_CONFLICT');
      }

      const existing = byKey ?? byHash ?? byId;
      if (existing) {
        const merged: Job = {
          ...value,
          id: existing.id,
          createdAt: existing.createdAt,
        };
        this.db.prepare('UPDATE jobs SET payload = ? WHERE id = ? AND user_id = ?').run(JSON.stringify(merged), existing.id, userId);
      } else {
        this.db.prepare('INSERT INTO jobs (id, payload, user_id) VALUES (?, ?, ?)').run(value.id, JSON.stringify(value), userId);
      }
  }

  async recallJobs(query: JobQuery, userId = 'default'): Promise<Job[]> {
    const value = jobQuerySchema.parse(query);
    const conditions: string[] = ['user_id = ?'];
    const parameters: (string | number)[] = [userId];
    if (value.id) {
      conditions.push('id = ?');
      parameters.push(value.id);
    }
    if (value.company) {
      conditions.push('company = ?');
      parameters.push(value.company);
    }
    if (value.status !== 'ALL') {
      conditions.push('status = ?');
      parameters.push(value.status);
    }
    if (value.location) {
      conditions.push("EXISTS (SELECT 1 FROM json_each(jobs.payload, '$.locations') WHERE instr(value, ?) > 0)");
      parameters.push(value.location);
    }
    if (value.keyword) {
      conditions.push('(instr(lower(title), lower(?)) > 0 OR instr(lower(company), lower(?)) > 0 OR instr(lower(text), lower(?)) > 0)');
      parameters.push(value.keyword, value.keyword, value.keyword);
    }
    return this.db
      .prepare(
        `SELECT payload FROM jobs WHERE ${conditions.join(' AND ')}
         ORDER BY julianday(updated_at) DESC, id LIMIT ? OFFSET ?`,
      )
      .all(...parameters, value.limit, value.offset)
      .map((row) => jobSchema.parse(JSON.parse(String(row.payload))));
  }

  async recallJobsPage(
    query: { status?: 'ALL' | 'OPEN' | 'CLOSED'; keyword?: string; limit?: number; offset?: number },
    userId = 'default',
    score?: (job: Job) => number,
  ): Promise<{ items: Job[]; total: number; openCount: number; closedCount: number }> {
    const status = query.status ?? 'ALL';
    const keyword = (query.keyword ?? '').trim();
    const limit = Math.min(Math.max(1, Number(query.limit ?? 20)), 100);
    const offset = Math.max(0, Number(query.offset ?? 0));

    const baseConds: string[] = ['user_id = ?'];
    const baseParams: (string | number)[] = [userId];
    if (keyword) {
      baseConds.push('(instr(lower(title), lower(?)) > 0 OR instr(lower(company), lower(?)) > 0 OR instr(lower(text), lower(?)) > 0)');
      baseParams.push(keyword, keyword, keyword);
    }
    const baseWhere = baseConds.join(' AND ');
    const countRows = this.db
      .prepare(`SELECT status, COUNT(*) as cnt FROM jobs WHERE ${baseWhere} GROUP BY status`)
      .all(...baseParams) as Array<{ status: string; cnt: number }>;

    let openCount = 0;
    let closedCount = 0;
    for (const r of countRows) {
      if (r.status === 'OPEN') openCount = Number(r.cnt);
      else if (r.status === 'CLOSED') closedCount = Number(r.cnt);
    }
    const total = status === 'OPEN' ? openCount : status === 'CLOSED' ? closedCount : openCount + closedCount;

    const itemConds = [...baseConds];
    const itemParams = [...baseParams];
    if (status !== 'ALL') {
      itemConds.push('status = ?');
      itemParams.push(status);
    }
    if (score) {
      const rows = this.db.prepare(`SELECT payload FROM jobs WHERE ${itemConds.join(' AND ')}
        ORDER BY julianday(updated_at) DESC, id`).all(...itemParams) as Array<{ payload: string }>;
      const ranked = rows.map(row => {
        const job = jobSchema.parse(JSON.parse(row.payload));
        return { ...job, matchScore: score(job) };
      }).sort((a, b) => b.matchScore - a.matchScore);
      return { items: ranked.slice(offset, offset + limit), total, openCount, closedCount };
    }
    const rows = this.db
      .prepare(
        `SELECT payload FROM jobs WHERE ${itemConds.join(' AND ')}
         ORDER BY julianday(updated_at) DESC, id LIMIT ? OFFSET ?`,
      )
      .all(...itemParams, limit, offset) as Array<{ payload: string }>;

    return {
      items: rows.map((row) => jobSchema.parse(JSON.parse(String(row.payload)))),
      total,
      openCount,
      closedCount,
    };
  }

  async getJobById(id: string, userId = 'default'): Promise<Job | undefined> {
    const row = this.db.prepare('SELECT payload FROM jobs WHERE id = ? AND user_id = ?').get(id, userId);
    return row ? jobSchema.parse(JSON.parse(String(row.payload))) : undefined;
  }

  async recordDislikeSignals(
    items: Array<{ jobId: string; reason?: string }>,
    userId = 'default',
    threshold = 5,
  ): Promise<{ pendingSignals: number; threshold: number; rewritten: boolean; reasons: string[] }> {
    const safeThreshold = Math.max(1, threshold);
    const now = new Date().toISOString();
    return this.transaction(() => {
      const insert = this.db.prepare(
        'INSERT INTO dislike_signals (id, user_id, job_id, reason, processed, created_at) VALUES (?, ?, ?, ?, 0, ?)',
      );
      for (const item of items) {
        insert.run(randomUUID(), userId, item.jobId, item.reason ?? '不感兴趣', now);
      }
      const pendingRows = this.db
        .prepare('SELECT id, job_id, reason FROM dislike_signals WHERE user_id = ? AND processed = 0 ORDER BY created_at ASC')
        .all(userId) as Array<{ id: string; job_id: string; reason: string }>;
      if (pendingRows.length >= safeThreshold) {
        const ids = pendingRows.map((r) => r.id);
        const placeholders = ids.map(() => '?').join(',');
        this.db.prepare(`UPDATE dislike_signals SET processed = 1 WHERE id IN (${placeholders})`).run(...ids);
        return {
          pendingSignals: 0,
          threshold: safeThreshold,
          rewritten: true,
          reasons: pendingRows.map((r) => r.reason).filter(Boolean),
        };
      }
      return {
        pendingSignals: pendingRows.length,
        threshold: safeThreshold,
        rewritten: false,
        reasons: [],
      };
    });
  }

  async getCruiseSettings(userId = 'default') {
    const row = this.db.prepare('SELECT * FROM user_cruise_settings WHERE user_id = ?').get(userId) as any;
    if (!row) {
      return {
        quietModeEnabled: false,
        quietStart: 23,
        quietEnd: 7,
        enabled: true,
        scheduledSearch: true,
        autoFilterLowMatch: true,
        prebuildResume: true,
        autoFollowUp: true,
      };
    }
    return {
      quietModeEnabled: Boolean(row.quiet_mode_enabled),
      quietStart: Number(row.quiet_start ?? 23),
      quietEnd: Number(row.quiet_end ?? 7),
      enabled: Boolean(row.enabled),
      scheduledSearch: Boolean(row.scheduled_search),
      autoFilterLowMatch: Boolean(row.auto_filter_low_match),
      prebuildResume: Boolean(row.prebuild_resume),
      autoFollowUp: Boolean(row.auto_follow_up),
    };
  }

  async saveCruiseSettings(
    patch: Partial<{
      quietModeEnabled: boolean;
      quietStart: number;
      quietEnd: number;
      enabled: boolean;
      scheduledSearch: boolean;
      autoFilterLowMatch: boolean;
      prebuildResume: boolean;
      autoFollowUp: boolean;
    }>,
    userId = 'default',
  ) {
    const current = await this.getCruiseSettings(userId);
    const next = {
      quietModeEnabled: patch.quietModeEnabled ?? current.quietModeEnabled,
      quietStart: patch.quietStart ?? current.quietStart,
      quietEnd: patch.quietEnd ?? current.quietEnd,
      enabled: patch.enabled ?? current.enabled,
      scheduledSearch: patch.scheduledSearch ?? current.scheduledSearch,
      autoFilterLowMatch: patch.autoFilterLowMatch ?? current.autoFilterLowMatch,
      prebuildResume: patch.prebuildResume ?? current.prebuildResume,
      autoFollowUp: patch.autoFollowUp ?? current.autoFollowUp,
    };
    const now = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO user_cruise_settings (
          user_id, quiet_mode_enabled, quiet_start, quiet_end,
          enabled, scheduled_search, auto_filter_low_match, prebuild_resume, auto_follow_up, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          quiet_mode_enabled = excluded.quiet_mode_enabled,
          quiet_start = excluded.quiet_start,
          quiet_end = excluded.quiet_end,
          enabled = excluded.enabled,
          scheduled_search = excluded.scheduled_search,
          auto_filter_low_match = excluded.auto_filter_low_match,
          prebuild_resume = excluded.prebuild_resume,
          auto_follow_up = excluded.auto_follow_up,
          updated_at = excluded.updated_at
      `)
      .run(
        userId,
        next.quietModeEnabled ? 1 : 0,
        next.quietStart,
        next.quietEnd,
        next.enabled ? 1 : 0,
        next.scheduledSearch ? 1 : 0,
        next.autoFilterLowMatch ? 1 : 0,
        next.prebuildResume ? 1 : 0,
        next.autoFollowUp ? 1 : 0,
        now,
      );
    return next;
  }

  async seedTask(task: Task): Promise<void> {
    const value = taskSchema.parse(task);
    this.db
      .prepare('INSERT INTO runtime_records (kind, id, version, payload) VALUES (?, ?, ?, ?)')
      .run('task', value.id, value.version, JSON.stringify(value));
  }

  async listTasksByUser(userId = 'default', limit = 100): Promise<Task[]> {
    const rows = this.db
      .prepare("SELECT payload FROM runtime_records WHERE kind = 'task' AND user_id = ? ORDER BY rowid DESC LIMIT ?")
      .all(userId, limit) as Array<{ payload: string }>;
    return rows.map((r) => taskSchema.parse(JSON.parse(r.payload)));
  }

  async deleteTaskById(taskId: string): Promise<void> {
    this.db.prepare("DELETE FROM runtime_records WHERE kind = 'task' AND id = ?").run(taskId);
  }

  cleanupStaleSearchTasks(): number {
    const res = this.db
      .prepare(
        "DELETE FROM runtime_records WHERE kind = 'task' AND task_type = 'SEARCH_JOB' AND (json_extract(payload, '$.status') IN ('QUEUED', 'RUNNING') OR (json_extract(payload, '$.status') = 'SUCCEEDED' AND COALESCE(json_array_length(json_extract(payload, '$.payload.scannedCompanies')), 0) = 0))",
      )
      .run();
    return Number(res.changes ?? 0);
  }

  async updateTaskProgress(
    taskId: string,
    status: Task['status'],
    payloadPatch: Record<string, unknown>,
  ): Promise<Task> {
    return this.transaction(() => {
      const task = this.requireTask(taskId);
      const now = new Date().toISOString();
      const updated = taskSchema.parse({
        ...task,
        status,
        payload: { ...(task.payload ?? {}), ...payloadPatch },
        updatedAt: now,
        version: task.version + 1,
      });
      this.write('task', updated);
      return updated;
    });
  }

  async createTask(input: Parameters<RuntimeStorePort['createTask']>[0], userId = 'default'): Promise<Task> {
    return this.transaction(() => this.insertTask(input, userId));
  }

  private insertTask(input: Parameters<RuntimeStorePort['createTask']>[0], userId = 'default'): Task {
    const now = new Date().toISOString();
    const task: Task = taskSchema.parse({
      id: randomUUID(),
      version: 1,
      createdAt: now,
      updatedAt: now,
      sessionId: input.sessionId,
      type: input.type,
      priority: input.priority ?? 0,
      subject: { kind: 'conversation', id: input.subject ?? input.sessionId, version: 0 },
      reason: input.reason,
      payload: input.payload ?? {},
      dedupeKey: input.dedupeKey ?? randomUUID(),
      status: 'QUEUED',
      generation: 1,
      attempts: 0,
    });
    if (input.dedupeKey !== undefined) {
      const existing = this.db.prepare(`SELECT payload FROM runtime_records WHERE kind = 'task'
        AND user_id = ? AND json_extract(payload, '$.sessionId') = ? AND json_extract(payload, '$.type') = ?
        AND json_extract(payload, '$.dedupeKey') = ? LIMIT 1`).get(userId, input.sessionId, input.type, input.dedupeKey);
      if (existing) return taskSchema.parse(JSON.parse(String(existing.payload)));
    }
    this.db
      .prepare('INSERT INTO runtime_records (kind, id, version, payload, user_id) VALUES (?, ?, ?, ?, ?)')
      .run('task', task.id, task.version, JSON.stringify(task), userId);
    return task;
  }

  async claimTask(taskId: string, leaseDurationMs: number): Promise<{ task: Task; run: Run }> {
    return this.transaction(() => this.claimTaskInTransaction(taskId, leaseDurationMs));
  }

  private claimTaskInTransaction(taskId: string, leaseDurationMs: number): { task: Task; run: Run } {
      const task = this.requireTask(taskId);
      const now = new Date().toISOString();
      if (task.leaseUntil && Date.parse(task.leaseUntil) > Date.now()) throw new Error('LEASE_CONFLICT');
      if (task.status === 'RUNNING') {
        if (!task.lastRunId || !task.leaseUntil) throw new Error('LEASE_REVOKED');
        const { run: previous } = this.owner(taskId, task.lastRunId);
        const checkpoint = task.checkpointId ? this.read('checkpoint', task.checkpointId, checkpointSchema) : undefined;
        const currentCheckpoint =
          checkpoint?.taskId === taskId && checkpoint.runId === previous.id ? checkpoint : undefined;
        this.write(
          'run',
          runSchema.parse({
            ...previous,
            modelCalls: Math.max(previous.modelCalls, currentCheckpoint?.modelCalls ?? 0),
            toolCalls: Math.max(previous.toolCalls, currentCheckpoint?.toolCalls ?? 0),
            finishedAt: now,
            updatedAt: now,
            version: previous.version + 1,
          }),
        );
      } else if (task.status !== 'QUEUED') throw new Error('TASK_NOT_CLAIMABLE');

      const run = runSchema.parse({
        id: randomUUID(),
        version: 1,
        createdAt: now,
        updatedAt: now,
        taskId,
        sessionId: task.sessionId,
        parentRunId: task.lastRunId,
        generation: task.generation + 1,
        modelCalls: 0,
        toolCalls: 0,
      });
      const updated = taskSchema.parse({
        ...task,
        version: task.version + 1,
        updatedAt: now,
        status: 'RUNNING',
        error: undefined,
        generation: run.generation,
        attempts: task.attempts + 1,
        lastRunId: run.id,
        leaseUntil: this.leaseUntil(leaseDurationMs),
      });
      this.write('run', run);
      this.write('task', updated);
      return { task: updated, run };
  }

  async claimNextTask(types: TaskType[], leaseDurationMs: number, userId?: string): Promise<{ task: Task; run: Run } | undefined> {
    if (!types.length) return undefined;
    return this.transaction(() => {
    const placeholders = types.map(() => '?').join(',');
    const sql = `
      SELECT id FROM runtime_records 
      WHERE kind = 'task' 
        AND (? IS NULL OR user_id = ?)
        AND task_type IN (${placeholders}) 
        AND ((json_extract(payload, '$.status') = 'QUEUED'
          AND (json_extract(payload, '$.leaseUntil') IS NULL OR json_extract(payload, '$.leaseUntil') <= ?))
          OR (json_extract(payload, '$.status') = 'RUNNING' AND json_extract(payload, '$.leaseUntil') <= ?))
      ORDER BY COALESCE(CAST(json_extract(payload, '$.priority') AS INTEGER), 0) DESC,
               CASE WHEN task_type = 'RECOMMEND_JOB' AND json_extract(payload, '$.payload.cruise') = 1 THEN 0 ELSE 1 END,
               CASE WHEN json_extract(payload, '$.payload.cruise') = 1
                    THEN json_extract(payload, '$.updatedAt')
                    ELSE json_extract(payload, '$.createdAt') END ASC, rowid ASC
      LIMIT 1
    `;
    const now = new Date().toISOString();
    const row = this.db.prepare(sql).get(userId ?? null, userId ?? null, ...types, now, now) as { id: string } | undefined;
    if (!row) return undefined;
    return this.claimTaskInTransaction(row.id, leaseDurationMs);
    });
  }

  async getQueueDepth(types: TaskType[]): Promise<number> {
    if (!types.length) return 0;
    const placeholders = types.map(() => '?').join(',');
    const sql = `
      SELECT COUNT(*) as depth FROM runtime_records 
      WHERE kind = 'task' 
        AND task_type IN (${placeholders}) 
        AND json_extract(payload, '$.status') = 'QUEUED'
    `;
    const row = this.db.prepare(sql).get(...types) as { depth: number } | undefined;
    return row?.depth ?? 0;
  }

  async renewLease(taskId: string, runId: string, leaseDurationMs: number): Promise<void> {
    this.transaction(() => {
      const { task } = this.owner(taskId, runId);
      this.write(
        'task',
        taskSchema.parse({
          ...task,
          version: task.version + 1,
          updatedAt: new Date().toISOString(),
          leaseUntil: this.leaseUntil(leaseDurationMs),
        }),
      );
    });
  }

  async getTask(taskId: string): Promise<Task | undefined> {
    return this.read('task', taskId, taskSchema);
  }

  async getRun(runId: string): Promise<Run | undefined> {
    return this.read('run', runId, runSchema);
  }

  async getLatestRun(taskId: string): Promise<Run | undefined> {
    const task = this.read('task', taskId, taskSchema);
    if (!task?.lastRunId) return undefined;
    const run = this.read('run', task.lastRunId, runSchema);
    if (!run || run.taskId !== taskId || run.sessionId !== task.sessionId || run.generation !== task.generation) {
      throw new Error('RUN_CONFLICT');
    }
    return run;
  }

  async saveCheckpoint(checkpoint: Checkpoint): Promise<void> {
    const value = checkpointSchema.parse(checkpoint);
    this.transaction(() => {
      const { task } = this.owner(value.taskId, value.runId);
      this.writeCheckpoint(value);
      this.write(
        'task',
        taskSchema.parse({
          ...task,
          checkpointId: value.id,
          version: task.version + 1,
          updatedAt: new Date().toISOString(),
        }),
      );
    });
  }

  async getLatestCheckpoint(taskId: string): Promise<Checkpoint | undefined> {
    const task = this.read('task', taskId, taskSchema);
    if (!task?.checkpointId) return undefined;
    return this.read('checkpoint', task.checkpointId, checkpointSchema);
  }

  async getToolExecution(taskId: string, callId: string): Promise<ToolExecution | undefined> {
    return this.read('toolExecution', JSON.stringify([taskId, callId]), toolExecutionSchema);
  }

  async saveToolExecution(execution: ToolExecution, writer?: RuntimeWriteOwner): Promise<void> {
    const value = toolExecutionSchema.parse(execution);
    this.transaction(() => {
      this.requireTask(value.taskId);
      this.checkWriter(value.taskId, writer);
      const key = JSON.stringify([value.taskId, value.callId]);
      const existing = this.read('toolExecution', key, toolExecutionSchema);
      if (existing) {
        if (
          existing.taskId !== value.taskId ||
          existing.callId !== value.callId ||
          existing.name !== value.name ||
          existing.inputHash !== value.inputHash ||
          !isDeepStrictEqual(existing.result, value.result)
        )
          throw new Error('TOOL_CONFLICT');
        return;
      }
      this.write('toolExecution', value, key);
    });
  }

  async commitTask(
    taskId: string,
    runId: string,
    status: Task['status'],
    options: NonNullable<Parameters<RuntimeStorePort['commitTask']>[3]> & {
      discoveredJobs?: Job[];
      cruiseProgress?: { uniqueJobs: number; stalledRuns: number; checkedIds: string[]; detailsPending: boolean };
    } = {},
  ): Promise<void> {
    this.transaction(() => {
      const { task, run } = this.owner(taskId, runId);
      if (options.expectedGeneration !== undefined && task.generation !== options.expectedGeneration) {
        throw new Error('CONCURRENT_GENERATION_CONFLICT');
      }
      const checkpoint = options.checkpoint ? checkpointSchema.parse(options.checkpoint) : undefined;
      if (checkpoint && (checkpoint.taskId !== taskId || checkpoint.runId !== runId)) {
        throw new Error('CHECKPOINT_CONFLICT');
      }
      const now = new Date().toISOString();
      const updatedRun = runSchema.parse({
        ...run,
        ...options.runUpdates,
        modelCalls: options.runUpdates?.modelCalls ?? checkpoint?.modelCalls ?? run.modelCalls,
        toolCalls: options.runUpdates?.toolCalls ?? checkpoint?.toolCalls ?? run.toolCalls,
        finishedAt: options.runUpdates?.finishedAt ?? now,
        error: options.error ?? options.runUpdates?.error,
        version: run.version + 1,
        updatedAt: now,
      });
      const updatedTask = taskSchema.parse({
        ...task,
        ...(task.payload.cruise ? { payload: {
          ...task.payload,
          ...(options.cruiseProgress ? { cruiseProgress: options.cruiseProgress } : {}),
          ...(options.discoveredJobs ? { importedCount: options.discoveredJobs.length } : {}),
        } } : {}),
        status,
        error: options.error,
        checkpointId: checkpoint?.id ?? task.checkpointId,
        leaseUntil: undefined,
        version: task.version + 1,
        updatedAt: now,
      });
      if (checkpoint) this.writeCheckpoint(checkpoint);
      this.write('run', updatedRun);
      this.write('task', updatedTask);
      if (options.followupTask || task.payload.cruise && task.type === 'SEARCH_JOB' && ['FAILED', 'QUEUED'].includes(status)) {
        const owner = this.db.prepare("SELECT user_id FROM runtime_records WHERE kind='task' AND id=?").get(taskId) as { user_id: string };
        for (const job of options.discoveredJobs ?? []) this.upsertJobInTransaction(job, owner.user_id);
        if (options.followupTask) {
          const ids = options.followupTask.payload?.jobIds;
          const imported = new Set(options.discoveredJobs?.map(job => job.id));
          const partial = task.payload.cruise && ['QUEUED', 'FAILED'].includes(status) &&
            Array.isArray(ids) && ids.length && ids.every(id => imported.has(id));
          if (task.type !== 'SEARCH_JOB' || (status !== 'SUCCEEDED' && !partial) || options.followupTask.type !== 'RECOMMEND_JOB'
            || options.followupTask.sessionId !== task.sessionId) throw new Error('INVALID_FOLLOWUP');
          this.insertTask(options.followupTask, owner.user_id);
        }
      }
    });
  }

  async saveJobBatch(batch: JobBatch, writer?: RuntimeWriteOwner): Promise<void> {
    const value = jobBatchSchema.parse(batch);
    this.transaction(() => {
      const task = this.requireTask(value.taskId);
      this.checkWriter(value.taskId, writer);
      if (!task.lastRunId) throw new Error('LEASE_REVOKED');
      this.owner(task.id, task.lastRunId);
      if (Date.parse(task.leaseUntil!) <= Date.now()) throw new Error('LEASE_EXPIRED');
      const existing = this.read('jobBatch', value.id, jobBatchSchema);
      if (existing) {
        if (!isDeepStrictEqual(existing, value)) throw new Error('JOB_BATCH_CONFLICT');
        return;
      }
      this.write('jobBatch', value);
    });
  }

  async getJobBatch(taskId: string, batchRef: string): Promise<JobBatch | undefined> {
    const batch = this.read('jobBatch', batchRef, jobBatchSchema);
    return batch?.taskId === taskId ? batch : undefined;
  }

  async getJobBatches(taskId: string, company: string): Promise<JobBatch[]> {
    return this.db
      .prepare(
        `SELECT payload FROM collection_batches WHERE kind = 'jobBatch'
         AND task_id = ? AND company = ?
         ORDER BY json_extract(payload, '$.createdAt'), id`,
      )
      .all(taskId, company)
      .map((row) => jobBatchSchema.parse(JSON.parse(String(row.payload))));
  }

  async getJobExport(filePath: string): Promise<JobExport | undefined> {
    return this.read('jobExport', this.exportKey(filePath), jobExportSchema);
  }

  async saveJobExport(record: JobExport, writer?: RuntimeWriteOwner): Promise<void> {
    const value = jobExportSchema.parse(record);
    this.transaction(() => {
      const task = this.requireTask(value.taskId);
      this.checkWriter(value.taskId, writer);
      if (!task.lastRunId) throw new Error('LEASE_REVOKED');
      this.owner(task.id, task.lastRunId);
      if (Date.parse(task.leaseUntil!) <= Date.now()) throw new Error('LEASE_EXPIRED');
      const key = this.exportKey(value.filePath);
      const existing = this.read('jobExport', key, jobExportSchema);
      if (existing && (existing.taskId !== value.taskId || existing.company !== value.company)) {
        throw new Error('JOB_EXPORT_CONFLICT');
      }
      const row = this.db.prepare('SELECT version FROM collection_batches WHERE kind = ? AND id = ?').get('jobExport', key);
      this.writePayload('jobExport', key, Number(row?.version ?? 0) + 1, value);
    });
  }

  private exportKey(filePath: string): string {
    const path = resolve(filePath);
    return process.platform === 'win32' ? path.toLowerCase() : path;
  }

  private checkWriter(taskId: string, writer?: RuntimeWriteOwner): void {
    if (!writer) return;
    const { task } = this.owner(taskId, writer.runId);
    if (task.generation !== writer.generation) throw new Error('CONCURRENT_GENERATION_CONFLICT');
  }

  private transaction<T>(action: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private read<T>(kind: string, id: string, schema: { parse(value: unknown): T }): T | undefined {
    const table = kind === 'jobBatch' || kind === 'jobExport' ? 'collection_batches' : 'runtime_records';
    const row = this.db.prepare(`SELECT payload FROM ${table} WHERE kind = ? AND id = ?`).get(kind, id);
    return row ? schema.parse(JSON.parse(String(row.payload))) : undefined;
  }

  private write(kind: string, value: { id: string; version: number }, id = value.id): void {
    this.writePayload(kind, id, value.version, value);
  }

  private writePayload(kind: string, id: string, version: number, value: unknown): void {
    const table = kind === 'jobBatch' || kind === 'jobExport' ? 'collection_batches' : 'runtime_records';
    this.db
      .prepare(
        `INSERT INTO ${table} (kind, id, version, payload) VALUES (?, ?, ?, ?)
         ON CONFLICT(kind, id) DO UPDATE SET version = excluded.version, payload = excluded.payload`,
      )
      .run(kind, id, version, JSON.stringify(value));
  }

  private requireTask(taskId: string): Task {
    const task = this.read('task', taskId, taskSchema);
    if (!task) throw new Error('TASK_NOT_FOUND');
    return task;
  }

  private owner(taskId: string, runId: string): { task: Task; run: Run } {
    const task = this.requireTask(taskId);
    const run = this.read('run', runId, runSchema);
    if (!run || run.taskId !== taskId || run.sessionId !== task.sessionId) throw new Error('RUN_CONFLICT');
    if (task.generation !== run.generation) throw new Error('CONCURRENT_GENERATION_CONFLICT');
    if (task.lastRunId !== runId || task.status !== 'RUNNING' || !task.leaseUntil) throw new Error('LEASE_REVOKED');
    return { task, run };
  }

  private writeCheckpoint(checkpoint: Checkpoint): void {
    const existing = this.read('checkpoint', checkpoint.id, checkpointSchema);
    if (existing && existing.taskId !== checkpoint.taskId) throw new Error('CHECKPOINT_CONFLICT');
    this.write('checkpoint', checkpoint);
  }

  private leaseUntil(duration: number): string {
    if (!Number.isFinite(duration) || duration <= 0) throw new Error('INVALID_LEASE_DURATION');
    return new Date(Date.now() + duration).toISOString();
  }
}

export { SqliteStore as SqliteRuntimeStore, SqliteStore as SqliteJobStore, SqliteStore as SqliteCompanyStore };

