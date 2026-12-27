export const MIGRATIONS: { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `
CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE servers (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL UNIQUE,
  container_id     TEXT,
  version          TEXT NOT NULL DEFAULT 'LATEST',
  memory_mb        INTEGER NOT NULL DEFAULT 2048,
  game_port        INTEGER NOT NULL UNIQUE,
  udp_start        INTEGER NOT NULL UNIQUE,
  transport        TEXT NOT NULL DEFAULT 'nethernet' CHECK (transport IN ('nethernet', 'raknet')),
  healthcheck_json TEXT NOT NULL,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);

CREATE TABLE sessions (
  id          TEXT PRIMARY KEY,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  ip          TEXT,
  user_agent  TEXT
);

CREATE TABLE login_attempts (
  ip            TEXT PRIMARY KEY,
  attempts      INTEGER NOT NULL DEFAULT 0,
  locked_until  INTEGER NOT NULL DEFAULT 0,
  updated_at    INTEGER NOT NULL
);
`,
  },
  {
    version: 2,
    sql:
      `ALTER TABLE servers ADD COLUMN container_config_json TEXT NOT NULL DEFAULT '{}';`,
  },
];

export const DEFAULT_SETTINGS: Record<string, string> = {
  udp_range_base: "20000",
  wg_public_iface: "eth0",
  wg_interface: "wg0",
  wg_home_ip: "10.8.0.2",
};
