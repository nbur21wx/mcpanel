import "@fastify/cookie";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Config } from "./config.js";
import type { Session, SessionCodec } from "./sessions.js";
import type { UserStore } from "./users.js";
import { LoginThrottle } from "./throttle.js";
import { throttleOptions } from "./config.js";

export const SESSION_COOKIE = "mcpanel_session";

declare module "fastify" {
  interface FastifyRequest {
    session?: Session;
  }
}

const Credentials = z.object({
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(256),
});

const NewUser = z.object({
  username: z.string().min(3).max(32),
  password: z.string().min(8).max(256),
  role: z.enum(["admin", "viewer"]).default("viewer"),
});

const SetRole = z.object({
  role: z.enum(["admin", "viewer"]),
});

const ChangePassword = z.object({
  currentPassword: z.string().min(1).max(256),
  newPassword: z.string().min(8).max(256),
});

/**
 * Adds login/logout/me routes and an auth guard usable as a preHandler.
 * Sessions live in a signed httpOnly cookie.
 */
export function registerAuth(
  app: FastifyInstance,
  config: Config,
  users: UserStore,
  sessions: SessionCodec,
): {
  requireAuth: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  requireAdmin: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  userIdFor: (cookie: string | undefined) => Session | null;
} {
  /** Resolve the session from a raw cookie header (used by WS upgrades). */
  const userIdFor = (cookieHeader: string | undefined): Session | null => {
    const token = parseCookie(cookieHeader, SESSION_COOKIE);
    return sessions.verify(token ?? undefined);
  };

  const requireAuth = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const token = request.cookies[SESSION_COOKIE];
    const session = sessions.verify(token);
    if (!session) {
      await reply.code(401).send({ error: "authentication required" });
      return;
    }
    request.session = session;
  };

  const throttle = new LoginThrottle(throttleOptions(config));

  // Keep the failure map from growing without bound.
  setInterval(() => throttle.prune(), 60_000).unref();

  app.post("/api/auth/login", async (request, reply) => {
    const parsed = Credentials.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "username and password required" });
    }

    const ip = clientIp(request, config.trustProxy);
    const verdict = throttle.check(ip, parsed.data.username);
    if (!verdict.allowed) {
      reply.header("retry-after", String(verdict.retryAfterSec));
      return reply.code(429).send({
        error: `too many attempts, try again in ${verdict.retryAfterSec}s`,
      });
    }

    const user = await users.verify(parsed.data.username, parsed.data.password);
    if (!user) {
      throttle.recordFailure(ip, parsed.data.username);
      // Same message for unknown user and wrong password.
      return reply.code(401).send({ error: "invalid username or password" });
    }

    throttle.recordSuccess(ip, parsed.data.username);

    const token = sessions.sign(user.id, user.username, user.role);
    reply.setCookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 60 * 60 * 24 * 7,
      // Cookies can only be marked secure when served over TLS.
      secure: config.secureCookies,
    });
    return { ok: true, username: user.username };
  });

  app.post("/api/auth/logout", async (_request, reply) => {
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  });

  app.get("/api/auth/me", async (request, reply) => {
    const session = sessions.verify(request.cookies[SESSION_COOKIE]);
    if (!session) return reply.code(401).send({ error: "not signed in" });
    return { username: session.username, role: session.role };
  });

  /**
   * Change the signed-in user's password. Requires the current password, so a
   * stolen session cookie alone cannot lock the owner out.
   */
  app.post("/api/auth/password", async (request, reply) => {
    const token = request.cookies[SESSION_COOKIE];
    const session = sessions.verify(token);
    if (!session) return reply.code(401).send({ error: "authentication required" });

    const parsed = ChangePassword.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues.map((i) => i.message).join("; "),
      });
    }

    const user = await users.verify(session.username, parsed.data.currentPassword);
    if (!user) {
      return reply.code(401).send({ error: "current password is incorrect" });
    }
    if (parsed.data.currentPassword === parsed.data.newPassword) {
      return reply.code(400).send({ error: "new password must differ from the current one" });
    }

    try {
      await users.setPassword(user.id, parsed.data.newPassword);
    } catch (err) {
      const message = err instanceof Error ? err.message : "could not change password";
      return reply.code(400).send({ error: message });
    }

    // Re-issue this browser's cookie. Sessions are stateless, so other
    // browsers signed in with the old password stay valid until they expire.
    const fresh = sessions.sign(user.id, user.username, user.role);
    reply.setCookie(SESSION_COOKIE, fresh, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 60 * 60 * 24 * 7,
      secure: config.secureCookies,
    });
    return { ok: true };
  });

  /** Same as requireAuth, plus an admin role check. */
  const requireAdmin = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const session = sessions.verify(request.cookies[SESSION_COOKIE]);
    if (!session) {
      await reply.code(401).send({ error: "authentication required" });
      return;
    }
    if (session.role !== "admin") {
      await reply.code(403).send({ error: "admin role required" });
      return;
    }
    request.session = session;
  };

  /** List users (no hashes). */
  app.get("/api/users", { preHandler: requireAdmin }, async () => {
    return users.list().map((u) => ({
      id: u.id,
      username: u.username,
      role: u.role,
      createdAt: u.createdAt,
    }));
  });

  /** Create a user with an explicit role. */
  app.post("/api/users", { preHandler: requireAdmin }, async (request, reply) => {
    const parsed = NewUser.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues.map((i) => i.message).join("; "),
      });
    }
    try {
      const user = await users.create(
        parsed.data.username,
        parsed.data.password,
        parsed.data.role,
      );
      return reply.code(201).send({
        id: user.id,
        username: user.username,
        role: user.role,
        createdAt: user.createdAt,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "could not create user";
      return reply.code(400).send({ error: message });
    }
  });

  /** Change a user's role. */
  app.patch("/api/users/:id", { preHandler: requireAdmin }, async (request, reply) => {
    const params = request.params as { id?: string };
    const id = params.id ?? "";
    const parsed = SetRole.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "role must be admin or viewer" });
    }

    const target = users.get(id);
    if (!target) return reply.code(404).send({ error: "no such user" });

    // Do not allow demoting the last admin, or nobody can manage users again.
    if (target.role === "admin" && parsed.data.role === "viewer" && users.adminCount() <= 1) {
      return reply.code(400).send({ error: "cannot demote the last admin" });
    }

    await users.setRole(id, parsed.data.role);
    return { ok: true };
  });

  /** Delete a user. */
  app.delete("/api/users/:id", { preHandler: requireAdmin }, async (request, reply) => {
    const params = request.params as { id?: string };
    const id = params.id ?? "";
    const target = users.get(id);
    if (!target) return reply.code(404).send({ error: "no such user" });

    if (target.role === "admin" && users.adminCount() <= 1) {
      return reply.code(400).send({ error: "cannot delete the last admin" });
    }
    if (request.session?.userId === id) {
      return reply.code(400).send({ error: "cannot delete your own account" });
    }

    await users.remove(id);
    return { ok: true };
  });

  return { requireAuth, requireAdmin, userIdFor };
}

/**
 * Best-effort client address for throttling. Honours X-Forwarded-For only when
 * the panel is configured to trust a proxy, otherwise a client could spoof it
 * to dodge the limiter.
 */
function clientIp(request: FastifyRequest, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = request.headers["x-forwarded-for"];
    const first = Array.isArray(forwarded) ? forwarded[0] : forwarded;
    if (typeof first === "string" && first.length > 0) {
      return first.split(",")[0]?.trim() ?? request.ip;
    }
  }
  return request.ip;
}

/** Minimal cookie header parse; the browser sends `a=b; c=d`. */
export function parseCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    if (key !== name) continue;
    return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return null;
}
