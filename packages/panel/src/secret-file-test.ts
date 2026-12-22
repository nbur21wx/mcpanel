import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { BackupManager } from "../../agent/src/backups.js";
import { createLogger } from "../../agent/src/log.js";
import { Store } from "../../agent/src/store.js";
import { UserStore } from "./users.js";

const run = promisify(execFile);

/** Secrets must be 0600 and must never appear inside a backup archive. */
async function main() {
  const root = await mkdtemp(join(tmpdir(), "mcpanel-secrets-"));
  const stateDir = join(root, "state");
  const dataRoot = join(root, "data");
  const backupsRoot = join(root, "backups");
  await mkdir(stateDir, { recursive: true });
  await mkdir(join(dataRoot, "srv1"), { recursive: true });

  const log = createLogger({
    panelUrl: "http://x", token: "0123456789abcdef0", dockerSocket: "",
    containerPrefix: "mc-", dataRoot, network: "x", logLevel: "error",
  });

  let failures = 0;
  const step = async (label: string, fn: () => Promise<void>) => {
    try { await fn(); console.log(`  ok    ${label}`); }
    catch (err) {
      failures++;
      console.log(`  FAIL  ${label}: ${err instanceof Error ? err.message : err}`);
    }
  };

  const modeOf = async (path: string) =>
    (await stat(path)).mode & 0o777;

  console.log("secret file permissions test");

  const agentStore = join(stateDir, "mcpanel.json");
  const userStore = join(stateDir, "users.json");
  const RCON_PASSWORD = "rcon-secret-do-not-leak";
  const USER_PASSWORD = "user-password-do-not-leak";

  await step("agent store is created 0600", async () => {
    const store = new Store(agentStore, log);
    await store.load();
    await store.put({
      id: "srv1", type: "PAPER", version: "1.21.4",
      memoryMb: 1024, cpus: 1, port: 25565, rconPort: 30001,
      rconPassword: RCON_PASSWORD,
      createdAt: new Date().toISOString(),
    });
    const mode = await modeOf(agentStore);
    if (mode !== 0o600) throw new Error(`mode is ${mode.toString(8)}, want 600`);
  });

  await step("user store is created 0600", async () => {
    const users = new UserStore(userStore, log);
    await users.load();
    await users.create("admin", USER_PASSWORD);
    const mode = await modeOf(userStore);
    if (mode !== 0o600) throw new Error(`mode is ${mode.toString(8)}, want 600`);
  });

  await step("mode stays 0600 after a second write", async () => {
    const store = new Store(agentStore, log);
    await store.load();
    await store.put({
      id: "srv2", type: "PAPER", version: "1.21.4",
      memoryMb: 1024, cpus: 1, port: 25566, rconPort: 30002,
      rconPassword: RCON_PASSWORD,
      createdAt: new Date().toISOString(),
    });
    const mode = await modeOf(agentStore);
    if (mode !== 0o600) throw new Error(`mode is ${mode.toString(8)}, want 600`);
  });

  await step("a pre-existing 0644 store is tightened on load", async () => {
    const loose = join(stateDir, "loose.json");
    await writeFile(loose, JSON.stringify({ version: 1, servers: {} }), { mode: 0o644 });
    const before = await modeOf(loose);
    if (before !== 0o644) throw new Error(`fixture mode ${before.toString(8)}`);

    const store = new Store(loose, log);
    await store.load();
    const after = await modeOf(loose);
    if (after !== 0o600) throw new Error(`mode is ${after.toString(8)}, want 600`);
  });

  await step("no .tmp file is left behind", async () => {
    const entries = await readdir(stateDir);
    const leftovers = entries.filter((e) => e.endsWith(".tmp"));
    if (leftovers.length > 0) throw new Error(`leftover: ${leftovers.join(", ")}`);
  });

  // A store deliberately placed inside the data root: the exclude must win.
  await step("secrets excluded from an archive even inside the data root", async () => {
    await writeFile(join(dataRoot, "srv1", "level.dat"), "fake world");
    // Put copies where tar would normally pick them up.
    await writeFile(join(dataRoot, "srv1", "mcpanel.json"), "{\"rconPassword\":\"leak\"}");
    await writeFile(join(dataRoot, "srv1", "users.json"), "{\"passwordHash\":\"leak\"}");
    await mkdir(join(dataRoot, "srv1", "mcpanel-state"), { recursive: true });
    await writeFile(
      join(dataRoot, "srv1", "mcpanel-state", "mcpanel.json"),
      "{\"rconPassword\":\"leak\"}",
    );

    const backups = new BackupManager(backupsRoot, dataRoot, log);
    const info = await backups.create("srv1", false);

    const archive = join(backupsRoot, "srv1", `${info.id}.tar.gz`);
    const { stdout } = await run("tar", ["-tzf", archive]);
    const names = stdout.split("\n").filter((n) => n.length > 0);

    if (!names.some((n) => n.includes("level.dat"))) {
      throw new Error(`archive is missing level.dat: ${names.join(", ")}`);
    }
    for (const secret of ["mcpanel.json", "users.json"]) {
      const leaked = names.filter((n) => n.includes(secret));
      if (leaked.length > 0) throw new Error(`${secret} leaked: ${leaked.join(", ")}`);
    }
  });

  await step("archive contents contain no secret material", async () => {
    const backups = new BackupManager(backupsRoot, dataRoot, log);
    const list = await backups.list("srv1");
    const archive = join(backupsRoot, "srv1", `${list[0]!.id}.tar.gz`);
    const { stdout: listing } = await run("tar", ["-tzf", archive]);

    // Extract to a temp dir and grep every file for the secrets.
    const extractTo = join(root, "extracted");
    await mkdir(extractTo, { recursive: true });
    await run("tar", ["-xzf", archive, "-C", extractTo]);

    const { stdout: found } = await run("sh", [
      "-c",
      `grep -rl -e ${JSON.stringify(RCON_PASSWORD)} -e ${JSON.stringify(USER_PASSWORD)} -e "argon2id" ${JSON.stringify(extractTo)} || true`,
    ]);
    if (found.trim().length > 0) {
      throw new Error(`secret found in ${found.trim()}`);
    }
    void listing;
  });

  await rm(root, { recursive: true, force: true });
  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
