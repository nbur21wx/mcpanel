import { mkdtemp, rm as rmDir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BackupManager } from "../../agent/src/backups.js";
import { FileStore } from "../../agent/src/files.js";
import { Store } from "../../agent/src/store.js";
import { loadConfig as loadAgentConfig } from "../../agent/src/config.js";
import { DockerManager } from "../../agent/src/docker.js";
import { MetricsPoller } from "../../agent/src/metrics.js";
import { rconCommand } from "../../agent/src/rcon.js";
import { createLogger } from "../../agent/src/log.js";
import { testConfig as loadPanelConfig, login, TEST_AGENT_TOKEN } from "./test-config.js";
import { buildServer } from "./server.js";

/**
 * Boots a real server and proves the generated RCON password authenticates
 * while a wrong one is rejected. Slow on first run (image pull + world gen).
 */
const PORT = 18104;
const SERVER = "rconlivepw";

async function main() {
  const stateDir = await mkdtemp(join(tmpdir(), "mcpanel-rconlive-"));

  const panelConfig = await loadPanelConfig({ PORT: String(PORT) });
  const app = await buildServer(panelConfig);
  await app.listen({ host: "127.0.0.1", port: PORT });

  const agentConfig = loadAgentConfig({
    ...process.env,
    PANEL_URL: `http://127.0.0.1:${PORT}`,
    TOKEN: TEST_AGENT_TOKEN,
    LOG_LEVEL: "error",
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
  await new Promise((r) => setTimeout(r, 500));

  let failures = 0;
  const step = async (label: string, fn: () => Promise<void>) => {
    try { await fn(); console.log(`  ok    ${label}`); }
    catch (err) {
      failures++;
      console.log(`  FAIL  ${label}: ${err instanceof Error ? err.message : err}`);
    }
  };

  const cookie = await login(`http://127.0.0.1:${PORT}`);
  const poller = new MetricsPoller(docker, panel, logger, store);

  console.log("live per-server RCON password test (boots a real server)");
  await docker.remove(SERVER).catch(() => undefined);

  await step("create and start a PAPER server", async () => {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/servers`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        id: SERVER, type: "PAPER", version: "1.21.4",
        memoryMb: 1536, cpus: 2, port: 25592,
      }),
    });
    if (res.status !== 201) throw new Error(`${res.status}`);

    const start = await fetch(`http://127.0.0.1:${PORT}/api/servers/${SERVER}/start`, {
      method: "POST", headers: { cookie },
    });
    if (start.status !== 200) throw new Error(`start ${start.status}`);
  });

  await step("generated password authenticates against the live server", async () => {
    const record = store.get(SERVER);
    if (!record?.rconPassword) throw new Error("no password recorded");
    if (record.rconPassword === "mcpanel") throw new Error("still the shared default");

    const deadline = Date.now() + 300_000;
    let last = "";
    while (Date.now() < deadline) {
      try {
        const reply = await rconCommand(
          { host: "127.0.0.1", port: record.rconPort, password: record.rconPassword, timeoutMs: 3000 },
          "list",
        );
        if (/There are/.test(reply)) {
          console.log(`        authed with generated password; reply: ${reply.trim()}`);
          return;
        }
        last = reply;
      } catch (err) {
        last = err instanceof Error ? err.message : String(err);
      }
      await new Promise((r) => setTimeout(r, 5000));
    }
    throw new Error(`never authed; last: ${last}`);
  });

  await step("the old shared default password is rejected", async () => {
    const record = store.get(SERVER);
    if (!record) throw new Error("no record");
    const probe = await rconCommand(
      { host: "127.0.0.1", port: record.rconPort, password: "mcpanel", timeoutMs: 3000 },
      "list",
    ).then((r) => `accepted: ${r.trim()}`).catch(() => "refused");
    if (probe !== "refused") throw new Error(`default password ${probe}`);
  });

  await step("metrics authenticate with the stored password", async () => {
    const deadline = Date.now() + 60_000;
    let last = "";
    while (Date.now() < deadline) {
      const metrics = await poller.collect(SERVER).catch(() => null);
      last = JSON.stringify(metrics);
      if (metrics && metrics.max > 0) {
        console.log(`        metrics: ${last}`);
        return;
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
    throw new Error(`metrics never reported; last ${last}`);
  });

  await step("cleanup", async () => {
    await docker.remove(SERVER);
  });

  poller.stop();
  agent.stop();
  await app.close();
  await rmDir(stateDir, { recursive: true, force: true });

  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
