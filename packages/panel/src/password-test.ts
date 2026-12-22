import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { loadConfig } from "./config.js";
import { buildServer } from "./server.js";

const run = promisify(execFile);
const PORT = 18098;
const OLD = "original-password-1";
const NEW = "brand-new-password-2";

/** Proves the change-password route and the offline CLI reset both work. */
async function main() {
  const stateDir = await mkdtemp(join(tmpdir(), "mcpanel-pw-"));
  const config = loadConfig({
    ...process.env,
    PORT: String(PORT),
    AGENT_TOKEN: "pwtest-agent-token-abc123456",
    SESSION_SECRET: "pw-test-session-secret-0123456789ab",
    STATE_DIR: stateDir,
    ADMIN_USER: "admin",
    ADMIN_PASSWORD: OLD,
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

  const attemptLogin = async (password: string) => {
    const res = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "admin", password }),
    });
    return { status: res.status, cookie: (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "" };
  };

  console.log("password management test");

  await step("bootstrap password works", async () => {
    const r = await attemptLogin(OLD);
    if (r.status !== 200) throw new Error(`${r.status}`);
  });

  const login = await attemptLogin(OLD);
  const cookie = login.cookie;

  await step("change endpoint refuses a bad current password", async () => {
    const res = await fetch(`${base}/api/auth/password`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ currentPassword: "not-the-password", newPassword: NEW }),
    });
    if (res.status !== 401) throw new Error(`${res.status}`);
  });

  await step("change endpoint refuses a short new password", async () => {
    const res = await fetch(`${base}/api/auth/password`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ currentPassword: OLD, newPassword: "short" }),
    });
    if (res.status !== 400) throw new Error(`${res.status}`);
  });

  await step("change endpoint refuses reusing the same password", async () => {
    const res = await fetch(`${base}/api/auth/password`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ currentPassword: OLD, newPassword: OLD }),
    });
    if (res.status !== 400) throw new Error(`${res.status}`);
  });

  await step("change endpoint rejects an unauthenticated caller", async () => {
    const res = await fetch(`${base}/api/auth/password`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ currentPassword: OLD, newPassword: NEW }),
    });
    if (res.status !== 401) throw new Error(`${res.status}`);
  });

  await step("change endpoint applies the new password", async () => {
    const res = await fetch(`${base}/api/auth/password`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ currentPassword: OLD, newPassword: NEW }),
    });
    if (res.status !== 200) throw new Error(`${res.status} ${await res.text()}`);
  });

  await step("old password no longer works", async () => {
    const r = await attemptLogin(OLD);
    if (r.status !== 401) throw new Error(`old password still accepted: ${r.status}`);
  });

  await step("new password works", async () => {
    const r = await attemptLogin(NEW);
    if (r.status !== 200) throw new Error(`new password rejected: ${r.status}`);
  });

  await step("stored hash is argon2id, not plaintext", async () => {
    const raw = await readFile(join(stateDir, "users.json"), "utf8");
    if (raw.includes(NEW) || raw.includes(OLD)) throw new Error("plaintext password in store");
    if (!raw.includes("$argon2id$")) throw new Error("hash is not argon2id");
  });

  await app.close();

  // --- offline CLI reset ---
  const cli = join(import.meta.dirname, "reset-password.ts");

  await step("CLI resets to an explicit password", async () => {
    await run("npx", ["tsx", cli, "admin", "cli-reset-password-3"], {
      env: { ...process.env, MCPANEL_STATE_DIR: stateDir },
    });
  });

  await step("CLI-reset password works after restart", async () => {
    const app2 = await buildServer(config);
    await app2.listen({ host: "127.0.0.1", port: PORT });
    const res = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "cli-reset-password-3" }),
    });
    await app2.close();
    if (res.status !== 200) throw new Error(`${res.status}`);
  });

  await step("CLI generates a random password when none is given", async () => {
    const { stdout } = await run("npx", ["tsx", cli, "admin"], {
      env: { ...process.env, MCPANEL_STATE_DIR: stateDir },
    });
    const match = /new password: (\S+)/.exec(stdout);
    if (!match) throw new Error(`no password echoed: ${stdout}`);

    const app3 = await buildServer(config);
    await app3.listen({ host: "127.0.0.1", port: PORT });
    const res = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "admin", password: match[1] }),
    });
    await app3.close();
    if (res.status !== 200) throw new Error(`generated password rejected: ${res.status}`);
  });

  await step("CLI rejects an unknown user", async () => {
    let code = 0;
    try {
      await run("npx", ["tsx", cli, "nobody"], {
        env: { ...process.env, MCPANEL_STATE_DIR: stateDir },
      });
    } catch (err) {
      code = (err as { code?: number }).code ?? 1;
    }
    if (code === 0) throw new Error("unknown user was accepted");
  });

  await step("CLI reports an empty store clearly", async () => {
    const emptyDir = await mkdtemp(join(tmpdir(), "mcpanel-empty-"));
    await writeFile(
      join(emptyDir, "users.json"),
      JSON.stringify({ version: 1, users: {} }),
    );
    let stderr = "";
    try {
      await run("npx", ["tsx", cli, "admin"], {
        env: { ...process.env, MCPANEL_STATE_DIR: emptyDir },
      });
    } catch (err) {
      stderr = String((err as { stderr?: string }).stderr ?? "");
    }
    await rm(emptyDir, { recursive: true, force: true });
    if (!stderr.includes("no users found")) throw new Error(`unexpected: ${stderr}`);
  });

  await rm(stateDir, { recursive: true, force: true });
  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
