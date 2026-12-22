/**
 * Runs several child processes with prefixed output and a single Ctrl-C.
 * Shared by `dev.mjs` and `start.mjs`.
 */
import { spawn } from "node:child_process";

const COLORS = {
  panel: "\x1b[36m",
  agent: "\x1b[35m",
  web: "\x1b[32m",
  build: "\x1b[33m",
};
const RESET = "\x1b[0m";
const DIM = "\x1b[90m";

/**
 * @param {Array<{
 *   name: string,
 *   args: string[],
 *   env: NodeJS.ProcessEnv,
 *   critical?: boolean,
 *   after?: () => Promise<unknown>,
 * }>} entries
 * @param {{cwd: string}} options
 */
export async function supervise(entries, { cwd }) {
  const children = [];
  let shuttingDown = false;

  const shutdown = (code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n${DIM}stopping…${RESET}`);
    for (const { child } of children) child.kill("SIGTERM");
    setTimeout(() => {
      for (const { child } of children) {
        if (child.exitCode === null) child.kill("SIGKILL");
      }
      process.exit(code);
    }, 3000).unref();
  };

  process.on("SIGINT", () => shutdown(0));
  process.on("SIGTERM", () => shutdown(0));

  for (const entry of entries) {
    // Optional gate: wait for something (e.g. the panel's port) before spawning.
    if (entry.after) await entry.after();

    const child = spawn("pnpm", entry.args, {
      cwd,
      env: entry.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push({ name: entry.name, child });

    const color = COLORS[entry.name] ?? "";
    const prefix = `${color}${entry.name.padEnd(5)}${RESET} ${DIM}│${RESET} `;

    const relay = (stream) => {
      let buffer = "";
      stream.on("data", (chunk) => {
        buffer += chunk.toString();
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) console.log(`${prefix}${line}`);
      });
    };
    relay(child.stdout);
    relay(child.stderr);

    child.on("exit", (code, signal) => {
      if (shuttingDown) return;
      const why = signal ? `signal ${signal}` : `code ${code}`;
      console.log(`${prefix}exited (${why})`);
      if (entry.critical ?? true) shutdown(1);
    });
  }

  return { shutdown };
}
