import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Dockerode from "dockerode";
import { BackupManager } from "../../agent/src/backups.js";
import { FileStore } from "../../agent/src/files.js";
import { Store } from "../../agent/src/store.js";
import { loadConfig as loadAgentConfig } from "../../agent/src/config.js";
import { DockerManager } from "../../agent/src/docker.js";
import { createLogger } from "../../agent/src/log.js";
import { Scheduler } from "../../agent/src/scheduler.js";
import { makeSchedule } from "../../agent/src/schedules.js";

/**
 * Live check with a real container: a scheduled restart actually restarts it,
 * and the container's start time changes.
 */
const SERVER = "schedlive";

async function main() {
  const root = await mkdtemp(join(tmpdir(), "mcpanel-schedlive-"));
  const dataRoot = join(root, "data");
  const stateDir = join(root, "state");

  const config = loadAgentConfig({
    ...process.env,
    PANEL_URL: "http://127.0.0.1:1",
    TOKEN: "schedlive-token-abc123456789",
    DATA_ROOT: dataRoot,
    STATE_DIR: stateDir,
    LOG_LEVEL: "error",
  } as NodeJS.ProcessEnv);

  const logger = createLogger(config);
  const docker = new DockerManager(config, logger);
  const raw = new Dockerode({ socketPath: config.dockerSocket });
  const store = new Store(join(stateDir, "mcpanel.json"), logger);
  await store.load();

  let failures = 0;
  const step = async (label: string, fn: () => Promise<void>) => {
    try { await fn(); console.log(`  ok    ${label}`); }
    catch (err) {
      failures++;
      console.log(`  FAIL  ${label}: ${err instanceof Error ? err.message : err}`);
    }
  };

  console.log("scheduler live test (real container)");

  await step("create and start a real container", async () => {
    await docker.remove(SERVER).catch(() => undefined);
    await raw.createContainer({
      name: `${config.containerPrefix}${SERVER}`,
      Image: "alpine:3.20",
      Cmd: ["sleep", "300"],
      Labels: { "mcpanel.server": SERVER, "mcpanel.managed": "true" },
    });
    await docker.start(SERVER);
    const status = await docker.status(SERVER);
    if (status.state !== "running") throw new Error(status.state);
  });

  await step("a due restart schedule restarts the container", async () => {
    const before = await docker.status(SERVER);
    if (!before.startedAt) throw new Error("no start time");

    const now = Date.now();
    const schedule = makeSchedule(
      { serverId: SERVER, action: "restart", everyMinutes: 30 },
      now - 31 * 60_000,
    );
    await store.putSchedule(schedule);

    const scheduler = new Scheduler(
      store, docker,
      new BackupManager(join(stateDir, "backups"), dataRoot, logger),
      { send: () => {} } as never, logger, 60_000,
    );

    // StartedAt has one-second resolution, so wait for it to move.
    const fired = await scheduler.tick(now);
    if (!fired.includes(schedule.id)) throw new Error("did not fire");

    let after = await docker.status(SERVER);
    const deadline = Date.now() + 15_000;
    while (after.startedAt === before.startedAt && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 500));
      after = await docker.status(SERVER);
    }
    scheduler.stop();

    if (after.startedAt === before.startedAt) {
      throw new Error(`startedAt unchanged: ${before.startedAt}`);
    }
    if (after.state !== "running") throw new Error(`state ${after.state}`);
    console.log(`        restarted; state=${after.state}`);
  });

  await step("cleanup", async () => {
    await docker.remove(SERVER);
    await rm(root, { recursive: true, force: true });
  });

  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
