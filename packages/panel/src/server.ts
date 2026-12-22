import Fastify, { type FastifyInstance } from "fastify";
import { listVersions, runtimeFor } from "./versions.js";
import fastifyWebsocket from "@fastify/websocket";
import fastifyCookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { installDirFor, loaderFor, projectVersions, safeFilename, searchMods } from "./modrinth.js";
import { z } from "zod";
import type { AgentMessage, AgentReply } from "../../agent/src/protocol.js";
import type { Config } from "./config.js";
import { Hub } from "./hub.js";
import { registerAuth, SESSION_COOKIE } from "./auth.js";
import { SessionCodec } from "./sessions.js";
import { UserStore } from "./users.js";
import { join } from "node:path";

const SERVER_ID = /^[a-z0-9][a-z0-9-]{1,30}$/;

const NewSchedule = z.object({
  task: z.enum(["backup", "restart"]),
  everyMinutes: z.number().int().min(5).max(7 * 24 * 60),
});

const CreateServer = z.object({
  id: z.string().regex(SERVER_ID, "lowercase letters, digits and dashes only"),
  type: z.enum(["VANILLA", "PAPER", "FABRIC", "FORGE", "NEOFORGE", "QUILT"]),
  version: z.string().min(1).max(40),
  memoryMb: z.number().int().min(512).max(16384),
  cpus: z.number().min(0.5).max(8),
  port: z.number().int().min(1024).max(65535),
  /** Optional; derived from the port when omitted. */
  rconPort: z.number().int().min(1024).max(65535).optional(),
  /** Which agent should host it. Required when more than one is connected. */
  agentId: z.string().min(3).max(41).optional(),
});

