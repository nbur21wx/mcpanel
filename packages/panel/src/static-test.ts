import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "./config.js";
import { buildServer } from "./server.js";

const PORT = 18120;

/** The panel can serve the built UI without shadowing the API. */
async function main() {
  const webRoot = await mkdtemp(join(tmpdir(), "mcpanel-website-"));
  const stateDir = await mkdtemp(join(tmpdir(), "mcpanel-webstate-"));
  await mkdir(join(webRoot, "assets"), { recursive: true });
  await writeFile(join(webRoot, "index.html"), "<!doctype html><title>ui shell</title>");
  await writeFile(join(webRoot, "assets", "app.js"), "console.log('hi')");

  const config = loadConfig({
    ...process.env,
    PORT: String(PORT),
    AGENT_TOKEN: "static-agent-token-abc12345",
    SESSION_SECRET: "static-session-secret-0123456789ab",
    STATE_DIR: stateDir,
    WEB_ROOT: webRoot,
    ADMIN_USER: "admin",
    ADMIN_PASSWORD: "static-password-123",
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

  console.log("static UI serving test");

  await step("serves index.html at /", async () => {
    const res = await fetch(`${base}/`);
    if (res.status !== 200) throw new Error(`${res.status}`);
    const body = await res.text();
    if (!body.includes("ui shell")) throw new Error(body);
  });

  await step("serves hashed assets", async () => {
    const res = await fetch(`${base}/assets/app.js`);
    if (res.status !== 200) throw new Error(`${res.status}`);
    if (!(await res.text()).includes("console.log")) throw new Error("wrong asset");
  });

  await step("SPA fallback for client routes", async () => {
    const res = await fetch(`${base}/servers/abc`);
    if (res.status !== 200) throw new Error(`${res.status}`);
    if (!(await res.text()).includes("ui shell")) throw new Error("no shell");
  });

  await step("does not shadow /healthz", async () => {
    const res = await fetch(`${base}/healthz`);
    if (res.status !== 200) throw new Error(`${res.status}`);
    const body = (await res.json()) as { ok: boolean };
    if (!body.ok) throw new Error(JSON.stringify(body));
  });

  await step("does not shadow /api", async () => {
    const res = await fetch(`${base}/api/servers`);
    // 401 proves the API route handled it, not the static fallback.
    if (res.status !== 401) throw new Error(`${res.status}`);
    const body = (await res.json()) as { error: string };
    if (body.error !== "authentication required") throw new Error(JSON.stringify(body));
  });

  await step("unknown API path returns JSON, not the shell", async () => {
    const res = await fetch(`${base}/api/nope`);
    if (res.status !== 404) throw new Error(`${res.status}`);
    const body = (await res.json()) as { error?: string };
    if (body.error !== "not found") throw new Error(JSON.stringify(body));
  });

  await step("no webRoot means no static serving", async () => {
    const bare = loadConfig({
      ...process.env,
      PORT: "18121",
      AGENT_TOKEN: "static-agent-token-abc12345",
      SESSION_SECRET: "static-session-secret-0123456789ab",
      STATE_DIR: stateDir,
      LOG_LEVEL: "error",
    } as NodeJS.ProcessEnv);
    if (bare.webRoot !== undefined) throw new Error(`webRoot is ${bare.webRoot}`);
    const app2 = await buildServer(bare);
    await app2.listen({ host: "127.0.0.1", port: 18121 });
    const res = await fetch("http://127.0.0.1:18121/");
    await app2.close();
    if (res.status !== 404) throw new Error(`expected 404, got ${res.status}`);
  });

  await app.close();
  await rm(webRoot, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });

  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
