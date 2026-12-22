/**
 * One command for development: panel + agent + web UI.
 *
 *   pnpm dev
 *
 * Ctrl-C stops all three. Secrets come from `.env` (created on first run).
 */
import { loadOrCreateEnv, processEnvs, ROOT } from "./env.mjs";
import { supervise } from "./supervise.mjs";
import { waitForPort } from "./wait.mjs";

const env = loadOrCreateEnv();
const { panel, agent, web, panelUrl } = processEnvs(env);
const port = Number(env.MCPANEL_PORT);

console.log(`
\x1b[36mmcpanel dev\x1b[0m

  web UI     http://127.0.0.1:5173
  panel API  ${panelUrl}
  sign in    ${env.MCPANEL_ADMIN_USER ?? "admin"} / ${env.MCPANEL_ADMIN_PASSWORD ?? "(unset)"}

\x1b[90mCtrl-C stops everything. Credentials live in .env\x1b[0m
`);

await supervise(
  [
    { name: "panel", args: ["--filter", "@mcpanel/panel", "dev"], env: panel },
    {
      name: "agent",
      args: ["--filter", "@mcpanel/agent", "dev"],
      env: agent,
      // Avoid a startup ECONNREFUSED burst in the logs.
      after: () => waitForPort(port),
    },
    // The web dev server is convenient but not essential.
    { name: "web", args: ["--filter", "@mcpanel/web", "dev"], env: web, critical: false },
  ],
  { cwd: ROOT },
);
