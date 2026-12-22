#!/usr/bin/env node
/**
 * Offline password reset. Run this on the panel host when nobody can sign in.
 *
 *   pnpm --filter @mcpanel/panel reset-password <username> [new-password]
 *
 * With no password argument, a random one is generated and printed. Either way
 * the account is written back to the user store, so a forgotten password never
 * requires deleting the whole store.
 */
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import argon2 from "argon2";
import pino from "pino";
import { UserStore } from "./users.js";

const log = pino({ level: "error" });

function usage(): never {
  console.error("usage: reset-password <username> [new-password]");
  console.error("");
  console.error("  Reads $MCPANEL_STATE_DIR (default ./state) for users.json.");
  process.exit(2);
}

async function main(): Promise<void> {
  const [, , username, explicit] = process.argv;
  if (!username) usage();

  const stateDir = process.env.MCPANEL_STATE_DIR ?? process.env.STATE_DIR ?? "./state";
  const path = join(stateDir, "users.json");

  const users = new UserStore(path, log as never);
  await users.load();

  if (users.count() === 0) {
    console.error(`no users found in ${path}`);
    console.error("start the panel once with MCPANEL_ADMIN_PASSWORD to bootstrap one.");
    process.exit(1);
  }

  const user = users.findByUsername(username);
  if (!user) {
    console.error(`no such user: ${username}`);
    console.error(`known users: ${users.list().map((u) => u.username).join(", ")}`);
    process.exit(1);
  }

  const password = explicit ?? randomBytes(12).toString("base64url");
  if (password.length < 8) {
    console.error("password must be at least 8 characters");
    process.exit(1);
  }

  await users.setPassword(user.id, password);

  // Verify the new hash actually works before telling the user it does.
  const check = await argon2.verify(users.get(user.id)?.passwordHash ?? "", password);
  if (!check) {
    console.error("reset failed: new password does not verify");
    process.exit(1);
  }

  console.log(`password reset for ${user.username}`);
  if (!explicit) {
    console.log(`new password: ${password}`);
    console.log("save this now; it will not be shown again.");
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
