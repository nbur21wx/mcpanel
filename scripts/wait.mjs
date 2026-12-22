/**
 * Waits for a TCP port to accept connections, so the agent is not started
 * before the panel is listening (which logs a scary ECONNREFUSED).
 */
import { connect } from "node:net";

function probe(port, host, timeoutMs = 500) {
  return new Promise((resolve) => {
    const socket = connect({ port, host });
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/** Resolve true once the port is open, false after the deadline. */
export async function waitForPort(port, host = "127.0.0.1", timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await probe(port, host)) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}
