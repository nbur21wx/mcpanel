import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BackupManager } from "../../agent/src/backups.js";
import type { DockerManager } from "../../agent/src/docker.js";
import { createLogger } from "../../agent/src/log.js";
import { PanelConnection } from "../../agent/src/panel.js";
import { Scheduler } from "../../agent/src/scheduler.js";
import { makeSchedule } from "../../agent/src/schedules.js";
import { Store } from "../../agent/src/store.js";

/**
 * Drives the scheduler's tick directly (no waiting): a due task must fire once,
 * advance itself, and not fire again on the next tick.
 */
async function main() {
  const root = await mkdtemp(join(tmpdir(), "mcpanel-sched-"));
  const dataRoot = join(root, "data");
  const backupsRoot = join(root, "backups");
  const stateDir = join(root, "state");

  const log = createLogger({
    panelUrl: "http://x", token: "0123456789abcdef0", dockerSocket: "/nonexistent",
    containerPrefix: "mc-", dataRoot, network: "x", logLevel: "error",
  });

  const store = new Store(join(stateDir, "mcpanel.json"), log);
  await store.load();
  let failures = 0;
  const step = async (label: string, fn: () => Promise<void>) => {
    try { await fn(); console.log(`  ok    ${label}`); }
    catch (err) {
      failures++;
      console.log(`  FAIL  ${label}: ${err instanceof Error ? err.message : err}`);
    }
  };

  console.log("scheduler test");

  const sent: unknown[] = [];
  const panel = { send: (m: unknown) => { sent.push(m); } } as unknown as PanelConnection;
  const backups = new BackupManager(backupsRoot, dataRoot, log);

  // A stub docker whose server is "running", so restart is exercised.
  let restarts = 0;
  const fakeDocker = {
    status: async () => ({ state: "running", startedAt: null, exitCode: 0 }),
    restart: async () => { restarts++; },
  } as unknown as DockerManager;

  const scheduler = new Scheduler(store, fakeDocker, backups, panel, log, 60_000);

  await step("a due backup fires once and produces an archive", async () => {
    const SERVER = "schedbak";
    const dir = join(dataRoot, SERVER);
    const { mkdir } = await import("node:fs/promises");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "level.dat"), "world");

    const now = Date.now();
    // Due 1 minute ago.
    const schedule = makeSchedule(
      { serverId: SERVER, action: "backup", everyMinutes: 60 },
      now - 61 * 60_000,
    );
    await store.putSchedule(schedule);

    const fired = await scheduler.tick(now);
    if (fired.length !== 1) throw new Error(`fired ${fired.length}`);

    const archives = (await readdir(join(backupsRoot, SERVER))).filter((f) =>
      f.endsWith(".tar.gz"),
    );
    if (archives.length !== 1) throw new Error(`archives: ${archives.join(", ")}`);

    // The schedule must have advanced, not stayed due.
    const after = store.getSchedule(schedule.id);
    if (!after) throw new Error("schedule vanished");
    if (after.nextRun <= now) throw new Error("did not advance");
    if (after.lastRun !== now) throw new Error(`lastRun ${after.lastRun}`);
  });

  await step("the same schedule does not fire again on the next tick", async () => {
    const fired = await scheduler.tick(Date.now() + 1000);
    if (fired.length !== 0) throw new Error(`fired ${fired.length} again`);
  });

  await step("a scheduled restart calls restart", async () => {
    const SERVER = "schedrstr";
    const now = Date.now();
    const schedule = makeSchedule(
      { serverId: SERVER, action: "restart", everyMinutes: 30 },
      now - 31 * 60_000,
    );
    await store.putSchedule(schedule);

    const before = restarts;
    await scheduler.tick(now);
    if (restarts !== before + 1) throw new Error(`restarts went ${before} -> ${restarts}`);
  });

  await step("restart is skipped for a stopped server", async () => {
    const stoppedDocker = {
      status: async () => ({ state: "stopped", startedAt: null, exitCode: 0 }),
      restart: async () => { restarts++; },
    } as unknown as DockerManager;
    const s2 = new Scheduler(store, stoppedDocker, backups, panel, log, 60_000);

    const SERVER = "schedstopped";
    const now = Date.now();
    await store.putSchedule(
      makeSchedule({ serverId: SERVER, action: "restart", everyMinutes: 30 }, now - 31 * 60_000),
    );
    const before = restarts;
    await s2.tick(now);
    if (restarts !== before) throw new Error("restarted a stopped server");
  });

  await step("a failing task still advances so it cannot spin", async () => {
    const SERVER = "schedfail";
    const now = Date.now();
    const schedule = makeSchedule(
      { serverId: SERVER, action: "backup", everyMinutes: 60 },
      now - 61 * 60_000,
    );
    await store.putSchedule(schedule);

    // Point the backup source at a path that does not exist.
    const brokenBackups = new BackupManager(
      backupsRoot, join(root, "missing-root"), log,
    );
    const broken = new Scheduler(store, fakeDocker, brokenBackups, panel, log, 60_000);
    const fired = await broken.tick(now);
    if (!fired.includes(schedule.id)) throw new Error("not attempted");

    const after = store.getSchedule(schedule.id);
    if (!after || after.nextRun <= now) throw new Error("did not advance after failure");
  });

  await step("a disabled schedule never fires", async () => {
    const SERVER = "schedoff";
    const now = Date.now();
    const schedule = makeSchedule(
      { serverId: SERVER, action: "backup", everyMinutes: 60 },
      now - 61 * 60_000,
    );
    await store.putSchedule({ ...schedule, enabled: false });

    const fired = await scheduler.tick(now);
    if (fired.includes(schedule.id)) throw new Error("disabled schedule fired");
  });

  await step("deleting a server drops its schedules", async () => {
    const SERVER = "scheddel";
    const now = Date.now();
    await store.putSchedule(
      makeSchedule({ serverId: SERVER, action: "backup", everyMinutes: 60 }, now),
    );
    await store.removeSchedulesFor(SERVER);
    if (store.listSchedules(SERVER).length !== 0) throw new Error("schedules left behind");
  });

  await step("schedule events are reported to the panel", async () => {
    const events = sent.filter(
      (m) => typeof m === "object" && m !== null && (m as { type?: string }).type === "schedule",
    );
    if (events.length === 0) throw new Error("no schedule events sent");
  });

  scheduler.stop();
  await rm(root, { recursive: true, force: true });
  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
