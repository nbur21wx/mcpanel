import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Logger } from "./log.js";

/**
 * Stable agent identity.
 *
 * The panel addresses servers through the agent that owns them, so the id must
 * survive agent restarts. It is persisted next to the agent's store rather than
 * regenerated per connection; an explicit `MCPANEL_AGENT_ID` wins.
 */
export async function resolveAgentId(options: {
  configured?: string;
  file: string;
  log: Logger;
}): Promise<string> {
  if (options.configured) return options.configured;

  try {
    const existing = (await readFile(options.file, "utf8")).trim();
    if (/^[a-z0-9][a-z0-9-]{2,40}$/.test(existing)) return existing;
  } catch {
    // No file yet; fall through and create one.
  }

  const id = `agent-${randomBytes(6).toString("hex")}`;
  await mkdir(dirname(options.file), { recursive: true });
  await writeFile(options.file, id, "utf8");
  options.log.info({ agentId: id, file: options.file }, "generated agent id");
  return id;
}
