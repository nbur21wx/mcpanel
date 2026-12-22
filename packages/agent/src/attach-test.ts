/**
 * Regression: the panel's containers have no TTY, so the console needs an open
 * stdin and Docker's frame headers stripped. Needs Docker (alpine:3.20).
 */
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Dockerode from "dockerode";
import { loadConfig } from "./config.js";
import { DockerManager } from "./docker.js";
import { createLogger } from "./log.js";

const id = "attach-check";
const config = loadConfig({
  MCPANEL_DATA_ROOT: await mkdtemp(join(tmpdir(), "mcpanel-data-")),
  MCPANEL_PANEL_URL: "http://127.0.0.1:1",
  MCPANEL_TOKEN: "unused-token-000000",
  MCPANEL_LOG_LEVEL: "error",
});
const docker = new DockerManager(config, createLogger(config));
const raw = new Dockerode({ socketPath: config.dockerSocket });

let failures = 0;
const check = (label: string, ok: boolean, detail = "") => {
  if (!ok) failures++;
  console.log(ok ? `  ok    ${label}` : `  FAIL  ${label}: ${detail}`);
};

console.log("console attach test");

// What create() asks Docker for, captured without booting a real server.
let requested: Dockerode.ContainerCreateOptions | undefined;
const internal = (docker as unknown as { docker: Dockerode }).docker;
const createContainer = internal.createContainer.bind(internal);
internal.createContainer = (async (options: Dockerode.ContainerCreateOptions) => {
  requested = options;
}) as unknown as Dockerode["createContainer"];
docker.ensureImage = async () => undefined;
docker.ensureNetwork = async () => undefined;
await docker.create({
  id, type: "PAPER", version: "1.21.4", memoryMb: 1024, cpus: 1,
  port: 25598, rconPort: 35598, rconPassword: "unused",
});
internal.createContainer = createContainer;
check("server containers are created with stdin open", requested?.OpenStdin === true);

await docker.remove(id).catch(() => undefined);
await (await raw.createContainer({
  name: `${config.containerPrefix}${id}`,
  Image: "alpine:3.20",
  Cmd: ["cat"],
  OpenStdin: true,
  Tty: false,
})).start();
try {
  const stream = await docker.attach(id);
  let output = "";
  stream.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
  stream.write("say hello\n");
  await new Promise((resolve) => setTimeout(resolve, 1500));
  check("input comes back exactly, without frame headers", output === "say hello\n", JSON.stringify(output));
  stream.destroy();
} finally {
  await docker.remove(id).catch(() => undefined);
}

console.log(failures === 0 ? "all passed" : `${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
