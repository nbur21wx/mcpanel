import { LoginThrottle } from "./throttle.js";

/** Unit tests for the login throttle's windows and lockout escalation. */
function main() {
  let failures = 0;
  const check = (label: string, actual: unknown, expected: unknown) => {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a === e) console.log(`  ok    ${label}`);
    else {
      failures++;
      console.log(`  FAIL  ${label}: got ${a}, want ${e}`);
    }
  };

  console.log("login throttle test");

  const fresh = () =>
    new LoginThrottle({ maxFailures: 3, windowMs: 60_000, baseLockoutMs: 1000, maxLockoutMs: 8000 });

  {
    const t = fresh();
    check("starts allowed", t.check("1.1.1.1", "admin").allowed, true);
    t.recordFailure("1.1.1.1", "admin");
    t.recordFailure("1.1.1.1", "admin");
    check("allowed below threshold", t.check("1.1.1.1", "admin").allowed, true);
    t.recordFailure("1.1.1.1", "admin");
    check("blocked at threshold", t.check("1.1.1.1", "admin").allowed, false);
  }

  {
    const t = fresh();
    for (let i = 0; i < 3; i++) t.recordFailure("1.1.1.1", "admin");
    const verdict = t.check("1.1.1.1", "admin");
    check("lockout reports retry-after seconds", verdict.retryAfterSec > 0, true);
  }

  {
    const t = fresh();
    t.recordFailure("1.1.1.1", "admin");
    check("another ip is unaffected", t.check("2.2.2.2", "admin").allowed, true);
  }

  {
    const t = fresh();
    // Grinding many usernames from one IP still trips the IP key.
    for (let i = 0; i < 3; i++) t.recordFailure("1.1.1.1", `user${i}`);
    check("ip key blocks across usernames", t.check("1.1.1.1", "freshuser").allowed, false);
  }

  {
    const t = fresh();
    // Grinding one account from many IPs trips the username key.
    for (let i = 0; i < 3; i++) t.recordFailure(`10.0.0.${i}`, "admin");
    check("username key blocks across ips", t.check("10.0.0.99", "admin").allowed, false);
  }

  {
    const t = fresh();
    check("username key is case-insensitive", (() => {
      for (let i = 0; i < 3; i++) t.recordFailure("1.1.1.1", "Admin");
      return t.check("9.9.9.9", "admin").allowed;
    })(), false);
  }

  {
    const t = fresh();
    for (let i = 0; i < 3; i++) t.recordFailure("1.1.1.1", "admin");
    t.recordSuccess("1.1.1.1", "admin");
    check("success clears the lockout", t.check("1.1.1.1", "admin").allowed, true);
    check("success clears stored entries", t.size(), 0);
  }

  {
    const t = new LoginThrottle({
      maxFailures: 1, windowMs: 60_000, baseLockoutMs: 1000, maxLockoutMs: 8000,
    });
    t.recordFailure("1.1.1.1", "admin");
    const first = t.check("1.1.1.1", "admin").retryAfterSec;
    t.recordFailure("1.1.1.1", "admin");
    const second = t.check("1.1.1.1", "admin").retryAfterSec;
    check("lockout escalates on further failures", second >= first, true);
  }

  {
    // Expiry: a tiny window should let attempts through again.
    const t = new LoginThrottle({
      maxFailures: 2, windowMs: 40, baseLockoutMs: 40, maxLockoutMs: 80,
    });
    t.recordFailure("1.1.1.1", "admin");
    t.recordFailure("1.1.1.1", "admin");
    check("blocked while locked", t.check("1.1.1.1", "admin").allowed, false);
    const until = Date.now() + 120;
    while (Date.now() < until) { /* spin briefly */ }
    check("allowed after lockout expires", t.check("1.1.1.1", "admin").allowed, true);
  }

  {
    const t = fresh();
    for (let i = 0; i < 3; i++) t.recordFailure("1.1.1.1", "admin");
    t.prune();
    check("prune keeps an active lockout", t.size() > 0, true);
  }

  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
