import { DatabaseSync } from "node:sqlite";
import { DEFAULT_SETTINGS, MIGRATIONS } from "./migrations.ts";

export interface AppDatabase {
  raw: DatabaseSync;
  transaction<T>(fn: () => T): T;
  close(): void;
}

export function openDatabase(
  dbPath: string,
  initialPublicIp = "",
): AppDatabase {
  const raw = new DatabaseSync(dbPath);
  raw.exec("PRAGMA foreign_keys = ON;");
  raw.exec("PRAGMA busy_timeout = 5000;");
  if (dbPath !== ":memory:") {
    raw.exec("PRAGMA journal_mode = WAL;");
  }

  raw.exec(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at INTEGER NOT NULL
    );`,
  );

  const row = raw.prepare("SELECT MAX(version) AS v FROM schema_migrations")
    .get() as
      | { v: number | null }
      | undefined;
  const current = row?.v ?? 0;
  for (const migration of MIGRATIONS) {
    if (migration.version > current) {
      raw.exec("BEGIN IMMEDIATE;");
      try {
        raw.exec(migration.sql);
        raw.prepare(
          "INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
        ).run(
          migration.version,
          Date.now(),
        );
        raw.exec("COMMIT;");
      } catch (err) {
        raw.exec("ROLLBACK;");
        throw err;
      }
    }
  }

  const seed = raw.prepare(
    "INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)",
  );
  seed.run("public_ip", initialPublicIp);
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    seed.run(key, value);
  }

  return {
    raw,
    transaction<T>(fn: () => T): T {
      raw.exec("BEGIN IMMEDIATE;");
      try {
        const result = fn();
        raw.exec("COMMIT;");
        return result;
      } catch (err) {
        raw.exec("ROLLBACK;");
        throw err;
      }
    },
    close(): void {
      raw.close();
    },
  };
}
