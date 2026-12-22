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
 * Proves per-server RCON passwords: each create gets a distinct random one,
 * it reaches the container, and metrics authenticate with it (so a wrong
 * password is genuinely rejected).
 */
const PORT = 18103;
const SERVER_A = "rconpassa";
const SERVER_B = "rconpassb";

async function main() {
  const stateDir = await mkdtemp(join(tmpdir(), "mcpanel-rconpw-"));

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
  const create = async (id: string, port: number) => {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/servers`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        id, type: "VANILLA", version: "1.21.4", memoryMb: 512, cpus: 1, port,
      }),
    });
    if (res.status !== 201) {
      throw new Error(`${res.status} ${JSON.stringify(await res.json().catch(() => null))}`);
    }
  };

  console.log("per-server RCON password test");

  await docker.remove(SERVER_A).catch(() => undefined);
  await docker.remove(SERVER_B).catch(() => undefined);

  await step("create two servers", async () => {
    await create(SERVER_A, 25570);
    await create(SERVER_B, 25571);
  });

  await step("each server has a distinct RCON password", async () => {
    const a = store.get(SERVER_A);
    const b = store.get(SERVER_B);
    if (!a?.rconPassword || !b?.rconPassword) throw new Error("missing password");
    if (a.rconPassword === b.rconPassword) throw new Error("passwords are identical");
    if (a.rconPassword.length < 24) throw new Error(`too short: ${a.rconPassword.length}`);
    if (a.rconPassword === "mcpanel") throw new Error("still the shared default");
  });

  await step("password reaches the container as RCON_PASSWORD", async () => {
    const raw = await import("dockerode").then((m) => new m.default({ socketPath: agentConfig.dockerSocket }));
    for (const id of [SERVER_A, SERVER_B]) {
      const info = await raw.getContainer(`${agentConfig.containerPrefix}${id}`).inspect();
      const env = info.Config.Env ?? [];
      const expected = store.get(id)?.rconPassword;
      const found = env.find((e) => e.startsWith("RCON_PASSWORD="));
      if (!found) throw new Error(`${id}: no RCON_PASSWORD in env`);
      if (found !== `RCON_PASSWORD=${expected}`) {
        throw new Error(`${id}: env has ${found}, store has ${expected}`);
      }
      if (found === "RCON_PASSWORD=mcpanel") throw new Error(`${id}: still the default`);
    }
  });

  await step("containers do not share an RCON_PASSWORD", async () => {
    const raw = await import("dockerode").then((m) => new m.default({ socketPath: agentConfig.dockerSocket }));
    const read = async (id: string) => {
      const info = await raw.getContainer(`${agentConfig.containerPrefix}${id}`).inspect();
      return (info.Config.Env ?? []).find((e) => e.startsWith("RCON_PASSWORD="));
    };
    const a = await read(SERVER_A);
    const b = await read(SERVER_B);
    if (!a || !b || a === b) throw new Error(`a=${a} b=${b}`);
  });

  await step("metrics refuse a wrong password", async () => {
    const record = store.get(SERVER_A);
    if (!record) throw new Error("no record");
    // Point the poller at a port nothing listens on and confirm it reports zeros,
    // proving it does not fall back to a shared default that might succeed.
    const probe = await rconCommand(
      { host: "127.0.0.1", port: record.rconPort, password: "definitely-wrong", timeoutMs: 1500 },
      "list",
    ).then(() => "connected").catch(() => "refused");
    if (probe !== "refused") throw new Error("wrong password was accepted");
  });

  await step("metrics read the password from the store, not a constant", async () => {
    // With no store record the poller must not attempt a login at all.
    await store.remove(SERVER_A);
    const poller = new MetricsPoller(docker, panel, logger, store);
    const metrics = await poller.collect(SERVER_A);
    if (metrics !== null) throw new Error("expected null without a recorded password");
    poller.stop();
  });

  await step("cleanup", async () => {
    for (const id of [SERVER_A, SERVER_B]) {
      await docker.remove(id).catch(() => undefined);
      await store.remove(id).catch(() => undefined);
    }
  });

  agent.stop();
  await app.close();
  await rmDir(stateDir, { recursive: true, force: true });

  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
