import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "./config.js";
import { buildServer } from "./server.js";

const PORT = 18112;
const ADMIN_PW = "admin-password-123";
const VIEWER_PW = "viewer-password-123";

/** Proves roles: viewers read, admins mutate, admins manage users. */
async function main() {
  const stateDir = await mkdtemp(join(tmpdir(), "mcpanel-roles-"));
  const config = loadConfig({
    ...process.env,
    PORT: String(PORT),
    AGENT_TOKEN: "roles-agent-token-abc123456",
    SESSION_SECRET: "roles-session-secret-0123456789abc",
    STATE_DIR: stateDir,
    ADMIN_USER: "admin",
    ADMIN_PASSWORD: ADMIN_PW,
    LOG_LEVEL: "error",
  } as NodeJS.ProcessEnv);

  const app = await buildServer(config);
  await app.listen({ host: "127.0.0.1", port: PORT });
  const base = `http://127.0.0.1:${PORT}`;

  let failures = 0;
  const step = async (label: string, fn: () => Promise<void>) => {
    try { await fn(); console.log(`  ok    ${label}`); }
    catch (err) {
      failures++;
      console.log(`  FAIL  ${label}: ${err instanceof Error ? err.message : err}`);
    }
  };

  const login = async (username: string, password: string) => {
    const res = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    if (res.status !== 200) throw new Error(`login ${username}: ${res.status}`);
    return (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  };

  const call = async (cookie: string, method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };

  console.log("roles test");

  const adminCookie = await login("admin", ADMIN_PW);

  await step("bootstrap admin has role admin", async () => {
    const r = await call(adminCookie, "GET", "/api/auth/me");
    if (r.body.role !== "admin") throw new Error(JSON.stringify(r.body));
  });

  await step("admin creates a viewer", async () => {
    const r = await call(adminCookie, "POST", "/api/users", {
      username: "watcher", password: VIEWER_PW, role: "viewer",
    });
    if (r.status !== 201) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
    if (r.body.role !== "viewer") throw new Error(JSON.stringify(r.body));
    if (r.body.passwordHash) throw new Error("hash leaked to the client");
  });

  const viewerCookie = await login("watcher", VIEWER_PW);

  await step("viewer session carries the viewer role", async () => {
    const r = await call(viewerCookie, "GET", "/api/auth/me");
    if (r.body.role !== "viewer") throw new Error(JSON.stringify(r.body));
  });

  await step("viewer may read server listings", async () => {
    for (const path of [
      "/api/servers/foo/files",
      "/api/servers/foo/backups",
      "/api/servers/foo/schedules",
    ]) {
      const r = await call(viewerCookie, "GET", path);
      if (r.status === 401 || r.status === 403) {
        throw new Error(`${path} -> ${r.status}`);
      }
    }
  });

  await step("viewer is rejected on every destructive route", async () => {
    const routes: Array<[string, string, unknown?]> = [
      ["POST", "/api/servers", { id: "newone", type: "VANILLA", version: "1.21.4", memoryMb: 1024, cpus: 1, port: 25580 }],
      ["POST", "/api/servers/foo/start"],
      ["POST", "/api/servers/foo/delete"],
      ["PUT", "/api/servers/foo/files", { path: "server.properties", content: "x" }],
      ["DELETE", "/api/servers/foo/files?path=server.properties"],
      ["POST", "/api/servers/foo/schedules", { task: "backup", everyMinutes: 60 }],
      ["DELETE", "/api/servers/foo/schedules/00000000-0000-0000-0000-000000000000"],
      ["POST", "/api/servers/foo/backups"],
      ["POST", "/api/servers/foo/backups/20260101-000000-aaaa/restore"],
      ["POST", "/api/servers/foo/mods", { slug: "sodium" }],
    ];
    for (const [method, path, body] of routes) {
      const r = await call(viewerCookie, method, path, body);
      if (r.status !== 403) {
        throw new Error(`${method} ${path} -> ${r.status}, expected 403`);
      }
    }
  });

  await step("viewer cannot list, create or delete users", async () => {
    for (const [method, path, body] of [
      ["GET", "/api/users"],
      ["POST", "/api/users", { username: "sneaky", password: "sneaky-password", role: "admin" }],
      ["PATCH", "/api/users/x", { role: "admin" }],
      ["DELETE", "/api/users/x"],
    ] as Array<[string, string, unknown?]>) {
      const r = await call(viewerCookie, method, path, body);
      if (r.status !== 403) throw new Error(`${method} ${path} -> ${r.status}`);
    }
  });

  await step("admin passes the admin gate", async () => {
    // No agent is connected, so a 503/500 is expected; a 403 is not.
    const r = await call(adminCookie, "POST", "/api/servers", {
      id: "adminone", type: "VANILLA", version: "1.21.4",
      memoryMb: 1024, cpus: 1, port: 25581,
    });
    if (r.status === 403 || r.status === 401) throw new Error(`${r.status}`);
  });

  await step("admin lists users", async () => {
    const r = await call(adminCookie, "GET", "/api/users");
    if (r.status !== 200) throw new Error(`${r.status}`);
    if (!Array.isArray(r.body) || r.body.length !== 2) throw new Error(JSON.stringify(r.body));
    if (r.body.some((u: any) => u.passwordHash)) throw new Error("hash leaked");
  });

  await step("admin promotes the viewer to admin", async () => {
    const list = await call(adminCookie, "GET", "/api/users");
    const viewer = list.body.find((u: any) => u.username === "watcher");
    const r = await call(adminCookie, "PATCH", `/api/users/${viewer.id}`, { role: "admin" });
    if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);

    // A new login must carry the new role.
    const freshCookie = await login("watcher", VIEWER_PW);
    const me = await call(freshCookie, "GET", "/api/auth/me");
    if (me.body.role !== "admin") throw new Error(`role is ${me.body.role}`);

    // Put it back for the remaining checks.
    await call(adminCookie, "PATCH", `/api/users/${viewer.id}`, { role: "viewer" });
  });

  await step("admin deletes the viewer", async () => {
    const list = await call(adminCookie, "GET", "/api/users");
    const viewer = list.body.find((u: any) => u.username === "watcher");
    const r = await call(adminCookie, "DELETE", `/api/users/${viewer.id}`);
    if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);

    const after = await call(adminCookie, "GET", "/api/users");
    if (after.body.length !== 1) throw new Error(`${after.body.length}`);
  });

  await step("deleted user can no longer sign in", async () => {
    const res = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "watcher", password: VIEWER_PW }),
    });
    if (res.status !== 401) throw new Error(`${res.status}`);
  });

  await step("cannot delete your own account", async () => {
    const me = await call(adminCookie, "GET", "/api/auth/me");
    void me;
    const list = await call(adminCookie, "GET", "/api/users");
    const self = list.body.find((u: any) => u.username === "admin");
    const r = await call(adminCookie, "DELETE", `/api/users/${self.id}`);
    if (r.status !== 400) throw new Error(`${r.status}`);
  });

  await step("cannot demote the last admin", async () => {
    const list = await call(adminCookie, "GET", "/api/users");
    const self = list.body.find((u: any) => u.username === "admin");
    const r = await call(adminCookie, "PATCH", `/api/users/${self.id}`, { role: "viewer" });
    if (r.status !== 400) throw new Error(`${r.status}`);
  });

  await step("rejects an invalid role", async () => {
    const r = await call(adminCookie, "POST", "/api/users", {
      username: "badrole", password: "password-123456", role: "superuser",
    });
    if (r.status !== 400) throw new Error(`${r.status}`);
  });

  await step("rejects a weak password", async () => {
    const r = await call(adminCookie, "POST", "/api/users", {
      username: "weak", password: "short", role: "viewer",
    });
    if (r.status !== 400) throw new Error(`${r.status}`);
  });

  await app.close();
  await rm(stateDir, { recursive: true, force: true });
  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
