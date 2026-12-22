import { mkdtemp, readdir, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BackupManager } from "../../agent/src/backups.js";
import { FileStore } from "../../agent/src/files.js";
import { Store } from "../../agent/src/store.js";
import { loadConfig as loadAgentConfig } from "../../agent/src/config.js";
import { DockerManager } from "../../agent/src/docker.js";
import { createLogger } from "../../agent/src/log.js";
import { buildServer } from "./server.js";
import { testConfig as loadPanelConfig, login, TEST_AGENT_TOKEN } from "./test-config.js";

/** Panel schedule routes: list, create, delete, and validation. */
const PORT = 18111;
const SERVER = "schedsrv";

async function main() {
  const stateDir = await mkdtemp(join(tmpdir(), "mcpanel-schedapi-"));
  const dataRoot = await mkdtemp(join(tmpdir(), "mcpanel-scheddata-"));

  const panelConfig = await loadPanelConfig({ PORT: String(PORT) });
  const app = await buildServer(panelConfig);
  await app.listen({ host: "127.0.0.1", port: PORT });

  const agentConfig = loadAgentConfig({
    ...process.env,
    PANEL_URL: `http://127.0.0.1:${PORT}`,
    TOKEN: TEST_AGENT_TOKEN,
    DATA_ROOT: dataRoot,
    LOG_LEVEL: "error",
  } as NodeJS.ProcessEnv);
  const logger = createLogger(agentConfig);
  const docker = new DockerManager(agentConfig, logger);
  const store = new Store(join(stateDir, "mcpanel.json"), logger);
  await store.load();

  const { Agent } = await import("../../agent/src/agent.js");
  const { PanelConnection } = await import("../../agent/src/panel.js");
  let agent: InstanceType<typeof Agent> | null = null;
  const panelConn = new PanelConnection(agentConfig, logger, {
    onOpen: async () => { if (agent) await agent.sync(); },
    onCommand: async (msg) => { if (agent) await agent.handleCommand(msg); },
    onRequest: async (msg) => { if (agent) await agent.handleRequest(msg); },
  });
  agent = new Agent(
    logger, docker, panelConn,
    new FileStore(dataRoot),
    new BackupManager(join(stateDir, "backups"), dataRoot, logger),
    store,
    "agent-test",
  );
  await agent.start();
  await new Promise((r) => setTimeout(r, 500));

  await panelConn.send({
    type: "hello",
    agentId: "agent-test",
    servers: [SERVER],
    records: [{
      id: SERVER, type: "PAPER", version: "1.21.4", memoryMb: 1024, cpus: 1,
      port: 25568, rconPort: 30013, rconPassword: "q".repeat(32),
      createdAt: new Date().toISOString(),
    }],
  });
  await new Promise((r) => setTimeout(r, 400));
  await mkdir(join(dataRoot, SERVER), { recursive: true });
  await writeFile(join(dataRoot, SERVER, "level.dat"), "world");

  let failures = 0;
  const step = async (label: string, fn: () => Promise<void>) => {
    try { await fn(); console.log(`  ok    ${label}`); }
    catch (err) {
      failures++;
      console.log(`  FAIL  ${label}: ${err instanceof Error ? err.message : err}`);
    }
  };

  const cookie = await login(`http://127.0.0.1:${PORT}`);
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${PORT}${path}`, {
      method,
      headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };

  console.log("schedule API test");

  await step("list starts empty", async () => {
    const r = await api("GET", `/api/servers/${SERVER}/schedules`);
    if (r.status !== 200) throw new Error(`${r.status}`);
    if (!Array.isArray(r.body) || r.body.length !== 0) throw new Error(JSON.stringify(r.body));
  });

  await step("create a backup schedule", async () => {
    const r = await api("POST", `/api/servers/${SERVER}/schedules`, {
      task: "backup", everyMinutes: 60,
    });
    if (r.status !== 201) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
    if (r.body.task !== "backup") throw new Error(JSON.stringify(r.body));
    if (!r.body.nextRun) throw new Error("no nextRun");
  });

  await step("list shows it", async () => {
    const r = await api("GET", `/api/servers/${SERVER}/schedules`);
    if (r.body.length !== 1) throw new Error(`${r.body.length}`);
  });

  await step("rejects a too-short interval", async () => {
    const r = await api("POST", `/api/servers/${SERVER}/schedules`, {
      task: "backup", everyMinutes: 1,
    });
    if (r.status !== 400) throw new Error(`${r.status}`);
  });

  await step("rejects an unknown task", async () => {
    const r = await api("POST", `/api/servers/${SERVER}/schedules`, {
      task: "explode", everyMinutes: 60,
    });
    if (r.status !== 400) throw new Error(`${r.status}`);
  });

  await step("delete removes it", async () => {
    const list = await api("GET", `/api/servers/${SERVER}/schedules`);
    const id = list.body[0].id;
    const r = await api("DELETE", `/api/servers/${SERVER}/schedules/${id}`);
    if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
    const after = await api("GET", `/api/servers/${SERVER}/schedules`);
    if (after.body.length !== 0) throw new Error(`still ${after.body.length}`);
  });

  await step("deleting an unknown schedule is a 404", async () => {
    const r = await api(
      "DELETE",
      `/api/servers/${SERVER}/schedules/00000000-0000-0000-0000-000000000000`,
    );
    if (r.status !== 404) throw new Error(`${r.status}`);
  });

  await step("schedules require authentication", async () => {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/servers/${SERVER}/schedules`);
    if (res.status !== 401) throw new Error(`${res.status}`);
  });

  await step("a scheduled backup fires through the API-created schedule", async () => {
    const r = await api("POST", `/api/servers/${SERVER}/schedules`, {
      task: "backup", everyMinutes: 5,
    });
    const id = r.body.id;

    // Force it due, then tick via a Scheduler driven by the same store.
    const stored = store.getSchedule(id);
    if (!stored) throw new Error("missing from store");
    await store.putSchedule({ ...stored, nextRun: Date.now() - 1000 });

    const { Scheduler } = await import("../../agent/src/scheduler.js");
    const scheduler = new Scheduler(
      store, docker,
      new BackupManager(join(stateDir, "backups"), dataRoot, logger),
      panelConn, logger, 60_000,
    );
    const fired = await scheduler.tick(Date.now());
    if (!fired.includes(id)) throw new Error("did not fire");

    const archives = (await readdir(join(stateDir, "backups", SERVER))).filter((f) =>
      f.endsWith(".tar.gz"),
    );
    if (archives.length !== 1) throw new Error(`archives: ${archives.join(", ")}`);
    scheduler.stop();
  });

  agent.stop();
  await app.close();
  await rm(stateDir, { recursive: true, force: true });
  await rm(dataRoot, { recursive: true, force: true });
  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
