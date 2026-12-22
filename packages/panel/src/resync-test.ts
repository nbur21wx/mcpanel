/**
 * Regression: servers must still be listed after the panel restarts while the
 * agent keeps running. Uses the real agent and panel with a stubbed Docker.
 */
import { PassThrough } from "node:stream";
import { WebSocket } from "ws";
import { Agent } from "../../agent/src/agent.js";
import { loadConfig as loadAgentConfig } from "../../agent/src/config.js";
import type { DockerManager } from "../../agent/src/docker.js";
import { createLogger } from "../../agent/src/log.js";
import { PanelConnection } from "../../agent/src/panel.js";
import type { Store } from "../../agent/src/store.js";
import { buildServer } from "./server.js";
import { login, testConfig, TEST_AGENT_TOKEN } from "./test-config.js";

const PORT = 18097;
const URL_BASE = `http://127.0.0.1:${PORT}`;
const EXPECTED = "alpha=running,beta=stopped";

const agentConfig = loadAgentConfig({
  MCPANEL_PANEL_URL: URL_BASE,
  MCPANEL_TOKEN: TEST_AGENT_TOKEN,
  MCPANEL_LOG_LEVEL: "error",
});

const docker = {
  listManaged: async () => ["alpha", "beta"],
  status: async (id: string) => ({
    state: id === "alpha" ? "running" : "stopped",
    startedAt: null,
    exitCode: null,
  }),
  attach: async () => new PassThrough(),
} as unknown as DockerManager;

const store = { list: () => [] } as unknown as Store;

let agent: Agent | null = null;
const connection = new PanelConnection(agentConfig, createLogger(agentConfig), {
  onOpen: async () => agent?.sync(),
  onCommand: async () => undefined,
  onRequest: async () => undefined,
});
agent = new Agent(
  createLogger(agentConfig), docker, connection,
  undefined as never, undefined as never, store, "resync-agent",
);

const config = await testConfig();
const startPanel = async () => {
  const app = await buildServer(config);
  await app.listen({ host: "127.0.0.1", port: PORT });
  return app;
};

/** The server list a freshly opened browser would show. */
const listed = async (): Promise<string> => {
  const cookie = await login(URL_BASE);
  const states = new Map<string, string>();
  const browser = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie } });
  browser.on("message", (raw) => {
    const msg = JSON.parse(raw.toString()) as { type: string; server: string; state: string };
    if (msg.type === "status") states.set(msg.server, msg.state);
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  browser.close();
  return [...states].map(([id, state]) => `${id}=${state}`).sort().join(",");
};

const connected = async () => {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const body = (await (await fetch(`${URL_BASE}/healthz`)).json()) as { agentIds: string[] };
    if (body.agentIds.includes("resync-agent")) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("agent never connected");
};

let failures = 0;
const check = async (label: string) => {
  await connected();
  const got = await listed();
  const ok = got === EXPECTED;
  if (!ok) failures++;
  console.log(ok ? `  ok    ${label}` : `  FAIL  ${label}: listed "${got}"`);
};

console.log("agent resync test");
let app = await startPanel();
await agent.start();
await check("servers listed on first connect");
await app.close();
app = await startPanel();
await check("servers listed after a panel restart");

agent.stop();
await app.close();
console.log(failures === 0 ? "all passed" : `${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
