import { randomUUID } from "node:crypto";
import type { WebSocket } from "ws";
import type { AgentMessage, AgentReply, ServerRecord } from "../../agent/src/protocol.js";

/** Messages the panel sends to an agent outside of lifecycle requests. */
export type AgentCommand = { type: "command"; server: string; command: string };

/** Messages the panel pushes to browsers. */
export type ClientMessage = AgentMessage | { type: "removed"; server: string };
type MetricsMessage = Extract<AgentMessage, { type: "metrics" }>;

/** Samples kept per server so charts survive a page reload (5 min at 5s). */
const METRICS_HISTORY = 60;

interface AgentConn {
  id: string;
  socket: WebSocket;
  servers: Set<string>;
  /** Correlation id -> resolver for requests in flight. */
  pending: Map<string, (reply: { ok: boolean; error?: string; data?: unknown }) => void>;
}

/** Where a server lives, for health reporting and disambiguation. */
export interface ServerLocation {
  agentId: string;
  /** True when more than one agent claims this server id. */
  duplicated: boolean;
}

/**
 * Tracks connected agents and fans their messages out to browser clients.
 *
 * Every operation is addressed by server id, which is resolved to an owning
 * agent through the servers that agent registered. There is deliberately no
 * "only one agent is connected" fallback: that shortcut is what would route
 * a command to the wrong machine once a second agent exists.
 */
export class Hub {
  private readonly agents = new Map<string, AgentConn>();
  private readonly browsers = new Set<WebSocket>();
  /** server id -> live status, replayed to newly connected browsers. */
  private readonly statuses = new Map<string, string>();
  private readonly metrics = new Map<string, MetricsMessage[]>();
  /** server id -> stored spec, so the panel can answer without the agent. */
  private readonly records = new Map<string, ServerRecord>();

  addAgent(id: string, socket: WebSocket): void {
    this.agents.set(id, { id, socket, servers: new Set(), pending: new Map() });
  }

  removeAgent(id: string): void {
    const agent = this.agents.get(id);
    if (agent) {
      // Drop cached state for this agent's servers so stale statuses stop
      // replaying to browsers once the agent is gone.
      for (const server of agent.servers) {
        this.statuses.delete(server);
        this.metrics.delete(server);
        this.records.delete(server);
      }
      for (const resolve of agent.pending.values()) {
        resolve({ ok: false, error: "agent disconnected" });
      }
      agent.pending.clear();
    }
    this.agents.delete(id);
  }

  addBrowser(socket: WebSocket): void {
    this.browsers.add(socket);
    for (const [server, state] of this.statuses) {
      send(socket, { type: "status", server, state });
    }
    for (const history of this.metrics.values()) {
      for (const sample of history) send(socket, sample);
    }
  }

  removeBrowser(socket: WebSocket): void {
    this.browsers.delete(socket);
  }

  /** Route a message from an agent to every browser, or settle a reply. */
  fromAgent(agentId: string, msg: AgentMessage | AgentReply): void {
    if (msg.type === "reply") {
      const agent = this.agents.get(agentId);
      const resolve = agent?.pending.get(msg.id);
      if (resolve) {
        agent!.pending.delete(msg.id);
        resolve({ ok: msg.ok, error: msg.error, data: msg.data });
      }
      return;
    }

    // A deleted container can report "missing" after its server is already gone.
    if (
      msg.type === "status" &&
      msg.state === "missing" &&
      !this.agents.get(agentId)?.servers.has(msg.server)
    ) {
      return;
    }

    if (msg.type === "status") {
      this.statuses.set(msg.server, msg.state);
    } else if (msg.type === "metrics") {
      const history = this.metrics.get(msg.server) ?? [];
      history.push(msg);
      if (history.length > METRICS_HISTORY) history.shift();
      this.metrics.set(msg.server, history);
    }
    this.broadcast(msg);
  }

  /** Send a console command to whichever agent owns the server. */
  sendCommand(server: string, command: string): boolean {
    const agent = this.ownerOf(server);
    if (!agent) return false;
    send(agent.socket, { type: "command", server, command } satisfies AgentCommand);
    return true;
  }

