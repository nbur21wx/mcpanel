/**
 * In-memory login throttle. Two keys are tracked per attempt:
 * the client IP and the username, so an attacker cannot spread guesses across
 * usernames from one IP, or grind a single account from many IPs.
 *
 * Deliberately simple: a fixed window of failures, then a lockout that doubles
 * on each further failure. State is per-process and resets on restart, which is
 * acceptable for a single-instance panel.
 */
export interface ThrottleOptions {
  /** Failures allowed inside the window before locking out. */
  maxFailures?: number;
  /** How long failures are remembered, ms. */
  windowMs?: number;
  /** First lockout duration, ms; doubles on each further failure. */
  baseLockoutMs?: number;
  /** Lockout ceiling, ms. */
  maxLockoutMs?: number;
}

interface Entry {
  failures: number;
  /** Timestamp the first failure in the current window was recorded. */
  windowStart: number;
  /** If set, no attempt is allowed until this time. */
  lockedUntil: number;
}

export interface ThrottleVerdict {
  allowed: boolean;
  /** Seconds until another attempt is permitted, when blocked. */
  retryAfterSec: number;
}

export class LoginThrottle {
  private readonly entries = new Map<string, Entry>();
  private readonly maxFailures: number;
  private readonly windowMs: number;
  private readonly baseLockoutMs: number;
  private readonly maxLockoutMs: number;

  constructor(options: ThrottleOptions = {}) {
    this.maxFailures = options.maxFailures ?? 5;
    this.windowMs = options.windowMs ?? 15 * 60 * 1000;
    this.baseLockoutMs = options.baseLockoutMs ?? 60 * 1000;
    this.maxLockoutMs = options.maxLockoutMs ?? 60 * 60 * 1000;
  }

  /** Is a login attempt for this IP/username pair currently allowed? */
  check(ip: string, username: string): ThrottleVerdict {
    const now = Date.now();
    let worst = 0;

    for (const key of this.keys(ip, username)) {
      const entry = this.entries.get(key);
      if (!entry) continue;

      if (entry.lockedUntil > now) {
        worst = Math.max(worst, entry.lockedUntil - now);
        continue;
      }

      // Window expired with no active lockout: start clean.
      if (entry.lockedUntil === 0 && now - entry.windowStart > this.windowMs) {
        this.entries.delete(key);
      }
    }

    return {
      allowed: worst === 0,
      retryAfterSec: worst === 0 ? 0 : Math.ceil(worst / 1000),
    };
  }

  /** Record a failed attempt, escalating to a lockout when needed. */
  recordFailure(ip: string, username: string): void {
    const now = Date.now();
    for (const key of this.keys(ip, username)) {
      const entry = this.entries.get(key);

      if (!entry || (entry.lockedUntil === 0 && now - entry.windowStart > this.windowMs)) {
        this.entries.set(key, { failures: 1, windowStart: now, lockedUntil: 0 });
        continue;
      }

      entry.failures += 1;

      if (entry.failures >= this.maxFailures) {
        // Double the lockout for each failure past the threshold.
        const over = entry.failures - this.maxFailures;
        const lockout = Math.min(this.baseLockoutMs * 2 ** over, this.maxLockoutMs);
        entry.lockedUntil = now + lockout;
      }
    }
  }

  /** Clear counters after a successful login. */
  recordSuccess(ip: string, username: string): void {
    for (const key of this.keys(ip, username)) {
      this.entries.delete(key);
    }
  }

  /** Drop expired entries so the map cannot grow without bound. */
  prune(): void {
    const now = Date.now();
    for (const [key, entry] of this.entries) {
      const expired =
        entry.lockedUntil !== 0
          ? entry.lockedUntil <= now
          : now - entry.windowStart > this.windowMs;
      if (expired) this.entries.delete(key);
    }
  }

  /** Exposed for tests. */
  size(): number {
    return this.entries.size;
  }

  private keys(ip: string, username: string): string[] {
    return [`ip:${ip}`, `user:${username.trim().toLowerCase()}`];
  }
}
