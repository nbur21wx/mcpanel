import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BackupManager } from "../../agent/src/backups.js";
import { FileStore } from "../../agent/src/files.js";
import { Store } from "../../agent/src/store.js";
import { loadConfig as loadAgentConfig } from "../../agent/src/config.js";
import { DockerManager } from "../../agent/src/docker.js";
import { createLogger } from "../../agent/src/log.js";
import { testConfig as loadPanelConfig, login, TEST_AGENT_TOKEN } from "./test-config.js";
import { buildServer } from "./server.js";

/**
 * Live check against the real Modrinth API: search, then install a real mod jar
 * and confirm it lands in mods/ with plausible content.
 */
const PORT = 18110;
const SERVER = "livemods";

async function main() {
  const stateDir = await mkdtemp(join(tmpdir(), "mcpanel-livemods-"));
  const dataRoot = await mkdtemp(join(tmpdir(), "mcpanel-livemodsdata-"));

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
      id: SERVER, type: "FABRIC", version: "1.21.4", memoryMb: 1024, cpus: 1,
      port: 25567, rconPort: 30012, rconPassword: "z".repeat(32),
      createdAt: new Date().toISOString(),
    }],
  });
  await new Promise((r) => setTimeout(r, 400));

  let failures = 0;
  const step = async (label: string, fn: () => Promise<void>) => {
    try { await fn(); console.log(`  ok    ${label}`); }
    catch (err) {
      failures++;
      console.log(`  FAIL  ${label}: ${err instanceof Error ? err.message : err}`);
    }
  };

  const cookie = await login(`http://127.0.0.1:${PORT}`);

  console.log("live mods test (real Modrinth API)");

  await step("search returns real fabric results", async () => {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/servers/${SERVER}/mods?q=sodium`, {
      headers: { cookie },
    });
    if (res.status !== 200) throw new Error(`${res.status} ${await res.text()}`);
    const body = (await res.json()) as { results: Array<{ title: string }>; installDir: string };
    if (body.results.length === 0) throw new Error("no results");
    if (body.installDir !== "mods") throw new Error(`installDir ${body.installDir}`);
    console.log(`        found: ${body.results.slice(0, 2).map((r) => r.title).join(", ")}`);
  });

  await step("install writes a real jar into mods/", async () => {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/servers/${SERVER}/mods`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ slug: "sodium" }),
    });
    const body = (await res.json().catch(() => null)) as { path?: string; error?: string } | null;
    if (res.status !== 201) throw new Error(`${res.status} ${body?.error ?? ""}`);
    if (!body?.path?.startsWith("mods/")) throw new Error(`unexpected path ${body?.path}`);

    const file = join(dataRoot, SERVER, body.path);
    const info = await stat(file);
    if (info.size < 10_000) throw new Error(`suspiciously small: ${info.size} bytes`);

    // A jar is a zip: check the magic bytes.
    const head = await readFile(file);
    if (head[0] !== 0x50 || head[1] !== 0x4b) throw new Error("not a zip/jar");

    console.log(`        installed ${body.path} (${info.size} bytes)`);
  });

  await step("cleanup", async () => {
    agent?.stop();
    await app.close();
    await rm(stateDir, { recursive: true, force: true });
    await rm(dataRoot, { recursive: true, force: true });
  });

  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
