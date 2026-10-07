export const applicationMigration = `
CREATE TABLE IF NOT EXISTS application_v2_records(
 kind TEXT NOT NULL,id TEXT NOT NULL,revision INTEGER NOT NULL,payload TEXT NOT NULL,
 PRIMARY KEY(kind,id));
CREATE TABLE IF NOT EXISTS application_v2_files(
 id TEXT PRIMARY KEY,payload TEXT NOT NULL,bytes BLOB NOT NULL,sha256 TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS application_v2_attempts(
 operation_id TEXT PRIMARY KEY,authorization_id TEXT NOT NULL UNIQUE,payload TEXT NOT NULL);
INSERT OR IGNORE INTO schema_migrations VALUES(2);
`;
