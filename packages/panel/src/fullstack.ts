/**
 * Full-stack proof: real panel + real agent + real container, browser socket
 * receiving live console output. Run with docker group access:
 *   newgrp docker -c "npx tsx src/fullstack.ts"
 */
import Dockerode from "dockerode";
import { mkdtemp, rm as rmDir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig as loadAgentConfig } from "../../agent/src/config.js";
import { DockerManager } from "../../agent/src/docker.js";
import { createLogger } from "../../agent/src/log.js";
import { testConfig as loadPanelConfig, login, TEST_AGENT_TOKEN } from "./test-config.js";
import { buildServer } from "./server.js";

const PORT = 18091;

async function main(): Promise<void> {
  const panelConfig = await loadPanelConfig();
  const app = await buildServer(panelConfig);
  await app.listen({ host: "127.0.0.1", port: PORT });
  const cookie = await login(`http://127.0.0.1:${PORT}`);

  const agentConfig = loadAgentConfig({
    ...process.env,
    PANEL_URL: `http://127.0.0.1:${PORT}`,
    TOKEN: TEST_AGENT_TOKEN,
    LOG_LEVEL: "warn",
  } as NodeJS.ProcessEnv);

  const stateDir = await mkdtemp(join(tmpdir(), "mcpanel-test-"));

  const raw = new Dockerode({ socketPath: agentConfig.dockerSocket });
  const docker = new DockerManager(agentConfig, createLogger(agentConfig));
  const id = "fullstack";

  // Create the container BEFORE the agent starts, so it shows up in listManaged.
  await docker.remove(id).catch(() => undefined);
  await raw.createContainer({
    name: `${agentConfig.containerPrefix}${id}`,
    Image: "alpine:3.20",
    Cmd: ["sh"],
    OpenStdin: true,
    StdinOnce: false,
    Tty: true,
    Labels: { "mcpanel.server": id, "mcpanel.managed": "true" },
  });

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

  console.log("full-stack test (panel + agent + docker)");

  await step("agent registers its server with panel", async () => {
    const registered = await waitFor(async () => {
      const res = await fetch(`http://127.0.0.1:${PORT}/healthz`);
      const body = (await res.json()) as { servers: string[] };
      return body.servers.includes(id);
    }, 8000);
    if (!registered) throw new Error("server never appeared in panel healthz");
  });

  await step("start server produces a running status for browser", async () => {
    const browser = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie } } as never);
    await open(browser);
    const msgs: Array<{ type: string; server?: string; state?: string }> = [];
    browser.onmessage = (e) => msgs.push(JSON.parse(String(e.data)) as { type: string });

    await docker.start(id);
    const sawRunning = await waitFor(
      // This server's status only: the host may have others already running.
      async () => msgs.some((m) => m.type === "status" && m.server === id && m.state === "running"),
      10000,
    );
    browser.close();
    if (!sawRunning) throw new Error(`no running status; saw ${JSON.stringify(msgs)}`);
  });

  await step("browser command reaches container stdout", async () => {
    const browser = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie } } as never);
    await open(browser);
    const msgs: Array<{ type: string; lines?: string[] }> = [];
    browser.onmessage = (e) => msgs.push(JSON.parse(String(e.data)) as { type: string });

    await sleep(500);
    browser.send(JSON.stringify({ type: "command", server: id, command: "echo FULLSTACK_MARKER" }));

    const found = await waitFor(async () =>
      msgs.some(
        (m) => m.type === "console" && m.lines?.some((l) => l.includes("FULLSTACK_MARKER")),
      ),
      10000,
    );
    browser.close();
    if (!found) {
      throw new Error(`marker missing; saw ${JSON.stringify(msgs).slice(0, 400)}`);
    }
  });

  await docker.remove(id).catch(() => undefined);
  agent.stop();
  await app.close();

  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

async function open(socket: WebSocket): Promise<void> {
  if (socket.readyState === 1) return;
  await new Promise<void>((resolve) => socket.addEventListener("open", () => resolve()));
}

async function waitFor(
  pred: () => boolean | Promise<boolean>,
  timeoutMs = 3000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await pred()) return true;
    await sleep(100);
  }
  return false;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

main();
