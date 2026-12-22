import argon2 from "argon2";
import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Logger } from "../../agent/src/log.js";
import { enforceSecretMode, writeSecretFile } from "../../agent/src/secret-file.js";

export type Role = "admin" | "viewer";

export interface User {
  id: string;
  username: string;
  /** argon2id hash; never the plaintext password. */
  passwordHash: string;
  /** "admin" may mutate; "viewer" is read-only. */
  role: Role;
  createdAt: string;
}

/** Old records predate roles; treat them as admin. */
function roleOf(value: unknown): Role {
  return value === "viewer" ? "viewer" : "admin";
}

interface UsersShape {
  version: 1;
  users: Record<string, User>;
}

const MIN_PASSWORD = 8;

/**
 * JSON-backed user store with argon2id hashes.
 * Writes are atomic so a crash cannot truncate the file.
 */
export class UserStore {
  private data: UsersShape = { version: 1, users: {} };
  private loaded = false;

  constructor(
    private readonly path: string,
    private readonly log: Logger,
  ) {}

  async load(): Promise<void> {
    if (this.loaded) return;
    try {
      const raw = await readFile(this.path, "utf8");
      const parsed = JSON.parse(raw) as UsersShape;
      if (parsed.version !== 1 || typeof parsed.users !== "object") {
        throw new Error("unrecognised user store format");
      }
      // Normalise roles for records written before roles existed.
      for (const user of Object.values(parsed.users ?? {})) {
        user.role = roleOf((user as { role?: unknown }).role);
      }
      this.data = parsed;
      await enforceSecretMode(this.path).catch(() => undefined);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") this.log.warn({ err }, "user store unreadable; starting empty");
      this.data = { version: 1, users: {} };
    }
    this.loaded = true;
  }

  count(): number {
    return Object.keys(this.data.users).length;
  }

  list(): User[] {
    return Object.values(this.data.users).sort((a, b) =>
      a.username.localeCompare(b.username),
    );
  }

  findByUsername(username: string): User | null {
    const key = username.trim().toLowerCase();
    return Object.values(this.data.users).find((u) => u.username.toLowerCase() === key) ?? null;
  }

  get(id: string): User | null {
    return this.data.users[id] ?? null;
  }

  /** Create a user. Throws if the username exists or the password is weak. */
  async create(username: string, password: string, role: Role = "admin"): Promise<User> {
    const clean = username.trim();
    if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(clean)) {
      throw new Error("username must be 3-32 characters (letters, digits, _ . -)");
    }
    if (password.length < MIN_PASSWORD) {
      throw new Error(`password must be at least ${MIN_PASSWORD} characters`);
    }
    if (this.findByUsername(clean)) {
      throw new Error("username already taken");
    }

    const user: User = {
      id: randomUUID(),
      username: clean,
      passwordHash: await argon2.hash(password, { type: argon2.argon2id }),
      role,
      createdAt: new Date().toISOString(),
    };
    this.data.users[user.id] = user;
    await this.flush();
    return user;
  }

  /** Verify a password. Always runs a hash to keep timing uniform. */
  async verify(username: string, password: string): Promise<User | null> {
    const user = this.findByUsername(username);
    if (!user) {
      // Spend comparable time so missing users are not detectable by timing.
      await argon2.hash(password, { type: argon2.argon2id });
      return null;
    }
    const ok = await argon2.verify(user.passwordHash, password).catch(() => false);
    return ok ? user : null;
  }

  /** Change a user's role. */
  async setRole(id: string, role: Role): Promise<void> {
    const user = this.data.users[id];
    if (!user) throw new Error("user not found");
    user.role = role;
    await this.flush();
  }

  /** How many admins exist; used to refuse removing the last one. */
  adminCount(): number {
    return Object.values(this.data.users).filter((u) => roleOf(u.role) === "admin").length;
  }

  async setPassword(id: string, password: string): Promise<void> {
    const user = this.data.users[id];
    if (!user) throw new Error("user not found");
    if (password.length < MIN_PASSWORD) {
      throw new Error(`password must be at least ${MIN_PASSWORD} characters`);
    }
    user.passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    await this.flush();
  }

  async remove(id: string): Promise<void> {
    delete this.data.users[id];
    await this.flush();
  }

  private async flush(): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    // Holds argon2 hashes, so keep it owner-only.
    await writeSecretFile(this.path, JSON.stringify(this.data, null, 2));
  }
}
