import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "./log.js";
import { Store, type ServerRecord } from "./store.js";

async function main() {
  const dir = await mkdtemp(join(tmpdir(), "mcpanel-store-"));
  const path = join(dir, "mcpanel.json");
  const log = createLogger({
    panelUrl: "http://x", token: "0123456789abcdef0", dockerSocket: "",
    containerPrefix: "mc-", dataRoot: dir, network: "x", logLevel: "error",
  });

  let failures = 0;
  const step = async (label: string, fn: () => Promise<void>) => {
    try { await fn(); console.log(`  ok    ${label}`); }
    catch (err) {
      failures++;
      console.log(`  FAIL  ${label}: ${err instanceof Error ? err.message : err}`);
    }
  };

  console.log("store persistence test");

  const record: ServerRecord = {
    id: "survival", type: "PAPER", version: "1.21.4",
    memoryMb: 2048, cpus: 2, port: 25565, rconPort: 30001,
    rconPassword: "store-test-rcon-password",
    createdAt: new Date().toISOString(),
  };

  await step("saves a record", async () => {
    const store = new Store(path, log);
    await store.load();
    await store.put(record);
    if (store.get("survival")?.port !== 25565) throw new Error("not readable in memory");
  });

  await step("survives a fresh instance", async () => {
    const reopened = new Store(path, log);
    await reopened.load();
    const got = reopened.get("survival");
    if (!got) throw new Error("record vanished");
    if (got.memoryMb !== 2048) throw new Error(`memory ${got.memoryMb}`);
    if (got.type !== "PAPER") throw new Error(`type ${got.type}`);
  });

  await step("writes atomically (no .tmp left)", async () => {
    const raw = await readFile(path, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed.version !== 1) throw new Error("bad version");
    const leftover = await readFile(`${path}.tmp`, "utf8").catch(() => null);
    if (leftover !== null) throw new Error(".tmp file left behind");
  });

  await step("removes a record durably", async () => {
    const store = new Store(path, log);
    await store.load();
    await store.remove("survival");
    const reopened = new Store(path, log);
    await reopened.load();
    if (reopened.get("survival")) throw new Error("record still present");
    if (reopened.list().length !== 0) throw new Error("list not empty");
  });

  await step("loads an empty store on first run", async () => {
    const fresh = new Store(join(dir, "absent.json"), log);
    await fresh.load();
    if (fresh.list().length !== 0) throw new Error("expected empty");
  });

  await step("recovers from a corrupt file", async () => {
    const corrupt = join(dir, "corrupt.json");
    const { writeFile } = await import("node:fs/promises");
    await writeFile(corrupt, "{not json", "utf8");
    const broken = new Store(corrupt, log);
    await broken.load();
    if (broken.list().length !== 0) throw new Error("expected empty after corruption");
    await broken.put(record);
    const reopened = new Store(corrupt, log);
    await reopened.load();
    if (!reopened.get("survival")) throw new Error("could not write after recovery");
  });

  await rm(dir, { recursive: true, force: true });
  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
