import { Agent } from "./agent.js";
import { loadConfig } from "./config.js";
import { DockerManager } from "./docker.js";
import { MetricsPoller } from "./metrics.js";
import { FileStore } from "./files.js";
import { BackupManager } from "./backups.js";
import { Store } from "./store.js";
import { Scheduler } from "./scheduler.js";
import { resolveAgentId } from "./agent-id.js";
import { join } from "node:path";
import { createLogger } from "./log.js";
import { PanelConnection } from "./panel.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const log = createLogger(config);

  const docker = new DockerManager(config, log);
  let agent: Agent | null = null;

  const panel = new PanelConnection(config, log, {
    onOpen: async () => {
      if (agent) await agent.sync();
    },
    onCommand: async (msg) => {
      if (agent) await agent.handleCommand(msg);
    },
    onRequest: async (msg) => {
      if (agent) await agent.handleRequest(msg);
    },
  });

  const stateDir = config.stateDir ?? join(config.dataRoot, "..", "mcpanel-state");
  const files = new FileStore(config.dataRoot);
  const store = new Store(join(stateDir, "mcpanel.json"), log);
  const backups = new BackupManager(join(stateDir, "backups"), config.dataRoot, log, (id) => {
    const record = store.get(id);
    return record ? { host: "127.0.0.1", port: record.rconPort, password: record.rconPassword } : null;
  });
  await store.load();
  const agentId = await resolveAgentId({
    configured: config.agentId,
    file: join(stateDir, "agent-id"),
    log,
  });
  agent = new Agent(log, docker, panel, files, backups, store, agentId);

  await docker.ensureNetwork();
  await agent.start();

  const metrics = new MetricsPoller(docker, panel, log, store);
  metrics.start();

  const scheduler = new Scheduler(store, docker, backups, panel, log);
  scheduler.start();

  log.info("agent started");

  const shutdown = (signal: string) => {
    log.info({ signal }, "shutting down");
    metrics.stop();
    scheduler.stop();
    agent?.stop();
    process.exit(0);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
