import { advance, isDue, makeSchedule, parseSchedule } from "./schedules.js";

/** Unit tests for schedule timing logic. */
function main() {
  let failures = 0;
  const check = (label: string, actual: unknown, expected: unknown) => {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a === e) console.log(`  ok    ${label}`);
    else { failures++; console.log(`  FAIL  ${label}: got ${a}, want ${e}`); }
  };

  console.log("schedule timing test");
  const NOW = 1_700_000_000_000;

  check("rejects a too-short interval", (() => {
    try { makeSchedule({ serverId: "s", action: "backup", everyMinutes: 1 }, NOW); return "accepted"; }
    catch (e) { return (e as Error).message.slice(0, 18); }
  })(), "everyMinutes must ");

  check("rejects an unknown action", (() => {
    try {
      makeSchedule({ serverId: "s", action: "explode" as never, everyMinutes: 60 }, NOW);
      return "accepted";
    } catch { return "rejected"; }
  })(), "rejected");

  const sched = makeSchedule({ serverId: "s", action: "backup", everyMinutes: 60 }, NOW);
  check("first run is one interval out", sched.nextRun, NOW + 60 * 60_000);
  check("starts enabled", sched.enabled, true);
  check("never run yet", sched.lastRun, 0);

  check("not due before nextRun", isDue(sched, NOW), false);
  check("due exactly at nextRun", isDue(sched, sched.nextRun), true);
  check("due after nextRun", isDue(sched, sched.nextRun + 1), true);

  check("disabled schedule never fires", isDue({ ...sched, enabled: false }, sched.nextRun + 999), false);

  const fired = advance(sched, sched.nextRun);
  check("advance records lastRun", fired.lastRun, sched.nextRun);
  check("advance moves nextRun a full interval", fired.nextRun, sched.nextRun + 60 * 60_000);
  check("advanced schedule is not due immediately", isDue(fired, sched.nextRun), false);

  // A panel down for a day must not fire a backlog of 24 runs.
  const stale = { ...sched, nextRun: NOW - 24 * 60 * 60_000 };
  const caughtUp = advance(stale, NOW);
  check("long downtime does not replay a backlog", caughtUp.nextRun > NOW, true);
  check("catch-up does not fire again", isDue(caughtUp, NOW), false);

  check("parses a stored schedule", parseSchedule({
    id: "abc", serverId: "s", action: "restart", everyMinutes: 30,
    lastRun: 1, nextRun: 2, enabled: true, createdAt: "x",
  })?.action, "restart");

  check("rejects a schedule without an id", parseSchedule({
    serverId: "s", action: "backup", everyMinutes: 30,
  }), null);

  check("rejects a bad action", parseSchedule({
    id: "a", serverId: "s", action: "explode", everyMinutes: 30,
  }), null);

  check("rejects a too-short stored interval", parseSchedule({
    id: "a", serverId: "s", action: "backup", everyMinutes: 1,
  }), null);

  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
