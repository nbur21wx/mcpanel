/** Shared wire protocol between panel and agent. */

export interface ServerRecord {
  id: string;
  type: string;
  version: string;
  memoryMb: number;
  cpus: number;
  port: number;
  rconPort: number;
  /** Per-server RCON password, generated at create time. */
  rconPassword: string;
  createdAt: string;
}

export type ServerState =
  | "created"
  | "starting"
  | "running"
  | "stopping"
  | "stopped"
  | "missing";

/** Fire-and-forget messages the agent pushes to the panel. */
export type AgentMessage =
  | { type: "hello"; agentId: string; servers: string[]; records?: ServerRecord[] }
  | { type: "console"; server: string; lines: string[] }
  | { type: "status"; server: string; state: string }
  | { type: "metrics"; server: string; metrics: ServerMetrics }
  | {
      type: "schedule";
      server: string;
      action: string;
      ranAt: string;
    }
  | { type: "error"; server?: string; message: string };

export interface ServerMetrics {
  /** When the sample was taken, epoch milliseconds. */
  at: number;
  /** Whether RCON answered; players and ticks are unknown when false. */
  rcon: boolean;
  online: number;
  max: number;
  players: string[];
  tps: number[];
  mspt: number | null;
  /** Percent of one core, so a busy 2-core server can read 200. */
  cpuPercent: number | null;
  cpuLimit: number | null;
  memoryBytes: number | null;
  memoryLimitBytes: number | null;
  /** Totals since the container started, then bytes per second. */
  netRxBytes: number | null;
  netTxBytes: number | null;
  netRxRate: number | null;
  netTxRate: number | null;
  diskReadRate: number | null;
  diskWriteRate: number | null;
  /** Size of the server's folder, and the filesystem it lives on. */
  diskBytes: number | null;
  diskFreeBytes: number | null;
  diskTotalBytes: number | null;
  startedAt: string | null;
}

/** Mutations the panel asks the agent to perform. */
export type AgentAction =
  | "create"
  | "start"
  | "stop"
  | "restart"
  | "delete";

export interface FileEntry {
  name: string;
  size: number;
  isDir: boolean;
  modified: string;
}

export interface BackupEntry {
  id: string;
  sizeBytes: number;
  createdAt: string;
}

/** File and backup operations, also correlated by id. */
export type AgentRequest =
  | { type: "request"; id: string; action: "files.list"; server: string; path?: string }
  | { type: "request"; id: string; action: "files.read"; server: string; path: string }
  | {
      type: "request";
      id: string;
      action: "files.write";
      server: string;
      path: string;
      content: string;
    }
  | { type: "request"; id: string; action: "files.delete"; server: string; path: string }
  | { type: "request"; id: string; action: "backups.list"; server: string }
  | { type: "request"; id: string; action: "backups.create"; server: string }
  | { type: "request"; id: string; action: "backups.restore"; server: string; backupId: string }
  | { type: "request"; id: string; action: "backups.delete"; server: string; backupId: string }
  | { type: "request"; id: string; action: "start"; server: string }
  | { type: "request"; id: string; action: "stop"; server: string }
  | { type: "request"; id: string; action: "restart"; server: string }
  | { type: "request"; id: string; action: "delete"; server: string }
  | { type: "request"; id: string; action: "schedules.list"; server: string }
  | {
      type: "request";
      id: string;
      action: "schedules.create";
      server: string;
      /** Which task to schedule: "backup" or "restart". */
      task: "backup" | "restart";
      everyMinutes: number;
    }
  | { type: "request"; id: string; action: "schedules.delete"; server: string; scheduleId: string }
  | {
      type: "request";
      id: string;
      action: "files.install";
      server: string;
      /** Directory ("mods" or "plugins") plus a vetted filename. */
      path: string;
      url: string;
    }
  | {
      type: "request";
      id: string;
      action: "create";
      server: string;
      spec?: {
        type: string;
        version: string;
        memoryMb: number;
        cpus: number;
        port: number;
        rconPort: number;
        rconPassword: string;
        /** Java image tag; 21 when the panel does not say. */
        java?: number;
        loaderBuild?: "latest" | "beta";
        quiltLoader?: string;
      };
    };

export interface AgentReply {
  type: "reply";
  id: string;
  ok: boolean;
  error?: string;
  /** Short text/list payload, e.g. file contents or directory listing. */
  data?: unknown;
}

export type AgentInbound = AgentMessage | AgentRequest;
export type AgentOutbound = AgentMessage | AgentReply;

/** Console command from browser to agent. */
export interface ClientCommand {
  type: "command";
  server: string;
  command: string;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