  /**
   * Ask the owning agent to perform an action.
   *
   * `create` is the only action allowed without an existing owner, and it must
   * name the agent explicitly: guessing which agent to create a server on would
   * be wrong as soon as more than one is connected.
   */
  async request(
    action: string,
    server: string,
    extra: Record<string, unknown> = {},
    timeoutMs = 180_000,
  ): Promise<{ ok: boolean; error?: string; data?: unknown }> {
    const target = action === "create" ? this.agentNamed(extra.agentId) : this.ownerOf(server);
    if (!target) {
      return {
        ok: false,
        error: action === "create"
          ? "no such agent"
          : this.ambiguous(server)
            ? "server is claimed by more than one agent"
            : "no agent owns that server",
      };
    }

    const id = randomUUID();
    const result = new Promise<{ ok: boolean; error?: string; data?: unknown }>((resolve) => {
      const timer = setTimeout(() => {
        target.pending.delete(id);
        resolve({ ok: false, error: "agent did not respond in time" });
      }, timeoutMs);
      target.pending.set(id, (reply) => {
        clearTimeout(timer);
        resolve(reply);
      });
    });

    // Never forward the panel-internal agentId to the agent.
    const { agentId: _ignored, ...payload } = extra;
    void _ignored;
    send(target.socket, { type: "request", id, action, server, ...payload });

    if (action === "create") {
      target.servers.add(server);
    }
    return result;
  }

  /** Register the servers an agent owns. */
  registerServers(agentId: string, servers: string[], records?: ServerRecord[]): void {
    const agent = this.agents.get(agentId);
    if (!agent) return;

    // Keep every claim. Two agents claiming the same id is a real
    // misconfiguration, so it is reported via `duplicateServers` rather than
    // silently stealing the server from one of them.
    const previous = agent.servers;
    agent.servers = new Set(servers);

    // Tell browsers about deleted servers, unless another agent still has them.
    for (const id of previous) {
      if (this.serverLocations()[id]) continue;
      this.statuses.delete(id);
      this.metrics.delete(id);
      this.records.delete(id);
      this.broadcast({ type: "removed", server: id });
    }

    for (const record of records ?? []) {
      this.records.set(record.id, record);
    }
    // Drop records for servers this agent no longer owns.
    for (const id of [...this.records.keys()]) {
      if (!agent.servers.has(id)) this.records.delete(id);
    }
  }

  /** Every known server spec, sorted by id. */
  allRecords(): ServerRecord[] {
    return [...this.records.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  /** The stored spec for a server, if known. */
  recordFor(id: string): ServerRecord | null {
    return this.records.get(id) ?? null;
  }

  agentCount(): number {
    return this.agents.size;
  }

  browserCount(): number {
    return this.browsers.size;
  }

  /** Connected agents, for health reporting. */
  agentIds(): string[] {
    return [...this.agents.keys()].sort();
  }

  ownedServers(): string[] {
    return [...this.agents.values()].flatMap((a) => [...a.servers]).sort();
  }

  /** Which agent owns each server, flagging ids claimed by several agents. */
  serverLocations(): Record<string, ServerLocation> {
    const owners = new Map<string, string[]>();
    for (const agent of this.agents.values()) {
      for (const server of agent.servers) {
        const list = owners.get(server) ?? [];
        list.push(agent.id);
        owners.set(server, list);
      }
    }

    const out: Record<string, ServerLocation> = {};
    for (const [server, ids] of owners) {
      const sorted = ids.sort();
      out[server] = { agentId: sorted[0]!, duplicated: sorted.length > 1 };
    }
    return out;
  }

  /** Server ids claimed by more than one agent. */
  duplicateServers(): string[] {
    return Object.entries(this.serverLocations())
      .filter(([, location]) => location.duplicated)
      .map(([server]) => server)
      .sort();
  }

  /** The socket currently registered for an agent, for close-race checks. */
  socketFor(agentId: string): WebSocket | null {
    return this.agents.get(agentId)?.socket ?? null;
  }

  /** The agent with this id, if connected. */
  private agentNamed(agentId: unknown): AgentConn | null {
    if (typeof agentId !== "string") return null;
    return this.agents.get(agentId) ?? null;
  }

  /**
   * The agent that owns a server, strictly. No fallbacks.
   * Refuses when several agents claim the same id: routing to whichever came
   * first would silently send commands to the wrong machine.
   */
  private ownerOf(server: string): AgentConn | null {
    const owners = [...this.agents.values()].filter((a) => a.servers.has(server));
    if (owners.length !== 1) return null;
    return owners[0] ?? null;
  }

  /** Is this server id claimed by several agents? */
  private ambiguous(server: string): boolean {
    return this.serverLocations()[server]?.duplicated === true;
  }

  private broadcast(msg: ClientMessage): void {
    for (const socket of this.browsers) {
      send(socket, msg);
    }
  }
}

function send(socket: WebSocket, msg: unknown): void {
  if (socket.readyState === 1) {
    socket.send(JSON.stringify(msg));
  }
}
