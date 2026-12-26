import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { AppError } from "../errors.ts";
import type { AppDatabase } from "../db/client.ts";

export const SESSION_COOKIE_NAME = "bds_session";
export const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export interface AuthConfig {
  loginPassword: string;
  sessionSecret: string;
  maxLoginAttempts: number;
  loginLockoutMinutes: number;
}

export interface SessionRecord {
  id: string;
  createdAt: number;
  expiresAt: number;
  ip: string | null;
  userAgent: string | null;
}

function sha256Hex(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

function safeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    timingSafeEqual(bufA, bufA);
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

export class AuthService {
  constructor(
    private db: AppDatabase,
    private config: AuthConfig,
    private now: () => number = () => Date.now(),
  ) {}

  verifyPassword(candidate: string): boolean {
    const candidateHash = sha256Hex(candidate);
    const actualHash = sha256Hex(this.config.loginPassword);
    return safeEqualHex(candidateHash, actualHash);
  }

  private signToken(token: string): string {
    return createHmac("sha256", this.config.sessionSecret).update(token).digest(
      "hex",
    );
  }

  login(
    password: string,
    ip: string,
    userAgent?: string,
  ): { cookieValue: string; expiresAt: number } {
    const now = this.now();
    const attemptsRow = this.db.raw.prepare(
      "SELECT ip, attempts, locked_until FROM login_attempts WHERE ip = ?",
    ).get(ip) as
      | { ip: string; attempts: number; locked_until: number }
      | undefined;

    if (attemptsRow && attemptsRow.locked_until > now) {
      const retryAfterSeconds = Math.ceil(
        (attemptsRow.locked_until - now) / 1000,
      );
      throw new AppError(
        429,
        "Too many failed login attempts",
        "ACCOUNT_LOCKED",
        retryAfterSeconds,
      );
    }

    let attempts = attemptsRow?.attempts ?? 0;
    if (
      attemptsRow && attemptsRow.locked_until > 0 &&
      attemptsRow.locked_until <= now
    ) {
      attempts = 0;
    }

    if (!this.verifyPassword(password)) {
      attempts += 1;
      if (attempts >= this.config.maxLoginAttempts) {
        const lockedUntil = now + this.config.loginLockoutMinutes * 60_000;
        this.upsertAttempts(ip, attempts, lockedUntil, now);
        throw new AppError(
          429,
          "Too many failed login attempts",
          "ACCOUNT_LOCKED",
          Math.ceil((lockedUntil - now) / 1000),
        );
      }
      this.upsertAttempts(ip, attempts, 0, now);
      throw new AppError(401, "Invalid password", "INVALID_CREDENTIALS");
    }

    this.db.raw.prepare("DELETE FROM login_attempts WHERE ip = ?").run(ip);

    const token = randomBytes(32).toString("hex");
    const signature = this.signToken(token);
    const cookieValue = `${token}.${signature}`;
    const sessionId = sha256Hex(token);
    const expiresAt = now + SESSION_TTL_MS;
    this.db.raw.prepare(
      "INSERT INTO sessions (id, created_at, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?)",
    ).run(sessionId, now, expiresAt, ip, userAgent ?? null);
    return { cookieValue, expiresAt };
  }

  private upsertAttempts(
    ip: string,
    attempts: number,
    lockedUntil: number,
    now: number,
  ): void {
    this.db.raw.prepare(
      `INSERT INTO login_attempts (ip, attempts, locked_until, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(ip) DO UPDATE SET attempts = excluded.attempts, locked_until = excluded.locked_until, updated_at = excluded.updated_at`,
    ).run(ip, attempts, lockedUntil, now);
  }

  validateSession(cookieValue: string | undefined): SessionRecord | null {
    if (!cookieValue) return null;
    const dot = cookieValue.indexOf(".");
    if (dot <= 0) return null;
    const token = cookieValue.slice(0, dot);
    const signature = cookieValue.slice(dot + 1);
    const expected = this.signToken(token);
    if (!safeEqualHex(signature, expected)) return null;

    const sessionId = sha256Hex(token);
    const row = this.db.raw.prepare(
      "SELECT id, created_at, expires_at, ip, user_agent FROM sessions WHERE id = ?",
    ).get(sessionId) as
      | {
        id: string;
        created_at: number;
        expires_at: number;
        ip: string | null;
        user_agent: string | null;
      }
      | undefined;
    if (!row) return null;
    if (row.expires_at <= this.now()) {
      this.db.raw.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
      return null;
    }
    return {
      id: row.id,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      ip: row.ip,
      userAgent: row.user_agent,
    };
  }

  logout(cookieValue: string | undefined): void {
    if (!cookieValue) return;
    const dot = cookieValue.indexOf(".");
    if (dot <= 0) return;
    const token = cookieValue.slice(0, dot);
    const signature = cookieValue.slice(dot + 1);
    if (!safeEqualHex(signature, this.signToken(token))) return;
    this.db.raw.prepare("DELETE FROM sessions WHERE id = ?").run(
      sha256Hex(token),
    );
  }

  pruneExpired(): { sessionsDeleted: number; lockoutsDeleted: number } {
    const now = this.now();
    const sessions = this.db.raw.prepare(
      "DELETE FROM sessions WHERE expires_at <= ?",
    ).run(now);
    const lockouts = this.db.raw.prepare(
      "DELETE FROM login_attempts WHERE locked_until > 0 AND locked_until <= ?",
    ).run(now);
    return {
      sessionsDeleted: Number(sessions.changes),
      lockoutsDeleted: Number(lockouts.changes),
    };
  }
}
