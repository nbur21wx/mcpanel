import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "./config.js";
import { buildServer } from "./server.js";

const PORT = 18096;
const SECRET = "test-session-secret-0123456789abcdef";
const AGENT_TOKEN = "authtest-agent-token-abc12345";

/** Proves unauthenticated access is rejected everywhere, and login works. */
async function main() {
  const stateDir = await mkdtemp(join(tmpdir(), "mcpanel-auth-"));
  const config = loadConfig({
    ...process.env,
    PORT: String(PORT),
    AGENT_TOKEN,
    SESSION_SECRET: SECRET,
    STATE_DIR: stateDir,
    ADMIN_USER: "admin",
    ADMIN_PASSWORD: "correct-horse-battery",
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

  console.log("panel auth test");

  await step("unauthenticated API calls are rejected", async () => {
    const routes: Array<[string, string]> = [
      ["GET", "/api/servers/foo/files"],
      ["PUT", "/api/servers/foo/files"],
      ["POST", "/api/servers"],
      ["POST", "/api/servers/foo/start"],
      ["GET", "/api/servers/foo/backups"],
      ["POST", "/api/servers/foo/backups"],
      ["DELETE", "/api/servers/foo/files"],
      ["POST", "/api/servers/foo/backups/20260101-000000-aaaa/restore"],
    ];
    for (const [method, path] of routes) {
      // No body: Fastify rejects an empty JSON body before preHandlers run,
      // which would mask whether the auth guard fired.
      const res = await fetch(`${base}${path}`, { method });
      if (res.status !== 401) {
        throw new Error(`${method} ${path} returned ${res.status}, expected 401`);
      }
    }
  });

  await step("unauthenticated browser websocket is closed", async () => {
    const code = await new Promise<number>((resolve) => {
      const socket = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
      socket.onclose = (event) => resolve(event.code);
      socket.onerror = () => resolve(-1);
    });
    if (code !== 4001 && code !== -1) throw new Error(`expected 4001, got ${code}`);
  });

  await step("me reports not signed in", async () => {
    const res = await fetch(`${base}/api/auth/me`);
    if (res.status !== 401) throw new Error(`${res.status}`);
  });

  await step("login with wrong password fails", async () => {
    const res = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "wrong-password" }),
    });
    if (res.status !== 401) throw new Error(`${res.status}`);
  });

  await step("login with unknown user fails identically", async () => {
    const res = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "nobody", password: "wrong-password" }),
    });
    if (res.status !== 401) throw new Error(`${res.status}`);
    const body = (await res.json()) as { error: string };
    if (body.error !== "invalid username or password") throw new Error(body.error);
  });

  await step("login sets an httpOnly session cookie", async () => {
    const res = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "correct-horse-battery" }),
    });
    if (res.status !== 200) throw new Error(`${res.status}`);
    const cookie = res.headers.get("set-cookie") ?? "";
    if (!cookie.includes("mcpanel_session=")) throw new Error(`no session cookie: ${cookie}`);
    if (!cookie.toLowerCase().includes("httponly")) throw new Error("cookie not httpOnly");
    if (!cookie.toLowerCase().includes("samesite=lax")) throw new Error("cookie not sameSite");
  });

  // Keep one signed-in session for the remaining checks.
  const login = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "correct-horse-battery" }),
  });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

  await step("authed request is allowed through", async () => {
    const res = await fetch(`${base}/api/servers/foo/backups`, {
      headers: { cookie },
    });
    // 500 not required: reaching the hub (not a 401) proves the guard passed.
    if (res.status === 401) throw new Error("guard rejected a valid session");
  });

  await step("tampered cookie is rejected", async () => {
    const res = await fetch(`${base}/api/servers/foo/backups`, {
      headers: { cookie: cookie.slice(0, -3) + "aaa" },
    });
    if (res.status !== 401) throw new Error(`expected 401, got ${res.status}`);
  });

  await step("authed browser websocket is accepted", async () => {
    const opened = await new Promise<boolean>((resolve) => {
      const socket = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, {
        headers: { cookie },
      } as never);
      socket.onopen = () => resolve(true);
      socket.onclose = () => resolve(false);
      socket.onerror = () => resolve(false);
    });
    if (!opened) throw new Error("authed socket was closed");
  });

  await step("agent socket still uses its own token", async () => {
    const bad = await new Promise<number>((resolve) => {
      const socket = new WebSocket(`ws://127.0.0.1:${PORT}/agent/socket?token=nope`);
      socket.onclose = (e) => resolve(e.code);
      socket.onerror = () => resolve(-1);
    });
    if (bad !== 4001 && bad !== -1) throw new Error(`bad token gave ${bad}`);

    const good = await new Promise<boolean>((resolve) => {
      const socket = new WebSocket(`ws://127.0.0.1:${PORT}/agent/socket?token=${AGENT_TOKEN}`);
      socket.onopen = () => resolve(true);
      socket.onclose = () => resolve(false);
      socket.onerror = () => resolve(false);
    });
    if (!good) throw new Error("valid agent token was rejected");
  });

  await step("logout clears the cookie", async () => {
    const res = await fetch(`${base}/api/auth/logout`, {
      method: "POST",
      headers: { cookie },
    });
    if (res.status !== 200) throw new Error(`${res.status}`);
    const cleared = res.headers.get("set-cookie") ?? "";
    if (!cleared.includes("mcpanel_session=")) throw new Error(`no clearing cookie: ${cleared}`);
  });

  await app.close();
  await rm(stateDir, { recursive: true, force: true });
  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
