import { parsePlayerList, parseTps } from "./rcon.js";

/** Verifies RCON reply parsing against real Minecraft output formats. */
function main(): number {
  let failures = 0;
  const check = (label: string, actual: unknown, expected: unknown) => {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a === e) {
      console.log(`  ok    ${label}`);
    } else {
      failures++;
      console.log(`  FAIL  ${label}: got ${a}, want ${e}`);
    }
  };

  console.log("rcon parsing test");

  check(
    "player list with players",
    parsePlayerList("There are 3 of a max of 20 players online: alice, bob, carol"),
    { online: 3, max: 20, players: ["alice", "bob", "carol"] },
  );

  check(
    "player list empty",
    parsePlayerList("There are 0 of a max of 20 players online: "),
    { online: 0, max: 20, players: [] },
  );

  check(
    "player list before 1.3 has no maximum",
    parsePlayerList("Connected players: Steve, Alex"),
    { online: 2, max: 0, players: ["Steve", "Alex"] },
  );

  check(
    "player list strips colour codes from names",
    parsePlayerList("There are 1 of a max of 10 players online: §aSteve"),
    { online: 1, max: 10, players: ["Steve"] },
  );

  check(
    "garbage player reply",
    parsePlayerList("Unknown command"),
    { online: 0, max: 0, players: [] },
  );

  check(
    "paper tps reply",
    parseTps("TPS from last 1m, 5m, 15m: 20.0, 19.98, 19.95"),
    [20, 19.98, 19.95],
  );

  check("vanilla tps reply (no number)", parseTps("Unknown command"), []);
  check("single tps value", parseTps("TPS from last 1m, 5m, 15m: 19.5, *, *"), [19.5]);

  // Captured verbatim from a live Paper 1.21.4 server.
  check(
    "real paper tps with color codes",
    parseTps("§6TPS from last 1m, 5m, 15m: §a20.0§r, §a20.0§r, §a20.0"),
    [20, 20, 20],
  );
  check(
    "real paper list with trailing colon",
    parsePlayerList("There are 0 of a max of 20 players online:"),
    { online: 0, max: 20, players: [] },
  );

  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  return failures;
}

process.exit(main() === 0 ? 0 : 1);
