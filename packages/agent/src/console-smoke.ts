import Dockerode from "dockerode";
import { loadConfig } from "./config.js";
import { DockerManager } from "./docker.js";
import { createLogger } from "./log.js";
import { RingBuffer } from "./ring.js";

/**
 * Proves the console plumbing: attach a container's stdout, capture lines,
 * and write a command to stdin. Uses alpine `sh` so it needs no Minecraft server.
 */
const TEST_IMAGE = "alpine:3.20";

async function main(): Promise<void> {
  const config = loadConfig({
    ...process.env,
    PANEL_URL: "http://localhost:9999",
    TOKEN: "smoke-test-token-000000",
  });
  const docker = new DockerManager(config, createLogger({ ...config, logLevel: "warn" }));
  const raw = new Dockerode({ socketPath: config.dockerSocket });
  const id = "consoletest";
  const name = `${config.containerPrefix}${id}`;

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

  console.log("console relay test");

  await docker.remove(id).catch(() => undefined);

  await step("create long-running container", async () => {
    await raw.createContainer({
      name,
      Image: TEST_IMAGE,
      Cmd: ["sh"],
      OpenStdin: true,
      StdinOnce: false,
      Tty: true,
      Labels: { "mcpanel.server": id, "mcpanel.managed": "true" },
    });
  });

  await step("start container", async () => {
    await docker.start(id);
  });

  await step("attach and receive output from a written command", async () => {
    const stream = await docker.attach(id);
    const ring = new RingBuffer(50);
    let sawMarker = false;

    stream.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString("utf8").split(/\r?\n/)) {
        const clean = line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").trim();
        if (!clean) continue;
        ring.push(clean);
        if (clean.includes("PANEL_MARKER_OK")) sawMarker = true;
      }
    });

    // Give attach a beat to establish before writing.
    await new Promise((r) => setTimeout(r, 300));
    stream.write("echo PANEL_MARKER_OK\n");

    const deadline = Date.now() + 5000;
    while (!sawMarker && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }

    stream.destroy();
    if (!sawMarker) {
      throw new Error(`marker never arrived; got ${JSON.stringify(ring.snapshot())}`);
    }
  });

  await step("ring buffer caps at capacity", async () => {
    const ring = new RingBuffer(3);
    for (const l of ["a", "b", "c", "d", "e"]) ring.push(l);
    const snap = ring.snapshot();
    if (snap.length !== 3 || snap.join(",") !== "c,d,e") {
      throw new Error(`unexpected ${JSON.stringify(snap)}`);
    }
  });

  await step("cleanup", async () => {
    await docker.remove(id);
  });

  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
