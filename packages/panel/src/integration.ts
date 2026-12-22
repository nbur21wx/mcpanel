import { testConfig as loadConfig, login } from "./test-config.js";
import { buildServer } from "./server.js";

/**
 * End-to-end test of the panel<->agent link and the browser fan-out.
 * Starts a real panel, connects a fake agent and a fake browser, asserts relay.
 */
const PORT = 18089;

async function main(): Promise<void> {
  const config = await loadConfig({ PORT: String(PORT) });

  const app = await buildServer(config);
  await app.listen({ host: "127.0.0.1", port: PORT });

  let failures = 0;
  const step = async (label: string, fn: () => Promise<void>) => {
    try {
      await fn();
      console.log(`  ok    ${label}`);
    } catch (err) {
      failures++;
      console.log(`  FAIL  ${label}: ${err instanceof Error ? err.message : err}`);
    }
  };

  const base = `ws://127.0.0.1:${PORT}`;
  const cookie = await login(`http://127.0.0.1:${PORT}`);
  console.log("panel <-> agent integration test");

  await step("rejects agent with bad token", async () => {
    const socket = new WebSocket(`${base}/agent/socket?token=wrong`);
    const code = await new Promise<number>((resolve) => {
      socket.onclose = (e) => resolve(e.code);
      socket.onerror = () => resolve(-1);
    });
    if (code !== 4001 && code !== -1) throw new Error(`expected 4001, got ${code}`);
    socket.close();
  });

  await step("browser receives agent hello + console + status", async () => {
    const browserMsgs: unknown[] = [];
    const browser = new WebSocket(`${base}/ws`, { headers: { cookie } } as never);
    await once(browser, "open");
    browser.onmessage = (e) => browserMsgs.push(JSON.parse(String(e.data)));

    const agent = new WebSocket(`${base}/agent/socket?token=test-agent-token-abc1234567`);
    await once(agent, "open");
    agent.onmessage = () => undefined;

    agent.send(JSON.stringify({ type: "hello", agentId: "agent-test", servers: ["alpha"] }));
    await waitFor(() => true);
    agent.send(JSON.stringify({ type: "console", server: "alpha", lines: ["[12:00] hello world"] }));
    agent.send(JSON.stringify({ type: "status", server: "alpha", state: "running" }));

    await waitFor(() => browserMsgs.length >= 3, 4000);

    const types = browserMsgs.map((m) => (m as { type: string }).type);
    if (!types.includes("console")) throw new Error(`no console msg: ${JSON.stringify(types)}`);
    if (!types.includes("status")) throw new Error(`no status msg: ${JSON.stringify(types)}`);

    const consoleMsg = browserMsgs.find((m) => (m as { type: string }).type === "console") as {
      lines: string[];
    };
    if (consoleMsg.lines[0] !== "[12:00] hello world") {
      throw new Error(`bad lines: ${JSON.stringify(consoleMsg.lines)}`);
    }

    browser.close();
    agent.close();
  });

  await step("browser command reaches agent", async () => {
    const received: unknown[] = [];
    const agent = new WebSocket(`${base}/agent/socket?token=test-agent-token-abc1234567`);
    await once(agent, "open");
    agent.onmessage = (e) => received.push(JSON.parse(String(e.data)));
    agent.send(JSON.stringify({ type: "hello", agentId: "agent-test", servers: ["beta"] }));
    // Wait for the panel to register the servers before sending a command.
    await new Promise((r) => setTimeout(r, 250));

    const browser = new WebSocket(`${base}/ws`, { headers: { cookie } } as never);
    await once(browser, "open");
    await waitFor(() => true);

    browser.send(JSON.stringify({ type: "command", server: "beta", command: "say hi" }));
    await waitFor(() => received.length > 0, 4000);

    const cmd = received[0] as { type: string; server: string; command: string };
    if (cmd.type !== "command" || cmd.server !== "beta" || cmd.command !== "say hi") {
      throw new Error(`bad command relay: ${JSON.stringify(cmd)}`);
    }

    browser.close();
    agent.close();
  });

  await step("command to unknown server errors back", async () => {
    const browser = new WebSocket(`${base}/ws`, { headers: { cookie } } as never);
    await once(browser, "open");
    const msgs: unknown[] = [];
    browser.onmessage = (e) => msgs.push(JSON.parse(String(e.data)));

    browser.send(JSON.stringify({ type: "command", server: "nope", command: "list" }));
    await waitFor(() => msgs.length > 0, 4000);
    const err = msgs.find((m) => (m as { type: string }).type === "error");
    if (!err) throw new Error(`expected error, got ${JSON.stringify(msgs)}`);
    browser.close();
  });

  await step("healthz reports state", async () => {
    const res = await fetch(`http://127.0.0.1:${PORT}/healthz`);
    const body = (await res.json()) as { ok: boolean };
    if (!body.ok) throw new Error(`bad health: ${JSON.stringify(body)}`);
  });

  await app.close();
  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

interface BrowserLike {
  readyState: number;
  addEventListener(event: string, cb: () => void): void;
}

function once(socket: BrowserLike, event: string): Promise<void> {
  if (socket.readyState === 1) return Promise.resolve();
  return new Promise((resolve) => socket.addEventListener(event, () => resolve()));
}

async function waitFor(pred: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!pred()) {
    if (Date.now() > deadline) return;
    await new Promise((r) => setTimeout(r, 20));
  }
}

main();
