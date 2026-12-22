import Dockerode from "dockerode";
import { mkdtemp, rm as rmDir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig as loadAgentConfig } from "../../agent/src/config.js";
import { DockerManager } from "../../agent/src/docker.js";
import { createLogger } from "../../agent/src/log.js";
import { testConfig as loadPanelConfig, login, TEST_AGENT_TOKEN } from "./test-config.js";
import { buildServer } from "./server.js";

const PORT = 18093;
const TOKEN = TEST_AGENT_TOKEN;

async function main(): Promise<void> {
  const stateDir = await mkdtemp(join(tmpdir(), "mcpanel-create-"));
  const panelConfig = await loadPanelConfig();
  const app = await buildServer(panelConfig);
  await app.listen({ host: "127.0.0.1", port: PORT });

  const agentConfig = loadAgentConfig({
    ...process.env,
    PANEL_URL: `http://127.0.0.1:${PORT}`,
    TOKEN,
    LOG_LEVEL: "warn",
  } as NodeJS.ProcessEnv);
  const raw = new Dockerode({ socketPath: agentConfig.dockerSocket });
  const docker = new DockerManager(agentConfig, createLogger(agentConfig));

  const { Agent } = await import("../../agent/src/agent.js");
  const { PanelConnection } = await import("../../agent/src/panel.js");
  let agent: InstanceType<typeof Agent> | null = null;
  const panel = new PanelConnection(agentConfig, createLogger(agentConfig), {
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
  const files = new (await import("../../agent/src/files.js")).FileStore(agentConfig.dataRoot);
  const backups = new (await import("../../agent/src/backups.js")).BackupManager(
    join(stateDir, "backups"), agentConfig.dataRoot, createLogger(agentConfig),
  );
  const store = new (await import("../../agent/src/store.js")).Store(
    join(stateDir, "mcpanel.json"), createLogger(agentConfig),
  );
  await store.load();
  agent = new Agent(createLogger(agentConfig), docker, panel, files, backups, store, "agent-test");
  await agent.start();
  await new Promise((r) => setTimeout(r, 800));

  let failures = 0;
  const step = async (label: string, fn: () => Promise<void>) => {
    try {
      await fn();
      console.log(`  ok    ${label}`);
    } catch (err) {
      failures++;
      console.log(`  FAIL  ${label}: ${err instanceof Error ? err.message : err}`);
    }
  };
  const cookie = await login(`http://127.0.0.1:${PORT}`);
  const post = async (path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${PORT}${path}`, {
      method: "POST",
      headers: {
        cookie,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const id = "apicreate";

  console.log("server create API test");
  await docker.remove(id).catch(() => undefined);

  await step("rejects invalid id", async () => {
    const r = await post("/api/servers", {
      id: "../evil",
      type: "VANILLA",
      version: "1.21.4",
      memoryMb: 1024,
      cpus: 1,
      port: 25570,
    });
    if (r.status !== 400) throw new Error(`expected 400, got ${r.status}`);
  });

  await step("rejects bad memory", async () => {
    const r = await post("/api/servers", {
      id,
      type: "VANILLA",
      version: "1.21.4",
      memoryMb: 10,
      cpus: 1,
      port: 25570,
    });
    if (r.status !== 400) throw new Error(`expected 400, got ${r.status}`);
  });

  await step("creates a real container", async () => {
    const r = await post("/api/servers", {
      id,
      type: "VANILLA",
      version: "1.21.4",
      memoryMb: 1024,
      cpus: 1,
      port: 25570,
    });
    if (r.status !== 201) throw new Error(`expected 201, got ${r.status} ${JSON.stringify(r.body)}`);

    const info = await raw.getContainer(`${agentConfig.containerPrefix}${id}`).inspect();
    const env = info.Config.Env ?? [];
    if (!env.includes("TYPE=VANILLA")) throw new Error(`env missing TYPE: ${env.join(",")}`);
    if (!env.includes("VERSION=1.21.4")) throw new Error("env missing VERSION");
    if (!env.includes("EULA=TRUE")) throw new Error("env missing EULA");
    // The 1024 MB heap plus the 1024 MB minimum headroom.
    if (info.HostConfig.Memory !== 2048 * 1024 * 1024) {
      throw new Error(`memory limit is ${info.HostConfig.Memory}`);
    }
  });

  await step("lists created server via healthz", async () => {
    const res = await fetch(`http://127.0.0.1:${PORT}/healthz`);
    const body = (await res.json()) as { servers: string[] };
    if (!body.servers.includes(id)) throw new Error(`not listed: ${JSON.stringify(body.servers)}`);
  });

  await step("rejects unknown action", async () => {
    const r = await post(`/api/servers/${id}/explode`);
    if (r.status !== 400) throw new Error(`expected 400, got ${r.status}`);
  });

  await step("deletes the container", async () => {
    const r = await post(`/api/servers/${id}/delete`);
    if (r.status !== 200) throw new Error(`expected 200, got ${r.status} ${JSON.stringify(r.body)}`);
    const gone = await raw
      .getContainer(`${agentConfig.containerPrefix}${id}`)
      .inspect()
      .then(() => false)
      .catch(() => true);
    if (!gone) throw new Error("container still exists");
  });

  await docker.remove(id).catch(() => undefined);
  agent.stop();
  await app.close();
  await rmDir(stateDir, { recursive: true, force: true });

  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
