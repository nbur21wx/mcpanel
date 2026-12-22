import { createHmac, timingSafeEqual } from "node:crypto";

export interface Session {
  userId: string;
  username: string;
  /** Carried in the signed token so gating needs no store read. */
  role: "admin" | "viewer";
  /** Expiry, epoch milliseconds. */
  expiresAt: number;
}

/**
 * Stateless signed sessions: `payload.hmac` where payload is base64url JSON.
 * No server-side table, so restarts do not log everyone out.
 */
export class SessionCodec {
  constructor(
    private readonly secret: string,
    private readonly ttlMs = 7 * 24 * 60 * 60 * 1000,
  ) {
    if (secret.length < 32) {
      throw new Error("session secret must be at least 32 characters");
    }
  }

  sign(userId: string, username: string, role: "admin" | "viewer" = "admin"): string {
    const session: Session = {
      userId,
      username,
      role,
      expiresAt: Date.now() + this.ttlMs,
    };
    const payload = Buffer.from(JSON.stringify(session), "utf8").toString("base64url");
    return `${payload}.${this.mac(payload)}`;
  }

  /** Verify a token. Returns null if it is malformed, tampered with or expired. */
  verify(token: string | undefined): Session | null {
    if (!token) return null;
    const dot = token.lastIndexOf(".");
    if (dot <= 0) return null;

    const payload = token.slice(0, dot);
    const providedMac = token.slice(dot + 1);
    const expectedMac = this.mac(payload);

    // Constant-time compare, and lengths must match for timingSafeEqual.
    const a = Buffer.from(providedMac);
    const b = Buffer.from(expectedMac);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

    try {
      const parsed = JSON.parse(
        Buffer.from(payload, "base64url").toString("utf8"),
      ) as Session;
      if (typeof parsed.userId !== "string" || typeof parsed.username !== "string") return null;
      if (typeof parsed.expiresAt !== "number" || parsed.expiresAt < Date.now()) return null;
      // Tokens minted before roles existed are treated as admin.
      if (parsed.role !== "viewer") parsed.role = "admin";
      return parsed;
    } catch {
      return null;
    }
  }

  private mac(payload: string): string {
    return createHmac("sha256", this.secret).update(payload).digest("base64url");
  }
}
