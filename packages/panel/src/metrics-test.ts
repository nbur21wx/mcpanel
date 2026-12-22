import { mkdtemp, rm as rmDir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BackupManager } from "../../agent/src/backups.js";
import { FileStore } from "../../agent/src/files.js";
import { Store } from "../../agent/src/store.js";
import { loadConfig as loadAgentConfig } from "../../agent/src/config.js";
import { DockerManager } from "../../agent/src/docker.js";
import { MetricsPoller } from "../../agent/src/metrics.js";
import { createLogger } from "../../agent/src/log.js";
import { testConfig as loadPanelConfig, login, TEST_AGENT_TOKEN } from "./test-config.js";
import { buildServer } from "./server.js";

/**
 * End-to-end: create a Paper server through the API, boot it, and confirm the
 * metrics poller reports real player/TPS data over the panel socket.
 * Slow on first run (image pull + world generation).
 */
const PORT = 18095;
const TOKEN = TEST_AGENT_TOKEN;
const SERVER = "metricscheck";

async function main() {
  const stateDir = await mkdtemp(join(tmpdir(), "mcpanel-metrics-"));

  const panelConfig = await loadPanelConfig();
  const app = await buildServer(panelConfig);
  await app.listen({ host: "127.0.0.1", port: PORT });

  const agentConfig = loadAgentConfig({
    ...process.env,
    PANEL_URL: `http://127.0.0.1:${PORT}`,
    TOKEN,
    LOG_LEVEL: "warn",
  } as NodeJS.ProcessEnv);

  const logger = createLogger(agentConfig);
  const docker = new DockerManager(agentConfig, logger);
  const store = new Store(join(stateDir, "mcpanel.json"), logger);
  await store.load();

  const { Agent } = await import("../../agent/src/agent.js");
  const { PanelConnection } = await import("../../agent/src/panel.js");
  let agent: InstanceType<typeof Agent> | null = null;
  const panel = new PanelConnection(agentConfig, logger, {
    onOpen: async () => { if (agent) await agent.sync(); },
    onCommand: async (msg) => { if (agent) await agent.handleCommand(msg); },
    onRequest: async (msg) => { if (agent) await agent.handleRequest(msg); },
  });
  agent = new Agent(
    logger, docker, panel,
    new FileStore(agentConfig.dataRoot),
    new BackupManager(join(stateDir, "backups"), agentConfig.dataRoot, logger),
    store,
    "agent-test",
  );
  await agent.start();
  await new Promise((r) => setTimeout(r, 600));

  const poller = new MetricsPoller(docker, panel, logger, store);

  let failures = 0;
  const step = async (label: string, fn: () => Promise<void>) => {
    try { await fn(); console.log(`  ok    ${label}`); }
    catch (err) {
      failures++;
      console.log(`  FAIL  ${label}: ${err instanceof Error ? err.message : err}`);
    }
  };
  const cookie = await login(`http://127.0.0.1:${PORT}`);
  const post = async (path: string) => {
    const res = await fetch(`http://127.0.0.1:${PORT}${path}`, { method: "POST", headers: { cookie } });
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };

  console.log("metrics end-to-end test (boots a real server)");
  await docker.remove(SERVER).catch(() => undefined);

  const gamePort = 25590;

  await step("create a PAPER server via API", async () => {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/servers`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        id: SERVER, type: "PAPER", version: "1.21.4",
        memoryMb: 1536, cpus: 2, port: gamePort,
      }),
    });
    if (res.status !== 201) {
      throw new Error(`${res.status} ${JSON.stringify(await res.json().catch(() => null))}`);
    }
  });

  await step("store recorded the rcon port", async () => {
    const record = store.get(SERVER);
    if (!record) throw new Error("no record");
    if (!record.rconPort) throw new Error("no rconPort");
    console.log(`        game ${record.port}, rcon ${record.rconPort}`);
  });

  await step("start it", async () => {
    const r = await post(`/api/servers/${SERVER}/start`);
    if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
  });

  await step("metrics report players and tps once booted", async () => {
    const deadline = Date.now() + 300_000;
    let last = "";
    while (Date.now() < deadline) {
      const metrics = await poller.collect(SERVER).catch(() => null);
      last = JSON.stringify(metrics);
      // A booted Paper server reports max>0 and a TPS array.
      if (metrics && metrics.max > 0 && metrics.tps.length > 0) {
        console.log(`        metrics: ${last}`);
        return;
      }
      await new Promise((r) => setTimeout(r, 5000));
    }
    throw new Error(`never reported; last ${last}`);
  });

  await step("cleanup", async () => {
    await docker.remove(SERVER);
    await store.remove(SERVER);
  });

  poller.stop();
  agent.stop();
  await app.close();
  await rmDir(stateDir, { recursive: true, force: true });

  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
