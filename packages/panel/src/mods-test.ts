import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileStore } from "../../agent/src/files.js";
import { createLogger } from "../../agent/src/log.js";
import {
  installDirFor,
  loaderFor,
  parseSearch,
  parseVersions,
  projectVersions,
  safeFilename,
  searchMods,
} from "./modrinth.js";

const FAKE_PORT = 18109;
const JAR = "PK\u0003\u0004fake-jar-contents";
const FILENAME = "coolmod-1.2.3.jar";

/** Pure parsing checks: no network, no filesystem. */
function parsingTests(): number {
  let failures = 0;
  const check = (label: string, actual: unknown, expected: unknown) => {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a === e) console.log(`  ok    ${label}`);
    else { failures++; console.log(`  FAIL  ${label}: got ${a}, want ${e}`); }
  };

  console.log("modrinth parsing test");

  check("fabric maps to fabric loader", loaderFor("FABRIC"), "fabric");
  check("paper has no modrinth loader", loaderFor("PAPER"), null);
  check("vanilla has no modrinth loader", loaderFor("VANILLA"), null);
  check("paper installs to plugins", installDirFor("PAPER"), "plugins");
  check("vanilla installs to plugins", installDirFor("VANILLA"), "plugins");
  check("fabric installs to mods", installDirFor("FABRIC"), "mods");
  check("forge installs to mods", installDirFor("FORGE"), "mods");

  check("parses a search hit", parseSearch({
    hits: [{
      slug: "sodium", title: "Sodium", description: "fast", author: "jelly",
      downloads: 100, project_type: "mod", categories: ["fabric", "optimization"],
    }],
  }), [{
    slug: "sodium", title: "Sodium", description: "fast", author: "jelly",
    downloads: 100, projectType: "mod", categories: ["fabric", "optimization"],
  }]);

  check("ignores hits without a slug", parseSearch({ hits: [{ title: "x" }] }), []);
  check("tolerates a malformed body", parseSearch("nonsense"), []);
  check("tolerates a missing hits array", parseSearch({}), []);

  check("picks the primary file", parseVersions([{
    id: "v1", name: "v1", version_number: "1.2.3",
    game_versions: ["1.21.4"], loaders: ["fabric"],
    files: [
      { url: "https://x/a.jar", filename: "a.jar", size: 1, primary: false },
      { url: "https://x/b.jar", filename: "b.jar", size: 2, primary: true },
    ],
  }])[0]?.file?.filename, "b.jar");

  check("falls back to the first file", parseVersions([{
    id: "v1", name: "v1", version_number: "1.2.3",
    game_versions: [], loaders: [],
    files: [{ url: "https://x/a.jar", filename: "a.jar", size: 1 }],
  }])[0]?.file?.filename, "a.jar");

  check("version without files yields null", parseVersions([{
    id: "v1", name: "v1", version_number: "1", game_versions: [], loaders: [], files: [],
  }])[0]?.file, null);

  // Filenames arrive from a remote API, so traversal must be refused.
  check("accepts a normal jar", safeFilename(FILENAME), FILENAME);
  check("rejects traversal", safeFilename("../../evil.jar"), null);
  check("rejects a nested path", safeFilename("sub/evil.jar"), null);
  check("rejects a backslash path", safeFilename("sub\\evil.jar"), null);
  check("rejects a dotfile", safeFilename(".hidden.jar"), null);
  check("rejects a non-archive", safeFilename("evil.sh"), null);
  check("rejects a null byte", safeFilename("ok\u0000.jar"), null);
  check("rejects a shell-ish name", safeFilename("mod;rm -rf .jar"), null);

  return failures;
}

