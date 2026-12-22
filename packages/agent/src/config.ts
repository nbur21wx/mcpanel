import { z } from "zod";

const Schema = z.object({
  /** Panel URL the agent dials out to. */
  panelUrl: z.string().url(),
  /** Shared secret used to authenticate to the panel. */
  token: z.string().min(16),
  /** Docker socket path. */
  dockerSocket: z.string().default("/var/run/docker.sock"),
  /** Container name prefix; agent refuses to touch containers outside it. */
  containerPrefix: z.string().default("mc-"),
  /** Host directory where server data volumes live. */
  dataRoot: z.string().default("/srv/mcpanel"),
  /**
   * The same directory as the Docker host sees it. Only needed when the agent
   * itself runs in a container.
   */
  hostDataRoot: z.string().optional(),
  /** Directory for the JSON store and backups. Defaults to a sibling of dataRoot. */
  stateDir: z.string().optional(),
  /** Docker network servers attach to. */
  network: z.string().default("mcpanel"),
  logLevel: z.enum(["debug", "info", "warn", "error"]).default("info"),
  /** Stable agent identity; generated and persisted when unset. */
  agentId: z.string().regex(/^[a-z0-9][a-z0-9-]{2,40}$/).optional(),
});

export type Config = z.infer<typeof Schema>;

/** env var name -> config key */
const ENV_KEYS: Record<string, keyof z.infer<typeof Schema>> = {
  MCPANEL_PANEL_URL: "panelUrl",
  PANEL_URL: "panelUrl",
  MCPANEL_TOKEN: "token",
  TOKEN: "token",
  MCPANEL_DOCKER_SOCKET: "dockerSocket",
  DOCKER_SOCKET: "dockerSocket",
  MCPANEL_CONTAINER_PREFIX: "containerPrefix",
  CONTAINER_PREFIX: "containerPrefix",
  MCPANEL_DATA_ROOT: "dataRoot",
  DATA_ROOT: "dataRoot",
  MCPANEL_HOST_DATA_ROOT: "hostDataRoot",
  MCPANEL_STATE_DIR: "stateDir",
  STATE_DIR: "stateDir",
  MCPANEL_NETWORK: "network",
  NETWORK: "network",
  MCPANEL_LOG_LEVEL: "logLevel",
  LOG_LEVEL: "logLevel",
  MCPANEL_AGENT_ID: "agentId",
  AGENT_ID: "agentId",
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const raw: Record<string, string> = {};
  for (const [key, target] of Object.entries(ENV_KEYS)) {
    const value = env[key];
    if (value !== undefined && raw[target] === undefined) {
      raw[target] = value;
    }
  }

  const parsed = Schema.safeParse(raw);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((i) => `  ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    throw new Error(`Invalid agent configuration:\n${detail}`);
  }
  return parsed.data;
}
