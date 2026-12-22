/**
 * Shared config for panel tests: supplies the auth settings every test now
 * needs, so individual tests do not each hardcode them.
 */
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, type Config } from "./config.js";

export const TEST_AGENT_TOKEN = "test-agent-token-abc1234567";
export const TEST_SESSION_SECRET = "test-session-secret-0123456789abcdef";
export const TEST_ADMIN_USER = "testadmin";
export const TEST_ADMIN_PASSWORD = "test-password-123";

/** Load panel config with auth filled in. */
export async function testConfig(overrides: Record<string, string> = {}): Promise<
  Config & { stateDir: string }
> {
  const stateDir = overrides.STATE_DIR ?? (await mkdtemp(join(tmpdir(), "mcpanel-test-")));
  const config = loadConfig({
    ...process.env,
    AGENT_TOKEN: TEST_AGENT_TOKEN,
    SESSION_SECRET: TEST_SESSION_SECRET,
    STATE_DIR: stateDir,
    ADMIN_USER: TEST_ADMIN_USER,
    ADMIN_PASSWORD: TEST_ADMIN_PASSWORD,
    LOG_LEVEL: "error",
    ...overrides,
  } as NodeJS.ProcessEnv);
  return config as Config & { stateDir: string };
}

/** Sign in and return a Cookie header value for authenticated test requests. */
export async function login(base: string): Promise<string> {
  const res = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: TEST_ADMIN_USER, password: TEST_ADMIN_PASSWORD }),
  });
  if (!res.ok) throw new Error(`test login failed: ${res.status}`);
  return (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}
