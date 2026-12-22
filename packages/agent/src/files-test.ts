import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BackupManager } from "./backups.js";
import { FileStore } from "./files.js";
import { createLogger } from "./log.js";
import type { Config } from "./config.js";

async function main(): Promise<void> {
  const root = join(tmpdir(), `mcpanel-files-${Date.now()}`);
  const backupsRoot = join(tmpdir(), `mcpanel-backups-${Date.now()}`);
  const store = new FileStore(root);
  const backups = new BackupManager(backupsRoot, root, createLogger({
    panelUrl: "http://x", token: "0123456789abcdef0", dockerSocket: "", containerPrefix: "mc-",
    dataRoot: root, network: "x", logLevel: "error",
  } as Config));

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
  const rejects = async (label: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch {
      console.log(`  ok    ${label}`);
      return;
    }
    failures++;
    console.log(`  FAIL  ${label}: was accepted`);
  };

  console.log("files + backups test");
  await mkdir(join(root, "srv1"), { recursive: true });

  await step("write and read a file", async () => {
    await store.write("srv1", "server.properties", "motd=hello\n");
    const text = await store.read("srv1", "server.properties");
    if (text !== "motd=hello\n") throw new Error(`got ${JSON.stringify(text)}`);
  });

  await step("write creates nested directories", async () => {
    await store.write("srv1", "config/deep/file.txt", "nested");
    const text = await store.read("srv1", "config/deep/file.txt");
    if (text !== "nested") throw new Error(`got ${text}`);
  });

  await step("list shows files and dirs", async () => {
    const entries = await store.list("srv1");
    const names = entries.map((e) => e.name);
    if (!names.includes("server.properties")) throw new Error(`missing file: ${names}`);
    if (!names.includes("config")) throw new Error(`missing dir: ${names}`);
    const config = entries.find((e) => e.name === "config");
    if (!config?.isDir) throw new Error("config not flagged as dir");
    const file = entries.find((e) => e.name === "server.properties");
    if (file?.isDir) throw new Error("file flagged as dir");
  });

  await rejects("rejects ../ traversal", () => store.read("srv1", "../../../etc/passwd"));
  await rejects("rejects absolute path", () => store.read("srv1", "/etc/passwd"));
  await rejects("rejects nested traversal", () =>
    store.write("srv1", "config/../../../../tmp/evil.txt", "x"),
  );
  await rejects("rejects bad server id", () => store.list("../etc"));
  await rejects("rejects null byte", () => store.read("srv1", "a\0b"));

  await step("remove deletes recursively", async () => {
    await store.remove("srv1", "config");
    const entries = await store.list("srv1");
    if (entries.some((e) => e.name === "config")) throw new Error("config still present");
  });

  await step("backup creates an archive", async () => {
    await writeFile(join(root, "srv1", "level.dat"), "fake world");
    const info = await backups.create("srv1", false);
    if (info.sizeBytes <= 0) throw new Error("empty archive");
    const list = await backups.list("srv1");
    if (!list.some((b) => b.id === info.id)) throw new Error("backup not listed");
  });

  await step("backup archive contains the files", async () => {
    const list = await backups.list("srv1");
    const archive = join(backupsRoot, "srv1", `${list[0]!.id}.tar.gz`);
    const { execSync } = await import("node:child_process");
    const contents = execSync(`tar -tzf ${archive}`, { encoding: "utf8" });
    if (!contents.includes("level.dat")) throw new Error(`archive lacks level.dat: ${contents}`);
    if (!contents.includes("server.properties")) throw new Error("archive lacks properties");
  });

  await step("restore brings back deleted data", async () => {
    const list = await backups.list("srv1");
    await rm(join(root, "srv1", "level.dat"));
    await backups.restore("srv1", list[0]!.id);
    const restored = await readFile(join(root, "srv1", "level.dat"), "utf8");
    if (restored !== "fake world") throw new Error(`got ${restored}`);
  });

  await step("prune keeps only the newest N", async () => {
    for (let i = 0; i < 3; i++) await backups.create("srv1", false);
    const before = (await backups.list("srv1")).length;
    const removed = await backups.prune("srv1", 2);
    const after = (await backups.list("srv1")).length;
    if (after !== 2) throw new Error(`before ${before}, after ${after}`);
    if (removed !== before - 2) throw new Error(`removed ${removed}`);
  });

  await rejects("restore of missing backup errors", () => backups.restore("srv1", "nope"));

  await rm(root, { recursive: true, force: true });
  await rm(backupsRoot, { recursive: true, force: true });

  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
