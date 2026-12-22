import { WebSocket } from "ws";
import type { Config } from "./config.js";
import type { AgentMessage, AgentReply, AgentRequest } from "./protocol.js";
import type { Logger } from "./log.js";

export interface CommandMessage {
  type: "command";
  server: string;
  command: string;
}

export class PanelConnection {
  private socket: WebSocket | null = null;
  private readonly log: Logger;

  constructor(
    private readonly config: Config,
    logger: Logger,
    private readonly handlers: {
      onOpen: () => Promise<void>;
      onCommand: (msg: CommandMessage) => Promise<void>;
      onRequest: (msg: AgentRequest) => Promise<void>;
    },
  ) {
    this.log = logger;
  }

  connect(): void {
    const url = new URL("/agent/socket", this.config.panelUrl);
    url.searchParams.set("token", this.config.token);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";

    const socket = new WebSocket(url);
    this.socket = socket;

    socket.on("open", () => {
      this.log.info({ url: url.origin }, "connected to panel");
      this.handlers.onOpen().catch((err: unknown) => {
        this.log.error({ err }, "initial sync failed");
      });
    });

    socket.on("message", (raw) => {
      const parsed = parseMessage(raw.toString());
      if (!parsed) return;
      if (parsed.type === "command") {
        this.handlers.onCommand(parsed).catch((err: unknown) => {
          this.log.error({ err }, "command failed");
        });
      } else if (parsed.type === "request") {
        this.handlers.onRequest(parsed).catch((err: unknown) => {
          this.log.error({ err }, "request failed");
        });
      }
    });

    socket.on("close", () => {
      this.log.warn("panel connection closed; retrying in 5s");
      setTimeout(() => this.connect(), 5000);
    });

    socket.on("error", (err) => {
      this.log.error({ err: err.message }, "panel socket error");
    });
  }

  send(msg: AgentMessage | AgentReply): void {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(msg));
    }
  }

  close(): void {
    this.socket?.close();
    this.socket = null;
  }
}

function parseMessage(raw: string): AgentMessage | CommandMessage | AgentRequest | null {
  try {
    const value = JSON.parse(raw) as unknown;
    if (typeof value !== "object" || value === null) return null;
    if (!("type" in value)) return null;
    return value as AgentMessage | CommandMessage | AgentRequest;
  } catch {
    return null;
  }
}
