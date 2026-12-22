/**
 * One command for real use: builds the web UI, then runs the panel serving it
 * plus the agent, on this machine.
 *
 *   pnpm start        → http://127.0.0.1:8080
 *
 * No separate web server and no separate host: everything runs here.
 */
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { loadOrCreateEnv, processEnvs, ROOT } from "./env.mjs";
import { supervise } from "./supervise.mjs";
import { waitForPort } from "./wait.mjs";

const env = loadOrCreateEnv();
const { panel, agent, panelUrl } = processEnvs(env);

console.log("\x1b[33mbuild\x1b[0m │ building the web UI…");
const build = spawnSync("pnpm", ["--filter", "@mcpanel/web", "build"], {
  cwd: ROOT,
  stdio: "inherit",
});
if (build.status !== 0) {
  console.error("web build failed");
  process.exit(1);
}

console.log(`
\x1b[36mmcpanel\x1b[0m

  open       http://127.0.0.1:${env.MCPANEL_PORT}
  sign in    ${env.MCPANEL_ADMIN_USER ?? "admin"} / ${env.MCPANEL_ADMIN_PASSWORD ?? "(unset)"}

\x1b[90mCtrl-C stops everything. Data lives in ${env.MCPANEL_DATA_ROOT}\x1b[0m
`);

await supervise(
  [
    {
      name: "panel",
      args: ["--filter", "@mcpanel/panel", "serve"],
      // Absolute: the panel process runs from packages/panel, not the repo root.
      env: { ...panel, MCPANEL_WEB_ROOT: join(ROOT, "packages/web/dist") },
    },
    {
      name: "agent",
      args: ["--filter", "@mcpanel/agent", "serve"],
      env: agent,
      after: () => waitForPort(Number(env.MCPANEL_PORT)),
    },
  ],
  { cwd: ROOT },
);
