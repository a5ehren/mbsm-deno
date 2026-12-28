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
  memory_mb        INTEGER NOT NULL DEFAULT 4096,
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
  {
    version: 4,
    sql: `
CREATE TABLE library_items (
  id              TEXT PRIMARY KEY,
  kind            TEXT NOT NULL CHECK (kind IN ('addon', 'world')),
  name            TEXT NOT NULL,
  description     TEXT NOT NULL DEFAULT '',
  file_name       TEXT NOT NULL,
  stored_path     TEXT NOT NULL,
  size_bytes      INTEGER NOT NULL DEFAULT 0,
  pack_type       TEXT CHECK (pack_type IN ('BP', 'RP', 'BP+RP') OR pack_type IS NULL),
  packs_json      TEXT NOT NULL DEFAULT '[]',
  default_enabled INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
`,
  },
  {
    version: 3,
    sql: `
CREATE TABLE users (
  id                   TEXT PRIMARY KEY,
  gamertag             TEXT NOT NULL UNIQUE COLLATE NOCASE,
  xuid                 TEXT,
  default_allowlist    INTEGER NOT NULL DEFAULT 1,
  ignores_player_limit INTEGER NOT NULL DEFAULT 0,
  default_permission   TEXT NOT NULL DEFAULT 'member'
                       CHECK (default_permission IN ('visitor', 'member', 'operator')),
  notes                TEXT NOT NULL DEFAULT '',
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL
);
`,
  },
];

export const DEFAULT_SETTINGS: Record<string, string> = {
  udp_range_base: "20000",
  wg_public_iface: "eth0",
  wg_interface: "wg0",
  wg_home_ip: "10.8.0.2",
};
