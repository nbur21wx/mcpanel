import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig as loadAgentConfig } from "../../agent/src/config.js";
import { DockerManager } from "../../agent/src/docker.js";
import { FileStore } from "../../agent/src/files.js";
import { BackupManager } from "../../agent/src/backups.js";
import { createLogger } from "../../agent/src/log.js";
import { testConfig as loadPanelConfig, login, TEST_AGENT_TOKEN } from "./test-config.js";
import { buildServer } from "./server.js";

const PORT = 18094;
const TOKEN = TEST_AGENT_TOKEN;
const SERVER = "fileapi";

async function main(): Promise<void> {
  const dataRoot = await mkdtemp(join(tmpdir(), "mcpanel-data-"));
  const backupsRoot = await mkdtemp(join(tmpdir(), "mcpanel-bak-"));

  const panelConfig = await loadPanelConfig();
  const app = await buildServer(panelConfig);
  await app.listen({ host: "127.0.0.1", port: PORT });

  const agentConfig = loadAgentConfig({
    ...process.env, PANEL_URL: `http://127.0.0.1:${PORT}`, TOKEN, LOG_LEVEL: "warn",
  } as NodeJS.ProcessEnv);

  const { Agent } = await import("../../agent/src/agent.js");
  const { PanelConnection } = await import("../../agent/src/panel.js");
  const logger = createLogger(agentConfig);
  const store = new (await import("../../agent/src/store.js")).Store(
    `${dataRoot}/../mcpanel.json`, logger,
  );
  await store.load();
  let agent: InstanceType<typeof Agent> | null = null;
  const panel = new PanelConnection(agentConfig, logger, {
    onOpen: async () => { if (agent) await agent.sync(); },
    onCommand: async (msg) => { if (agent) await agent.handleCommand(msg); },
    onRequest: async (msg) => { if (agent) await agent.handleRequest(msg); },
  });
  agent = new Agent(
    logger,
    new DockerManager(agentConfig, logger),
    panel,
    new FileStore(dataRoot),
    new BackupManager(backupsRoot, dataRoot, logger),
    store,
    "agent-test",
  );
  await agent.start();
  await new Promise((r) => setTimeout(r, 600));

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
      headers: {
        cookie,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };
  // Register the server with the panel the way a real agent does on connect.
  panel.send({ type: "hello", agentId: "agent-test", servers: [SERVER] });
  await new Promise((r) => setTimeout(r, 500));

  console.log("files + backups API test");

  await step("write a file via API", async () => {
    const r = await api("PUT", `/api/servers/${SERVER}/files`, {
      path: "server.properties", content: "motd=panel\n",
    });
    if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
  });

  await step("read it back", async () => {
    const r = await api("GET", `/api/servers/${SERVER}/files/read?path=server.properties`);
    if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
    if (r.body.content !== "motd=panel\n") throw new Error(`got ${JSON.stringify(r.body.content)}`);
  });

  await step("list shows the file", async () => {
    const r = await api("GET", `/api/servers/${SERVER}/files`);
    if (r.status !== 200) throw new Error(`${r.status}`);
    const names = (r.body as Array<{ name: string }>).map((f) => f.name);
    if (!names.includes("server.properties")) throw new Error(`got ${JSON.stringify(names)}`);
  });

  await step("traversal via API is rejected", async () => {
    const r = await api("GET", `/api/servers/${SERVER}/files/read?path=../../etc/passwd`);
    if (r.status === 200) throw new Error("traversal succeeded!");
  });

  await step("create a backup", async () => {
    const r = await api("POST", `/api/servers/${SERVER}/backups`);
    if (r.status !== 201) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
    if (!/^[0-9]{8}-[0-9]{6}-[a-z0-9]{4}$/.test(r.body.id)) throw new Error(`bad id ${r.body.id}`);
  });

  await step("list backups", async () => {
    const r = await api("GET", `/api/servers/${SERVER}/backups`);
    if (r.status !== 200) throw new Error(`${r.status}`);
    if (!Array.isArray(r.body) || r.body.length !== 1) throw new Error(JSON.stringify(r.body));
  });

  await step("restore the backup", async () => {
    const list = await api("GET", `/api/servers/${SERVER}/backups`);
    const id = list.body[0].id;
    await api("DELETE", `/api/servers/${SERVER}/files?path=server.properties`);
    const r = await api("POST", `/api/servers/${SERVER}/backups/${id}/restore`);
    if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
    const back = await api("GET", `/api/servers/${SERVER}/files/read?path=server.properties`);
    if (back.status !== 200) throw new Error("file did not come back");
  });

  await step("delete a backup", async () => {
    const list = await api("GET", `/api/servers/${SERVER}/backups`);
    const id = list.body[0].id;
    const r = await api("POST", `/api/servers/${SERVER}/backups/${id}/delete`);
    if (r.status !== 200) throw new Error(`${r.status}`);
    const after = await api("GET", `/api/servers/${SERVER}/backups`);
    if (after.body.length !== 0) throw new Error(`still ${after.body.length}`);
  });

  await step("bad backup id format rejected", async () => {
    const r = await api("POST", `/api/servers/${SERVER}/backups/not-a-date/restore`);
    if (r.status !== 400) throw new Error(`${r.status}`);
  });

  agent.stop();
  await app.close();
  await rm(dataRoot, { recursive: true, force: true });
  await rm(backupsRoot, { recursive: true, force: true });

  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
