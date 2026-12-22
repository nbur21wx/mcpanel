import Dockerode from "dockerode";
import { loadConfig } from "./config.js";
import { DockerManager } from "./docker.js";
import { createLogger } from "./log.js";
import { rconCommand } from "./rcon.js";

/**
 * Live RCON test against a real Minecraft server booted in Docker.
 * Takes several minutes for a first boot (world generation).
 */
const SERVER = "rpclive";
const GAME_PORT = 25581;
const RCON_PORT = 25582;

async function main(): Promise<void> {
  const config = loadConfig({
    ...process.env,
    PANEL_URL: "http://x",
    TOKEN: "0123456789abcdef0",
  });
  const log = createLogger({ ...config, logLevel: "warn" });
  const docker = new DockerManager(config, log);
  const raw = new Dockerode({ socketPath: config.dockerSocket });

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

  console.log("live rcon test (boots a real server, several minutes)");

  await step("cleanup leftovers", async () => {
    await docker.remove(SERVER).catch(() => undefined);
  });

  await step("create paper server with rcon enabled", async () => {
    await raw.createContainer({
      name: `${config.containerPrefix}${SERVER}`,
      Image: "itzg/minecraft-server:java21",
      Env: [
        "EULA=TRUE",
        "TYPE=PAPER",
        "VERSION=1.21.4",
        "MEMORY=1024M",
        "ENABLE_RCON=true",
        "RCON_PASSWORD=agent-live-test-password",
      ],
      Labels: { "mcpanel.server": SERVER, "mcpanel.managed": "true" },
      ExposedPorts: { "25565/tcp": {}, "25575/tcp": {} },
      HostConfig: {
        PortBindings: {
          "25565/tcp": [{ HostPort: String(GAME_PORT) }],
          "25575/tcp": [{ HostPort: String(RCON_PORT) }],
        },
        Memory: 1536 * 1024 * 1024,
      },
    });
  });

  await step("start it", async () => {
    await docker.start(SERVER);
  });

  await step("wait for rcon to answer (up to 5 min)", async () => {
    const deadline = Date.now() + 300_000;
    let lastErr = "";
    while (Date.now() < deadline) {
      try {
        const reply = await rconCommand(
          { host: "127.0.0.1", port: RCON_PORT, password: "agent-live-test-password", timeoutMs: 3000 },
          "list",
        );
        if (/There are/.test(reply)) {
          console.log(`        rcon replied: ${reply.trim()}`);
          return;
        }
        lastErr = reply;
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
      await new Promise((r) => setTimeout(r, 5000));
    }
    throw new Error(`rcon never answered; last: ${lastErr}`);
  });

  await step("list reports zero players", async () => {
    const reply = await rconCommand(
      { host: "127.0.0.1", port: RCON_PORT, password: "agent-live-test-password", timeoutMs: 5000 },
      "list",
    );
    if (!/There are 0 of a max of/.test(reply)) throw new Error(`unexpected: ${reply.trim()}`);
  });

  await step("tps command answers as Paper", async () => {
    const reply = await rconCommand(
      { host: "127.0.0.1", port: RCON_PORT, password: "agent-live-test-password", timeoutMs: 5000 },
      "tps",
    );
    if (!/TPS from last/.test(reply)) throw new Error(`unexpected: ${reply.trim()}`);
    console.log(`        ${reply.trim()}`);
  });

  await step("wrong password is rejected", async () => {
    let threw = false;
    try {
      await rconCommand(
        { host: "127.0.0.1", port: RCON_PORT, password: "wrong-password", timeoutMs: 3000 },
        "list",
      );
    } catch {
      threw = true;
    }
    if (!threw) throw new Error("bad password was accepted");
  });

  await step("cleanup", async () => {
    await docker.remove(SERVER);
  });

  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
