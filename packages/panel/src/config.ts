import { z } from "zod";

const Schema = z.object({
  host: z.string().default("127.0.0.1"),
  port: z.coerce.number().int().min(1).max(65535).default(8080),
  /** Shared secret agents must present. */
  agentToken: z.string().min(16),
  logLevel: z.enum(["debug", "info", "warn", "error"]).default("info"),
  /** Signs session cookies. Required; at least 32 chars. */
  sessionSecret: z.string().min(32),
  /** Where the user store lives. */
  stateDir: z.string().default("./state"),
  /** Bootstrap admin, created on first run if no users exist. */
  adminUsername: z.string().default("admin"),
  adminPassword: z.string().optional(),
  /** Mark cookies secure; enable when serving over HTTPS. */
  secureCookies: z.coerce.boolean().default(false),
  /** Built web UI directory to serve, if any. */
  webRoot: z.string().optional(),
  /** Trust X-Forwarded-For (only behind a reverse proxy you control). */
  trustProxy: z.coerce.boolean().default(false),
  /** Login throttle tuning. */
  throttleMaxFailures: z.coerce.number().int().min(1).default(5),
  throttleWindowMs: z.coerce.number().int().min(1000).default(15 * 60 * 1000),
  throttleBaseLockoutMs: z.coerce.number().int().min(1000).default(60 * 1000),
  throttleMaxLockoutMs: z.coerce.number().int().min(1000).default(60 * 60 * 1000),
});

/** Throttle settings in the shape LoginThrottle expects. */
export function throttleOptions(
  config: Pick<
    Config,
    | "throttleMaxFailures"
    | "throttleWindowMs"
    | "throttleBaseLockoutMs"
    | "throttleMaxLockoutMs"
  >,
) {
  return {
    maxFailures: config.throttleMaxFailures,
    windowMs: config.throttleWindowMs,
    baseLockoutMs: config.throttleBaseLockoutMs,
    maxLockoutMs: config.throttleMaxLockoutMs,
  };
}

export type Config = z.infer<typeof Schema>;

const ENV_KEYS: Record<string, keyof z.infer<typeof Schema>> = {
  MCPANEL_HOST: "host",
  HOST: "host",
  MCPANEL_PORT: "port",
  PORT: "port",
  MCPANEL_AGENT_TOKEN: "agentToken",
  AGENT_TOKEN: "agentToken",
  MCPANEL_LOG_LEVEL: "logLevel",
  LOG_LEVEL: "logLevel",
  MCPANEL_SESSION_SECRET: "sessionSecret",
  SESSION_SECRET: "sessionSecret",
  MCPANEL_STATE_DIR: "stateDir",
  STATE_DIR: "stateDir",
  MCPANEL_ADMIN_USER: "adminUsername",
  ADMIN_USER: "adminUsername",
  MCPANEL_ADMIN_PASSWORD: "adminPassword",
  ADMIN_PASSWORD: "adminPassword",
  MCPANEL_SECURE_COOKIES: "secureCookies",
  SECURE_COOKIES: "secureCookies",
  MCPANEL_WEB_ROOT: "webRoot",
  WEB_ROOT: "webRoot",
  MCPANEL_TRUST_PROXY: "trustProxy",
  TRUST_PROXY: "trustProxy",
  MCPANEL_THROTTLE_MAX_FAILURES: "throttleMaxFailures",
  THROTTLE_MAX_FAILURES: "throttleMaxFailures",
  MCPANEL_THROTTLE_WINDOW_MS: "throttleWindowMs",
  THROTTLE_WINDOW_MS: "throttleWindowMs",
  MCPANEL_THROTTLE_BASE_LOCKOUT_MS: "throttleBaseLockoutMs",
  THROTTLE_BASE_LOCKOUT_MS: "throttleBaseLockoutMs",
  MCPANEL_THROTTLE_MAX_LOCKOUT_MS: "throttleMaxLockoutMs",
  THROTTLE_MAX_LOCKOUT_MS: "throttleMaxLockoutMs",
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
    throw new Error(`Invalid panel configuration:\n${detail}`);
  }
  return parsed.data;
}