/** Constant-time token comparison to avoid leaking the secret via timing. */
function tokenMatches(expected: string, provided: unknown): boolean {
  if (typeof provided !== "string") return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** A fresh RCON password per server, so one leaked value exposes nothing else. */
function newRconPassword(): string {
  return randomBytes(24).toString("base64url");
}

/** RCON host port for a game port: high, unlikely to collide. */
function deriveRconPort(gamePort: number): number {
  return 30000 + (gamePort % 20000);
}

export async function buildServer(config: Config): Promise<FastifyInstance> {
  const app = Fastify({ logger: { level: config.logLevel } });
  await app.register(fastifyCookie);
  await app.register(fastifyWebsocket);

  const hub = new Hub();

  // Serve the built web UI when a build directory is configured, so one
  // process handles both API and frontend in production.
  if (config.webRoot) {
    const webRoot = resolve(config.webRoot);
    if (existsSync(join(webRoot, "index.html"))) {
      await app.register(fastifyStatic, { root: webRoot, wildcard: false });
      // SPA fallback: unknown non-API GETs render the app shell.
      app.setNotFoundHandler((request, reply) => {
        const url = request.raw.url ?? "/";
        const isApi = /^\/(api|ws|agent|healthz)/.test(url);
        if (request.method === "GET" && !isApi) {
          return reply.type("text/html").sendFile("index.html");
        }
        return reply.code(404).send({ error: "not found" });
      });
      app.log.info({ webRoot }, "serving web UI");
    } else {
      app.log.warn({ webRoot }, "webRoot has no index.html; not serving UI");
    }
  }

  const users = new UserStore(
    join(config.stateDir, "users.json"),
    app.log as unknown as import("../../agent/src/log.js").Logger,
  );
  await users.load();
  const sessions = new SessionCodec(config.sessionSecret);
  const { requireAuth, requireAdmin, userIdFor } = registerAuth(
    app, config, users, sessions,
  );

  // Bootstrap: create the first user from config if none exist yet.
  if (users.count() === 0) {
    if (config.adminPassword) {
      try {
        await users.create(config.adminUsername, config.adminPassword);
        app.log.info({ username: config.adminUsername }, "bootstrap user created");
      } catch (err) {
        app.log.error({ err }, "could not create bootstrap user");
      }
    } else {
      app.log.warn(
        "no users exist and MCPANEL_ADMIN_PASSWORD is unset; nobody can sign in",
      );
    }
  }

  app.get("/healthz", async () => ({
    ok: true,
    agents: hub.agentCount(),
    browsers: hub.browserCount(),
    servers: hub.ownedServers(),
    // Per-agent detail, so two agents with the same server id are visible.
    agentIds: hub.agentIds(),
    locations: hub.serverLocations(),
    duplicates: hub.duplicateServers(),
  }));

  /** Every known server and its spec, for the UI's list and forms. */
  app.get("/api/servers", { preHandler: requireAuth }, async () => {
    // The RCON password stays between panel and agent.
    return hub.allRecords().map(({ rconPassword: _secret, ...record }) => record);
  });

  /** Versions a server type can run, newest first. */
  app.get("/api/versions", { preHandler: requireAuth }, async (request, reply) => {
    const type = CreateServer.shape.type.safeParse((request.query as { type?: string }).type);
    if (!type.success) return reply.code(400).send({ error: "unknown server type" });
    try {
      return await listVersions(type.data);
    } catch (err) {
      app.log.warn({ err }, "version list unavailable");
      return reply.code(502).send({ error: "could not fetch the version list" });
    }
  });

  /** Create a new server. */
  app.post("/api/servers", { preHandler: requireAdmin }, async (request, reply) => {
    const parsed = CreateServer.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
      });
    }
    // Creating needs an explicit owner: with several agents connected there is
    // no correct agent to guess.
    const agentIds = hub.agentIds();
    const targetAgent = parsed.data.agentId ?? (agentIds.length === 1 ? agentIds[0] : null);
    if (!targetAgent) {
      return reply.code(400).send({
        error: agentIds.length === 0
          ? "no agent connected"
          : `agentId is required with ${agentIds.length} agents connected`,
        agents: agentIds,
      });
    }
    if (!agentIds.includes(targetAgent)) {
      return reply.code(400).send({ error: `no such agent: ${targetAgent}`, agents: agentIds });
    }

    // Which Java image and loader build this version needs.
    const runtime = await runtimeFor(parsed.data.type, parsed.data.version);
    const result = await hub.request("create", parsed.data.id, {
      agentId: targetAgent,
      spec: {
        type: parsed.data.type,
        version: parsed.data.version,
        memoryMb: parsed.data.memoryMb,
        cpus: parsed.data.cpus,
        port: parsed.data.port,
        // Offset from the game port so callers rarely need to think about it.
        rconPort: parsed.data.rconPort ?? deriveRconPort(parsed.data.port),
        rconPassword: newRconPassword(),
        ...runtime,
      },
    }, 15 * 60_000);
    if (!result.ok) {
      return reply.code(result.error === "no agent connected" ? 503 : 500).send({
        error: result.error ?? "create failed",
      });
    }
    return reply.code(201).send({ ok: true, server: parsed.data.id });
  });

  /** Start, stop, restart or delete an existing server. */
  app.post("/api/servers/:id/:action", { preHandler: requireAdmin }, async (request, reply) => {
    const params = request.params as { id?: string; action?: string };
    const id = params.id ?? "";
    const action = params.action ?? "";

    if (!SERVER_ID.test(id)) {
      return reply.code(400).send({ error: "invalid server id" });
    }
    if (!["start", "stop", "restart", "delete"].includes(action)) {
      return reply.code(400).send({ error: "invalid action" });
    }

    const result = await hub.request(
      action as "start" | "stop" | "restart" | "delete",
      id,
    );
    if (!result.ok) {
      return reply.code(500).send({ error: result.error ?? `${action} failed` });
    }
    return { ok: true };
  });

  /** List a directory inside a server's data directory. */
  app.get("/api/servers/:id/files", { preHandler: requireAuth }, async (request, reply) => {
    const params = request.params as { id?: string };
    const query = request.query as { path?: string };
    const id = params.id ?? "";
    if (!SERVER_ID.test(id)) return reply.code(400).send({ error: "invalid server id" });

    const result = await hub.request("files.list", id, { path: query.path ?? "" });
    if (!result.ok) return reply.code(500).send({ error: result.error });
    return result.data;
  });

  /** Read one file as text. */
  app.get("/api/servers/:id/files/read", { preHandler: requireAuth }, async (request, reply) => {
    const params = request.params as { id?: string };
    const query = request.query as { path?: string };
    const id = params.id ?? "";
    if (!SERVER_ID.test(id)) return reply.code(400).send({ error: "invalid server id" });
    if (!query.path) return reply.code(400).send({ error: "path required" });

    const result = await hub.request("files.read", id, { path: query.path });
    if (!result.ok) return reply.code(400).send({ error: result.error });
    return { content: result.data };
  });

  /** Save a text file. */
  app.put("/api/servers/:id/files", { preHandler: requireAdmin }, async (request, reply) => {
    const params = request.params as { id?: string };
    const body = request.body as { path?: string; content?: string } | undefined;
    const id = params.id ?? "";
    if (!SERVER_ID.test(id)) return reply.code(400).send({ error: "invalid server id" });
    if (!body?.path || typeof body.content !== "string") {
      return reply.code(400).send({ error: "path and content required" });
    }

    const result = await hub.request("files.write", id, {
      path: body.path,
      content: body.content,
    });
    if (!result.ok) return reply.code(400).send({ error: result.error });
    return { ok: true };
  });

  /** Delete a file or directory. */
  app.delete("/api/servers/:id/files", { preHandler: requireAdmin }, async (request, reply) => {
    const params = request.params as { id?: string };
    const query = request.query as { path?: string };
    const id = params.id ?? "";
    if (!SERVER_ID.test(id)) return reply.code(400).send({ error: "invalid server id" });
    if (!query.path) return reply.code(400).send({ error: "path required" });

    const result = await hub.request("files.delete", id, { path: query.path });
    if (!result.ok) return reply.code(400).send({ error: result.error });
    return { ok: true };
  });


  /** List schedules for a server. */
  app.get("/api/servers/:id/schedules", { preHandler: requireAuth }, async (request, reply) => {
    const params = request.params as { id?: string };
    const id = params.id ?? "";
    if (!SERVER_ID.test(id)) return reply.code(400).send({ error: "invalid server id" });

    const result = await hub.request("schedules.list", id);
    if (!result.ok) return reply.code(503).send({ error: result.error });
    return result.data;
  });

  /** Create a schedule: a recurring backup or restart. */
  app.post("/api/servers/:id/schedules", { preHandler: requireAdmin }, async (request, reply) => {
    const params = request.params as { id?: string };
    const id = params.id ?? "";
    if (!SERVER_ID.test(id)) return reply.code(400).send({ error: "invalid server id" });

    const parsed = NewSchedule.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
      });
    }

    const result = await hub.request("schedules.create", id, {
      task: parsed.data.task,
      everyMinutes: parsed.data.everyMinutes,
    });
    if (!result.ok) return reply.code(503).send({ error: result.error });
    return reply.code(201).send(result.data);
  });

  /** Delete a schedule. */
  app.delete(
    "/api/servers/:id/schedules/:scheduleId",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const params = request.params as { id?: string; scheduleId?: string };
      const id = params.id ?? "";
      const scheduleId = params.scheduleId ?? "";
      if (!SERVER_ID.test(id)) return reply.code(400).send({ error: "invalid server id" });
      if (!/^[0-9a-f-]{36}$/.test(scheduleId)) {
        return reply.code(400).send({ error: "invalid schedule id" });
      }

      const result = await hub.request("schedules.delete", id, { scheduleId });
      if (!result.ok) return reply.code(404).send({ error: result.error });
      return { ok: true };
    },
  );

  /** Search Modrinth for mods or plugins matching a server's type/version. */
  app.get("/api/servers/:id/mods", { preHandler: requireAuth }, async (request, reply) => {
    const params = request.params as { id?: string };
    const query = request.query as { q?: string; type?: string };
    const id = params.id ?? "";
    if (!SERVER_ID.test(id)) return reply.code(400).send({ error: "invalid server id" });

    const record = hub.recordFor(id);
    // Without a known server type there is nothing sensible to filter by.
    if (!record) return reply.code(404).send({ error: "unknown server" });

    const projectType = record.type === "PAPER" || record.type === "VANILLA" ? "plugin" : "mod";
    try {
      const results = await searchMods({
        query: query.q ?? "",
        projectType,
        loader: loaderFor(record.type),
        gameVersion: record.version,
      });
      return { results, installDir: installDirFor(record.type), projectType };
    } catch (err) {
      const message = err instanceof Error ? err.message : "search failed";
      return reply.code(502).send({ error: message });
    }
  });

  /** Install a project's newest matching version into the server directory. */
  app.post("/api/servers/:id/mods", { preHandler: requireAdmin }, async (request, reply) => {
    const params = request.params as { id?: string };
    const body = request.body as { slug?: string } | undefined;
    const id = params.id ?? "";
    if (!SERVER_ID.test(id)) return reply.code(400).send({ error: "invalid server id" });
    if (!body?.slug || !/^[a-z0-9][a-z0-9-]{1,64}$/i.test(body.slug)) {
      return reply.code(400).send({ error: "invalid slug" });
    }

    const record = hub.recordFor(id);
    if (!record) return reply.code(404).send({ error: "unknown server" });

    let versions;
    try {
      versions = await projectVersions({
        slug: body.slug,
        loader: loaderFor(record.type),
        gameVersion: record.version,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "lookup failed";
      return reply.code(502).send({ error: message });
    }

    const chosen = versions.find((v) => v.file !== null);
    if (!chosen?.file) {
      return reply.code(404).send({ error: "no compatible version found" });
    }

    // The filename arrives from a remote API, so treat it as untrusted.
    const filename = safeFilename(chosen.file.filename);
    if (!filename) {
      return reply.code(502).send({ error: `refusing unsafe filename: ${chosen.file.filename}` });
    }

    const dir = installDirFor(record.type);
    const result = await hub.request("files.install", id, {
      path: `${dir}/${filename}`,
      url: chosen.file.url,
    });
    if (!result.ok) return reply.code(502).send({ error: result.error ?? "install failed" });

    return reply.code(201).send({
      ok: true,
      path: `${dir}/${filename}`,
      version: chosen.versionNumber,
    });
  });

  /** List backups for a server. */
  app.get("/api/servers/:id/backups", { preHandler: requireAuth }, async (request, reply) => {
    const params = request.params as { id?: string };
    const id = params.id ?? "";
    if (!SERVER_ID.test(id)) return reply.code(400).send({ error: "invalid server id" });

    const result = await hub.request("backups.list", id);
    if (!result.ok) return reply.code(500).send({ error: result.error });
    return result.data;
  });

  /** Create a backup now. */
  app.post("/api/servers/:id/backups", { preHandler: requireAdmin }, async (request, reply) => {
    const params = request.params as { id?: string };
    const id = params.id ?? "";
    if (!SERVER_ID.test(id)) return reply.code(400).send({ error: "invalid server id" });

    const result = await hub.request("backups.create", id);
    if (!result.ok) return reply.code(500).send({ error: result.error });
    return reply.code(201).send(result.data);
  });

  /** Restore or delete a backup. */
  app.post("/api/servers/:id/backups/:backupId/:action", { preHandler: requireAdmin }, async (request, reply) => {
    const params = request.params as { id?: string; backupId?: string; action?: string };
    const id = params.id ?? "";
    const backupId = params.backupId ?? "";
    const action = params.action ?? "";
    if (!SERVER_ID.test(id)) return reply.code(400).send({ error: "invalid server id" });
    if (!/^[0-9]{8}-[0-9]{6}-[a-z0-9]{4}$/.test(backupId)) {
      return reply.code(400).send({ error: "invalid backup id" });
    }
    if (!["restore", "delete"].includes(action)) {
      return reply.code(400).send({ error: "invalid action" });
    }

    const result = await hub.request(`backups.${action}`, id, { backupId });
    if (!result.ok) return reply.code(500).send({ error: result.error });
    return { ok: true };
  });

  /** Agent dials in here. Auth via token query param. */
  app.get("/agent/socket", { websocket: true }, (socket, request) => {
    const token = (request.query as Record<string, unknown> | undefined)?.token;
    if (!tokenMatches(config.agentToken, token)) {
      app.log.warn("agent auth rejected");
      socket.close(4001, "unauthorized");
      return;
    }

    // The agent identifies itself in its `hello`; nothing is registered until
    // then, so an agent never gets a throwaway id that outlives reconnects.
    let agentId: string | null = null;

    socket.on("message", (raw: Buffer) => {
      const msg = parseAgentMessage(raw.toString());
      if (!msg) {
        app.log.warn("dropping malformed agent message");
        return;
      }

      if (msg.type === "hello") {
        if (!/^[a-z0-9][a-z0-9-]{2,40}$/.test(msg.agentId)) {
          app.log.warn({ agentId: msg.agentId }, "agent sent an invalid id");
          socket.close(4002, "invalid agent id");
          return;
        }
        // A reconnect with the same id replaces the old socket. The old
        // socket's close handler must not tear down the new registration, so
        // it is detached from this identity before the swap.
        if (agentId !== msg.agentId) {
          agentId = msg.agentId;
          hub.addAgent(agentId, socket);
          app.log.info({ agentId }, "agent connected");
        }
        hub.registerServers(agentId, msg.servers, msg.records);
        app.log.info({ agentId, servers: msg.servers }, "agent registered servers");
        return;
      }

      if (!agentId) {
        // Anything before hello has no attributable owner.
        app.log.warn("dropping agent message before hello");
        return;
      }
      hub.fromAgent(agentId, msg);
    });

    socket.on("close", () => {
      // Only deregister if this socket is still the one registered. A
      // reconnect replaces the entry, and the old socket closing must not
      // tear down the newer connection.
      if (agentId && hub.socketFor(agentId) === socket) {
        hub.removeAgent(agentId);
        app.log.info({ agentId }, "agent disconnected");
      }
    });

    socket.on("error", (err: Error) => {
      app.log.error({ agentId, err: err.message }, "agent socket error");
    });
  });

  /** Browsers connect here. Auth comes with real sessions later. */
  app.get("/ws", { websocket: true }, (socket, request) => {
    // The upgrade carries cookies, so bind the socket to the signed session.
    const session = userIdFor(request.headers.cookie);
    if (!session) {
      socket.close(4001, "unauthorized");
      return;
    }

    hub.addBrowser(socket);
    app.log.info({ username: session.username }, "browser connected");

    socket.on("message", (raw: Buffer) => {
      const parsed = parseClientMessage(raw.toString());
      if (!parsed) return;
      if (parsed.type === "command") {
        const routed = hub.sendCommand(parsed.server, parsed.command);
        if (!routed) {
          socket.send(
            JSON.stringify({
              type: "error",
              server: parsed.server,
              message: "no agent owns that server",
            }),
          );
        }
      }
    });

    socket.on("close", () => {
      hub.removeBrowser(socket);
    });
  });

  return app;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseAgentMessage(raw: string): AgentMessage | AgentReply | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value) || typeof value.type !== "string") return null;
    return value as AgentMessage | AgentReply;
  } catch {
    return null;
  }
}

function parseClientMessage(
  raw: string,
): { type: "command"; server: string; command: string } | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (
      isRecord(value) &&
      value.type === "command" &&
      typeof value.server === "string" &&
      typeof value.command === "string"
    ) {
      return { type: "command", server: value.server, command: value.command };
    }
    return null;
  } catch {
    return null;
  }
}
