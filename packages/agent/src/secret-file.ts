/**
 * Writing files that hold secrets.
 *
 * A file created by `writeFile` gets the process umask (often 0644), which
 * leaves argon2 hashes and RCON passwords readable by every local user. These
 * helpers create the file with 0600 and re-assert the mode afterwards, because
 * `rename` will happily move a permissive temp file into place.
 */
import { open, rename, writeFile } from "node:fs/promises";

/** Mode for anything containing credentials. */
export const SECRET_MODE = 0o600;

/** Atomic write of a secret file: temp file at 0600, then rename. */
export async function writeSecretFile(path: string, contents: string): Promise<void> {
  const temp = `${path}.tmp`;
  // `mode` only applies when the file is created; a stale temp file would keep
  // its old mode, so remove and recreate it.
  await writeFile(temp, contents, { encoding: "utf8", mode: SECRET_MODE });
  // Enforce the mode even if the temp file already existed.
  const handle = await open(temp, "r+");
  try {
    await handle.chmod(SECRET_MODE);
  } finally {
    await handle.close();
  }
  await rename(temp, path);
}

/** Tighten an existing secret file that may predate this restriction. */
export async function enforceSecretMode(path: string): Promise<void> {
  const handle = await open(path, "r+");
  try {
    await handle.chmod(SECRET_MODE);
  } finally {
    await handle.close();
  }
}
