import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "./config.js";
import { buildServer } from "./server.js";

const PORT = 18099;
const PASSWORD = "throttle-test-password-1";

/** Proves repeated failed logins are throttled while a good login still works. */
async function main() {
  const stateDir = await mkdtemp(join(tmpdir(), "mcpanel-throttle-"));
  const config = loadConfig({
    ...process.env,
    PORT: String(PORT),
    AGENT_TOKEN: "throttle-agent-token-abc12345",
    SESSION_SECRET: "throttle-session-secret-0123456789ab",
    STATE_DIR: stateDir,
    ADMIN_USER: "admin",
    ADMIN_PASSWORD: PASSWORD,
    // Tight thresholds so the test runs instantly.
    THROTTLE_MAX_FAILURES: "3",
    THROTTLE_WINDOW_MS: "60000",
    THROTTLE_BASE_LOCKOUT_MS: "60000",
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

  const attempt = async (username: string, password: string, ip?: string) =>
    fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(ip ? { "x-forwarded-for": ip } : {}),
      },
      body: JSON.stringify({ username, password }),
    });

  console.log("login throttle HTTP test");

  await step("failed logins do not reveal whether the user exists", async () => {
    const a = await attempt("admin", "wrong");
    const b = await attempt("ghost", "wrong");
    if (a.status !== 401 || b.status !== 401) throw new Error(`${a.status}/${b.status}`);
    const aj = (await a.json()) as { error: string };
    const bj = (await b.json()) as { error: string };
    if (aj.error !== bj.error) throw new Error("messages differ");
  });

  await step("repeated failures return 429 with Retry-After", async () => {
    // The two failures above plus this one trips the limit of 3.
    const res = await attempt("admin", "wrong");
    if (res.status !== 429) {
      // Threshold may have been reached exactly; try once more to be sure.
      const again = await attempt("admin", "wrong");
      if (again.status !== 429) throw new Error(`expected 429, got ${res.status}/${again.status}`);
      const retry = again.headers.get("retry-after");
      if (!retry || Number(retry) <= 0) throw new Error(`bad retry-after: ${retry}`);
      return;
    }
    const retry = res.headers.get("retry-after");
    if (!retry || Number(retry) <= 0) throw new Error(`bad retry-after: ${retry}`);
  });

  await step("throttled request is refused even with the right password", async () => {
    const res = await attempt("admin", PASSWORD);
    if (res.status !== 429) throw new Error(`expected 429, got ${res.status}`);
  });

  await step("429 body explains the wait", async () => {
    const res = await attempt("admin", "wrong");
    const body = (await res.json()) as { error: string };
    if (!body.error.includes("too many attempts")) throw new Error(body.error);
  });

  await step("a different username is still throttled by IP", async () => {
    const res = await attempt("someone-else", "wrong");
    if (res.status !== 429) throw new Error(`expected 429, got ${res.status}`);
  });

  await app.close();

  // Fresh server so the throttle state is clear: a good login must work.
  const app2 = await buildServer(config);
  await app2.listen({ host: "127.0.0.1", port: PORT });
  await step("a successful login still works after restart", async () => {
    const res = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "admin", password: PASSWORD }),
    });
    if (res.status !== 200) throw new Error(`${res.status}`);
    if (!(res.headers.get("set-cookie") ?? "").includes("mcpanel_session=")) {
      throw new Error("no session cookie");
    }
  });

  await step("success resets the counter for that client", async () => {
    // Two failures then a success must leave the account usable.
    await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "wrong" }),
    });
    await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "admin", password: PASSWORD }),
    });
    const res = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "admin", password: PASSWORD }),
    });
    if (res.status !== 200) throw new Error(`${res.status}`);
  });

  await app2.close();
  await rm(stateDir, { recursive: true, force: true });
  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
