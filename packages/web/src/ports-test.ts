import { nextFreePort } from "../../web/src/CreateServer.js";

/** Port suggestion must never collide with an existing server. */
function main() {
  let failures = 0;
  const check = (label: string, actual: unknown, expected: unknown) => {
    if (actual === expected) console.log(`  ok    ${label}`);
    else {
      failures++;
      console.log(`  FAIL  ${label}: got ${actual}, want ${expected}`);
    }
  };

  console.log("port suggestion test");

  check("empty list uses the default port", nextFreePort([]), 25565);
  check("skips a taken port", nextFreePort([25565]), 25566);
  check("skips several taken ports", nextFreePort([25565, 25566, 25567]), 25568);
  check("ignores unrelated ports", nextFreePort([1234, 40000]), 25565);
  check("fills a gap", nextFreePort([25565, 25567]), 25566);
  check("handles an unsorted list", nextFreePort([25567, 25565, 25566]), 25568);
  check("does not run past the port range", nextFreePort([25565]), 25566);

  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