/** Exercises the HTTP wrappers against a local fake Modrinth. */
async function httpTests(failures: { count: number }): Promise<void> {
  const fake = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.url?.startsWith("/v2/search")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        hits: [{
          slug: "sodium", title: "Sodium", description: "fast", author: "jelly",
          downloads: 5, project_type: "mod", categories: ["fabric"],
        }],
      }));
      return;
    }
    if (req.url?.startsWith("/v2/project/")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([{
        id: "v1", name: "v1", version_number: "1.2.3",
        game_versions: ["1.21.4"], loaders: ["fabric"],
        files: [{ url: `http://127.0.0.1:${FAKE_PORT}/x/${FILENAME}`, filename: FILENAME, size: 1, primary: true }],
      }]));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => fake.listen(FAKE_PORT, "127.0.0.1", () => r()));

  const step = async (label: string, fn: () => Promise<void>) => {
    try { await fn(); console.log(`  ok    ${label}`); }
    catch (err) {
      failures.count++;
      console.log(`  FAIL  ${label}: ${err instanceof Error ? err.message : err}`);
    }
  };

  // Redirect the client at the fake by swapping fetch.
  const localFetch: typeof fetch = (input, init) => {
    const url = String(input).replace("https://api.modrinth.com", `http://127.0.0.1:${FAKE_PORT}`);
    return fetch(url, init);
  };

  await step("searchMods queries the API and parses results", async () => {
    const results = await searchMods({
      query: "sodium", projectType: "mod", loader: "fabric", gameVersion: "1.21.4",
      fetchImpl: localFetch,
    });
    if (results.length !== 1) throw new Error(`${results.length}`);
    if (results[0]?.title !== "Sodium") throw new Error(results[0]?.title);
  });

  await step("projectVersions returns the primary file", async () => {
    const versions = await projectVersions({
      slug: "sodium", loader: "fabric", gameVersion: "1.21.4", fetchImpl: localFetch,
    });
    if (versions[0]?.file?.filename !== FILENAME) {
      throw new Error(JSON.stringify(versions[0]?.file));
    }
  });

  await step("a non-OK API response surfaces an error", async () => {
    let threw = false;
    try {
      await searchMods({ query: "x", projectType: "mod", fetchImpl: async () => new Response("nope", { status: 500 }) });
    } catch { threw = true; }
    if (!threw) throw new Error("no error for a 500");
  });

  fake.close();
}

/** The download must land in mods/ or plugins/ via FileStore. */
async function installTests(failures: { count: number }): Promise<void> {
  const dataRoot = await mkdtemp(join(tmpdir(), "mcpanel-modsdata-"));
  const store = new FileStore(dataRoot);
  const logger = createLogger({
    panelUrl: "http://x", token: "0123456789abcdef0", dockerSocket: "",
    containerPrefix: "mc-", dataRoot, network: "x", logLevel: "error",
  });
  void logger;

  const jarServer = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/java-archive" });
    res.end(JAR);
  });
  await new Promise<void>((r) => jarServer.listen(FAKE_PORT + 1, "127.0.0.1", () => r()));

  const step = async (label: string, fn: () => Promise<void>) => {
    try { await fn(); console.log(`  ok    ${label}`); }
    catch (err) {
      failures.count++;
      console.log(`  FAIL  ${label}: ${err instanceof Error ? err.message : err}`);
    }
  };

  const download = async (url: string) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`download ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  };

  await step("mod jar lands in mods/", async () => {
    const dir = installDirFor("FABRIC");
    if (dir !== "mods") throw new Error(dir);
    const bytes = await download(`http://127.0.0.1:${FAKE_PORT + 1}/x/${FILENAME}`);
    await store.writeBytes("srv", `${dir}/${FILENAME}`, bytes);
    const written = await readFile(join(dataRoot, "srv", "mods", FILENAME), "utf8");
    if (written !== JAR) throw new Error("content mismatch");
  });

  await step("plugin jar lands in plugins/", async () => {
    const dir = installDirFor("PAPER");
    if (dir !== "plugins") throw new Error(dir);
    const bytes = await download(`http://127.0.0.1:${FAKE_PORT + 1}/x/${FILENAME}`);
    await store.writeBytes("srv", `${dir}/${FILENAME}`, bytes);
    const written = await readFile(join(dataRoot, "srv", "plugins", FILENAME), "utf8");
    if (written !== JAR) throw new Error("content mismatch");
  });

  await step("install refuses a path escaping the server dir", async () => {
    let threw = false;
    try {
      await store.writeBytes("srv", `../escape/${FILENAME}`, new Uint8Array([1]));
    } catch { threw = true; }
    if (!threw) throw new Error("escape was allowed");
  });

  jarServer.close();
  await rm(dataRoot, { recursive: true, force: true });
}

async function main() {
  const failures = { count: parsingTests() };
  await httpTests(failures);
  await installTests(failures);
  console.log(failures.count === 0 ? "\nall passed" : `\n${failures.count} failed`);
  process.exit(failures.count === 0 ? 0 : 1);
}

main();
