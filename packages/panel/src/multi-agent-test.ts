import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { loadConfig } from "./config.js";
import { buildServer } from "./server.js";

const PORT = 18113;
const BASE = `ws://127.0.0.1:${PORT}`;
const TOKEN = "multi-agent-token-abc1234567";

/**
 * Two agents, one panel. Proves commands and requests reach the owning agent
 * while the other is untouched, and that nothing falls back to "the only agent".
 */
async function main() {
  const stateDir = await mkdtemp(join(tmpdir(), "mcpanel-multi-"));
  const config = loadConfig({
    ...process.env,
    PORT: String(PORT),
    AGENT_TOKEN: TOKEN,
    SESSION_SECRET: "multi-session-secret-0123456789abcd",
    STATE_DIR: stateDir,
    ADMIN_USER: "admin",
    ADMIN_PASSWORD: "multi-password-123",
    LOG_LEVEL: "error",
  } as NodeJS.ProcessEnv);

  const app = await buildServer(config);
  await app.listen({ host: "127.0.0.1", port: PORT });
  const http = `http://127.0.0.1:${PORT}`;

  let failures = 0;
  const step = async (label: string, fn: () => Promise<void>) => {
    try { await fn(); console.log(`  ok    ${label}`); }
    catch (err) {
      failures++;
      console.log(`  FAIL  ${label}: ${err instanceof Error ? err.message : err}`);
    }
  };

  /** A fake agent that records what it receives. */
  class FakeAgent {
    readonly received: Array<Record<string, unknown>> = [];
    readonly commands: Array<{ server: string; command: string }> = [];
    private socket: WebSocket | null = null;

    constructor(readonly id: string) {}

    async connect(): Promise<void> {
      const socket = new WebSocket(`${BASE}/agent/socket?token=${TOKEN}`);
      this.socket = socket;
      await new Promise<void>((resolve, reject) => {
        socket.once("open", () => resolve());
        socket.once("error", reject);
      });
      socket.on("message", (raw: Buffer) => {
        const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
        if (msg.type === "command") {
          this.commands.push(msg as unknown as { server: string; command: string });
          return;
        }
        if (msg.type === "request") {
          this.received.push(msg);
          // Reply as a real agent would, tagging which agent answered.
          socket.send(JSON.stringify({
            type: "reply",
            id: msg.id,
            ok: true,
            data: { answeredBy: this.id },
          }));
        }
      });
    }

    async register(servers: string[]): Promise<void> {
      this.socket!.send(JSON.stringify({ type: "hello", agentId: this.id, servers }));
      await new Promise((r) => setTimeout(r, 250));
    }

    close(): void {
      this.socket?.close();
    }
  }

  const login = async () => {
    const res = await fetch(`${http}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "multi-password-123" }),
    });
    return (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  };

  const health = async () =>
    (await (await fetch(`${http}/healthz`)).json()) as {
      agents: number;
      servers: string[];
      agentIds: string[];
      duplicates: string[];
      locations: Record<string, { agentId: string; duplicated: boolean }>;
    };

  const agentA = new FakeAgent("agent-alpha");
  const agentB = new FakeAgent("agent-bravo");

  await agentA.connect();
  await agentA.register(["srv1", "srv2"]);
  await agentB.connect();
  await agentB.register(["srv3"]);

  const cookie = await login();

  console.log("multi-agent test");

  await step("both agents appear in healthz separately", async () => {
    const h = await health();
    if (h.agents !== 2) throw new Error(`agents ${h.agents}`);
    if (!h.agentIds.includes("agent-alpha") || !h.agentIds.includes("agent-bravo")) {
      throw new Error(JSON.stringify(h.agentIds));
    }
    if (h.servers.length !== 3) throw new Error(JSON.stringify(h.servers));
  });

  await step("healthz reports which agent owns each server", async () => {
    const h = await health();
    if (h.locations.srv1?.agentId !== "agent-alpha") throw new Error(JSON.stringify(h.locations));
    if (h.locations.srv3?.agentId !== "agent-bravo") throw new Error(JSON.stringify(h.locations));
    if (h.duplicates.length !== 0) throw new Error(`duplicates ${h.duplicates}`);
  });

  await step("a lifecycle request goes to the owning agent only", async () => {
    const res = await fetch(`${http}/api/servers/srv3/restart`, {
      method: "POST", headers: { cookie },
    });
    if (res.status !== 200) throw new Error(`${res.status}`);

    if (agentB.received.length !== 1) throw new Error(`B got ${agentB.received.length}`);
    if (agentA.received.length !== 0) throw new Error(`A wrongly got ${agentA.received.length}`);
    if (agentB.received[0]?.server !== "srv3") throw new Error(JSON.stringify(agentB.received[0]));
  });

  await step("a request for a server owned by A reaches A, not B", async () => {
    const beforeA = agentA.received.length;
    const beforeB = agentB.received.length;
    const res = await fetch(`${http}/api/servers/srv2/backups`, { headers: { cookie } });
    if (res.status !== 200) throw new Error(`${res.status}`);
    if (agentA.received.length !== beforeA + 1) throw new Error("A did not receive it");
    if (agentB.received.length !== beforeB) throw new Error("B wrongly received it");
  });

  await step("an unknown server is refused instead of guessed", async () => {
    const res = await fetch(`${http}/api/servers/nosuch/restart`, {
      method: "POST", headers: { cookie },
    });
    if (res.status !== 500) throw new Error(`${res.status}`);
    const body = (await res.json()) as { error: string };
    if (!body.error.includes("no agent owns")) throw new Error(body.error);
  });

  await step("create requires an explicit agentId with two agents", async () => {
    const res = await fetch(`${http}/api/servers`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        id: "newone", type: "VANILLA", version: "1.21.4",
        memoryMb: 1024, cpus: 1, port: 25582,
      }),
    });
    if (res.status !== 400) throw new Error(`${res.status}`);
    const body = (await res.json()) as { error: string; agents: string[] };
    if (!body.error.includes("agentId is required")) throw new Error(body.error);
    if (body.agents.length !== 2) throw new Error(JSON.stringify(body.agents));
  });

  await step("create with an agentId goes to that agent", async () => {
    const beforeA = agentA.received.length;
    const beforeB = agentB.received.length;
    const res = await fetch(`${http}/api/servers`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        id: "newone", type: "VANILLA", version: "1.21.4",
        memoryMb: 1024, cpus: 1, port: 25582, agentId: "agent-bravo",
      }),
    });
    if (res.status !== 201) throw new Error(`${res.status} ${JSON.stringify(await res.json())}`);
    if (agentB.received.length !== beforeB + 1) throw new Error("B did not receive create");
    if (agentA.received.length !== beforeA) throw new Error("A wrongly received create");
    if (agentB.received.at(-1)?.server !== "newone") throw new Error("wrong server");
    // The panel-internal agentId must not be forwarded to the agent.
    if ("agentId" in (agentB.received.at(-1) ?? {})) throw new Error("agentId leaked to agent");
  });

  await step("create with an unknown agentId is refused", async () => {
    const res = await fetch(`${http}/api/servers`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        id: "ghosted", type: "VANILLA", version: "1.21.4",
        memoryMb: 1024, cpus: 1, port: 25583, agentId: "agent-nobody",
      }),
    });
    if (res.status !== 400) throw new Error(`${res.status}`);
  });

  // Console commands travel over the browser socket, not HTTP.
  await step("console commands reach the owning agent only", async () => {
    const browser = new WebSocket(`${BASE}/ws`, { headers: { cookie } } as never);
    await new Promise<void>((resolve) => browser.once("open", () => resolve()));

    browser.send(JSON.stringify({ type: "command", server: "srv3", command: "say hello" }));
    browser.send(JSON.stringify({ type: "command", server: "srv1", command: "say world" }));

    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (agentA.commands.length > 0 && agentB.commands.length > 0) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    browser.close();

    if (agentB.commands.length !== 1) throw new Error(`B got ${agentB.commands.length}`);
    if (agentA.commands.length !== 1) throw new Error(`A got ${agentA.commands.length}`);
    if (agentB.commands[0]?.server !== "srv3" || agentB.commands[0]?.command !== "say hello") {
      throw new Error(`B got ${JSON.stringify(agentB.commands[0])}`);
    }
    if (agentA.commands[0]?.server !== "srv1") {
      throw new Error(`A got ${JSON.stringify(agentA.commands[0])}`);
    }
  });

  await step("duplicate server ids across agents are flagged", async () => {
    await agentB.register(["srv1"]);
    const h = await health();
    if (!h.duplicates.includes("srv1")) throw new Error(JSON.stringify(h.duplicates));
    if (h.locations.srv1?.duplicated !== true) throw new Error(JSON.stringify(h.locations.srv1));

    // The owner reported is deterministic, and the duplicate is visible.
    if (!h.locations.srv1?.agentId) throw new Error("no owner reported");
  });

  await step("a command on a duplicated id is refused, not guessed", async () => {
    const beforeA = agentA.commands.length;
    const beforeB = agentB.commands.length;
    const browser = new WebSocket(`${BASE}/ws`, { headers: { cookie } } as never);
    await new Promise<void>((resolve) => browser.once("open", () => resolve()));
    browser.send(JSON.stringify({ type: "command", server: "srv1", command: "list" }));

    // No agent may receive it while the id is ambiguous.
    await new Promise((r) => setTimeout(r, 800));
    browser.close();
    if (agentB.commands.length !== beforeB) throw new Error("B wrongly got it");
    if (agentA.commands.length !== beforeA) throw new Error("A wrongly got it");

    // A request over HTTP must surface the ambiguity clearly.
    const res = await fetch(`${http}/api/servers/srv1/restart`, {
      method: "POST", headers: { cookie },
    });
    if (res.status !== 500) throw new Error(`${res.status}`);
    const body = (await res.json()) as { error: string };
    if (!body.error.includes("more than one agent")) throw new Error(body.error);
  });

  await step("an agent reconnecting with the same id is not torn down by its old socket", async () => {
    // Use a separate identity so the rest of the test is unaffected.
    const old = new FakeAgent("agent-reconn");
    await old.connect();
    await old.register(["reconnsrv"]);

    const fresh = new FakeAgent("agent-reconn");
    await fresh.connect();
    await fresh.register(["reconnsrv"]);

    // The old socket closes after the new one registered; it must not remove it.
    old.close();
    await new Promise((r) => setTimeout(r, 400));

    const h = await health();
    if (!h.agentIds.includes("agent-reconn")) throw new Error("agent vanished on reconnect");
    if (!h.servers.includes("reconnsrv")) throw new Error("servers lost on reconnect");

    const before = fresh.received.length;
    const res = await fetch(`${http}/api/servers/reconnsrv/restart`, {
      method: "POST", headers: { cookie },
    });
    if (res.status !== 200) throw new Error(`${res.status}`);
    if (fresh.received.length !== before + 1) throw new Error("new socket not used");
    fresh.close();
    await new Promise((r) => setTimeout(r, 300));
  });

  await step("disconnecting one agent leaves the other working", async () => {
    agentB.close();
    await new Promise((r) => setTimeout(r, 400));

    const h = await health();
    if (h.agents !== 1) throw new Error(`agents ${h.agents}`);
    if (h.agentIds[0] !== "agent-alpha") throw new Error(JSON.stringify(h.agentIds));
    if (h.servers.includes("srv3")) throw new Error("bravo's servers lingered");

    const before = agentA.received.length;
    const res = await fetch(`${http}/api/servers/srv1/restart`, {
      method: "POST", headers: { cookie },
    });
    if (res.status !== 200) throw new Error(`${res.status}`);
    if (agentA.received.length !== before + 1) throw new Error("A did not receive it");
  });

  await step("with one agent left, create works without an agentId", async () => {
    const res = await fetch(`${http}/api/servers`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        id: "soloone", type: "VANILLA", version: "1.21.4",
        memoryMb: 1024, cpus: 1, port: 25584,
      }),
    });
    // The single remaining agent is unambiguous, so it is the default owner.
    if (res.status !== 201) throw new Error(`${res.status} ${JSON.stringify(await res.json())}`);
  });

  agentA.close();
  await app.close();
  await rm(stateDir, { recursive: true, force: true });

  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
