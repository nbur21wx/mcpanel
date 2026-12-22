import Dockerode from "dockerode";
import { loadConfig } from "./config.js";
import { DockerManager } from "./docker.js";
import { createLogger } from "./log.js";

/**
 * Smoke test against a live Docker daemon: create -> inspect -> remove.
 * Builds containers with alpine instead of the Minecraft image so it runs in
 * seconds, but exercises the same DockerManager code paths.
 */
const TEST_IMAGE = "alpine:3.20";

/** Ensure the image is present; dockerode's pull stream resolves early. */
async function pullImage(raw: Dockerode, image: string): Promise<void> {
  const [name, tag = "latest"] = image.split(":");
  try {
    await raw.getImage(image).inspect();
    return;
  } catch {
    // not present, fall through to pull
  }
  const stream = await raw.pull(name as string, tag);
  await new Promise<void>((resolve, reject) => {
    raw.modem.followProgress(stream, (err: Error | null) =>
      err ? reject(err) : resolve(),
    );
  });
  await raw.getImage(image).inspect();
}

async function main(): Promise<void> {
  const config = loadConfig({
    ...process.env,
    PANEL_URL: "http://localhost:9999",
    TOKEN: "smoke-test-token-000000",
  });
  const log = createLogger({ ...config, logLevel: "warn" });
  const docker = new DockerManager(config, log);
  const raw = new Dockerode({ socketPath: config.dockerSocket });

  const id = "smoke";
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

  console.log("docker smoke test");
  await step("pull test image", async () => {
    await pullImage(raw, TEST_IMAGE);
  });

  await step("clean leftover", async () => {
    await docker.remove(id).catch(() => undefined);
  });

  await step("ensure network", async () => {
    await docker.ensureNetwork();
  });

  await step("create container", async () => {
    await raw.createContainer({
      name: `${config.containerPrefix}${id}`,
      Image: TEST_IMAGE,
      Cmd: ["sleep", "60"],
      Labels: { "mcpanel.server": id, "mcpanel.managed": "true" },
      HostConfig: { Memory: 64 * 1024 * 1024, NanoCpus: 500_000_000 },
    });
  });

  await step("status is stopped after create", async () => {
    const s = await docker.status(id);
    if (s.state !== "stopped") throw new Error(`expected stopped, got ${s.state}`);
  });

  await step("listManaged finds it", async () => {
    const ids = await docker.listManaged();
    if (!ids.includes(id)) throw new Error(`missing from ${JSON.stringify(ids)}`);
  });

  await step("start container", async () => {
    await docker.start(id);
    await new Promise((r) => setTimeout(r, 500));
    const s = await docker.status(id);
    if (s.state !== "running") throw new Error(`expected running, got ${s.state}`);
  });

  await step("restart container", async () => {
    await docker.restart(id);
    const s = await docker.status(id);
    if (s.state !== "running") throw new Error(`expected running after restart, got ${s.state}`);
  });

  await step("stop container", async () => {
    await docker.stop(id);
    const s = await docker.status(id);
    if (s.state !== "stopped") throw new Error(`expected stopped, got ${s.state}`);
  });

  await step("rejects path-traversal id", async () => {
    let threw = false;
    try {
      await docker.status("../../etc");
    } catch {
      threw = true;
    }
    if (!threw) throw new Error("traversal id was accepted");
  });

  await step("remove container", async () => {
    await docker.remove(id);
  });

  await step("status is missing after remove", async () => {
    const s = await docker.status(id);
    if (s.state !== "missing") throw new Error(`expected missing, got ${s.state}`);
  });

  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
