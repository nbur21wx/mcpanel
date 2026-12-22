/** Deleted servers must leave open browsers; other agents' servers must not. */
import type { WebSocket } from "ws";
import { Hub } from "./hub.js";

let failures = 0;
const check = (label: string, actual: unknown, expected: unknown) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(ok ? `  ok    ${label}` : `  FAIL  ${label}: ${JSON.stringify(actual)}`);
};
const socket = (inbox: Array<{ type: string; server?: string }>) =>
  ({ readyState: 1, send: (raw: string) => inbox.push(JSON.parse(raw)) }) as unknown as WebSocket;

console.log("server removal test");
const hub = new Hub();
const seen: Array<{ type: string; server?: string }> = [];
hub.addAgent("a", socket([]));
hub.addAgent("b", socket([]));
hub.addBrowser(socket(seen));
hub.registerServers("a", ["one", "two"]);
hub.registerServers("b", ["other"]);
hub.fromAgent("a", { type: "status", server: "one", state: "stopped" });
hub.fromAgent("a", { type: "status", server: "two", state: "stopped" });
seen.length = 0;

hub.registerServers("a", ["two"]);
check("browser is told about the deleted server only", seen, [{ type: "removed", server: "one" }]);

seen.length = 0;
hub.fromAgent("a", { type: "status", server: "one", state: "missing" });
check("a late 'missing' status does not bring it back", seen, []);

const fresh: Array<{ type: string; server?: string }> = [];
hub.addBrowser(socket(fresh));
check("new browsers do not see it", fresh.map((m) => m.server), ["two"]);

console.log(failures === 0 ? "all passed" : `${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
