import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveAgentId } from "./agent-id.js";
import { loadConfig } from "./config.js";
import { createLogger } from "./log.js";

/** The agent id must survive restarts, or the panel loses ownership routing. */
async function main() {
  const dir = await mkdtemp(join(tmpdir(), "mcpanel-agentid-"));
  const file = join(dir, "agent-id");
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

  console.log("agent id test");

  let generated = "";

  await step("generates and persists an id on first run", async () => {
    generated = await resolveAgentId({ file, log });
    if (!/^agent-[a-f0-9]{12}$/.test(generated)) throw new Error(generated);
    const stored = (await readFile(file, "utf8")).trim();
    if (stored !== generated) throw new Error(`file has ${stored}`);
  });

  await step("reuses the same id on the next run", async () => {
    const again = await resolveAgentId({ file, log });
    if (again !== generated) throw new Error(`${again} != ${generated}`);
  });

  await step("two agents get different ids", async () => {
    const other = await resolveAgentId({ file: join(dir, "agent-id-2"), log });
    if (other === generated) throw new Error("ids collided");
  });

  await step("an explicit id wins over the file", async () => {
    const forced = await resolveAgentId({
      configured: "agent-explicit",
      file,
      log,
    });
    if (forced !== "agent-explicit") throw new Error(forced);
  });

  await step("a malformed id file is replaced", async () => {
    const bad = join(dir, "agent-id-bad");
    await writeFile(bad, "!!!not a valid id!!!", "utf8");
    const fresh = await resolveAgentId({ file: bad, log });
    if (!/^agent-[a-f0-9]{12}$/.test(fresh)) throw new Error(fresh);
    if ((await readFile(bad, "utf8")).trim() !== fresh) throw new Error("file not rewritten");
  });

  await step("an id file with surrounding whitespace is accepted", async () => {
    const padded = join(dir, "agent-id-padded");
    await writeFile(padded, "  agent-padded01  \n", "utf8");
    const id = await resolveAgentId({ file: padded, log });
    if (id !== "agent-padded01") throw new Error(id);
  });

  await step("config accepts an explicit agent id", async () => {
    const config = loadConfig({
      ...process.env,
      PANEL_URL: "http://x",
      TOKEN: "0123456789abcdef0",
      AGENT_ID: "agent-configured",
    } as NodeJS.ProcessEnv);
    if (config.agentId !== "agent-configured") throw new Error(String(config.agentId));
  });

  await step("config rejects an id with invalid characters", async () => {
    let threw = false;
    try {
      loadConfig({
        ...process.env,
        PANEL_URL: "http://x",
        TOKEN: "0123456789abcdef0",
        AGENT_ID: "Agent With Spaces!",
      } as NodeJS.ProcessEnv);
    } catch { threw = true; }
    if (!threw) throw new Error("invalid id was accepted");
  });

  await rm(dir, { recursive: true, force: true });
  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
