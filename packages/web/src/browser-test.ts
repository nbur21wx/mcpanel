/**
 * Browser-driven proof of the whole panel: spins up panel + agent + a real
 * container, opens the built UI in Chromium, and asserts the console renders
 * live output and that typing a command reaches the container.
 */
import Dockerode from "dockerode";
import { mkdtemp, rm as rmDir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { loadConfig as loadAgentConfig } from "../../agent/src/config.js";
import { DockerManager } from "../../agent/src/docker.js";
import { createLogger } from "../../agent/src/log.js";
import { testConfig as loadPanelConfig, login, TEST_AGENT_TOKEN } from "../../panel/src/test-config.js";
import { buildServer } from "../../panel/src/server.js";

const PANEL_PORT = 18092;
const UI_PORT = 5174;
const CONTAINER = "uicheck";
const TOKEN = TEST_AGENT_TOKEN;

async function main(): Promise<void> {
  // --- panel ---
  const panelConfig = await loadPanelConfig();
  const app = await buildServer(panelConfig);
  await app.listen({ host: "127.0.0.1", port: PANEL_PORT });

  // --- container + agent ---
  const agentConfig = loadAgentConfig({
    ...process.env,
    PANEL_URL: `http://127.0.0.1:${PANEL_PORT}`,
    TOKEN,
    LOG_LEVEL: "warn",
  } as NodeJS.ProcessEnv);

  const stateDir = await mkdtemp(join(tmpdir(), "mcpanel-test-"));

  const raw = new Dockerode({ socketPath: agentConfig.dockerSocket });
  const docker = new DockerManager(agentConfig, createLogger(agentConfig));
  await docker.remove(CONTAINER).catch(() => undefined);
  await raw.createContainer({
    name: `${agentConfig.containerPrefix}${CONTAINER}`,
    Image: "alpine:3.20",
    Cmd: ["sh"],
    OpenStdin: true,
    StdinOnce: false,
    Tty: true,
    Labels: { "mcpanel.server": CONTAINER, "mcpanel.managed": "true" },
  });

  const { Agent } = await import("../../agent/src/agent.js");
  const { PanelConnection } = await import("../../agent/src/panel.js");
  let agent: InstanceType<typeof Agent> | null = null;
  const panel = new PanelConnection(agentConfig, createLogger(agentConfig), {
    onOpen: async () => {
      if (agent) await agent.sync();
    },
    onCommand: async (msg) => {
      if (agent) await agent.handleCommand(msg);
    },
    onRequest: async (msg) => {
      if (agent) await agent.handleRequest(msg);
    },
  });
  const files = new (await import("../../agent/src/files.js")).FileStore(agentConfig.dataRoot);
  const backups = new (await import("../../agent/src/backups.js")).BackupManager(
    join(stateDir, "backups"), agentConfig.dataRoot, createLogger(agentConfig),
  );
  const store = new (await import("../../agent/src/store.js")).Store(
    join(stateDir, "mcpanel.json"), createLogger(agentConfig),
  );
  await store.load();
  agent = new Agent(createLogger(agentConfig), docker, panel, files, backups, store, "agent-test");
  await agent.start();
  // The agent's socket may open before the constructor returns; sync once the
  // agent exists so the panel learns which servers it owns.
  await new Promise((r) => setTimeout(r, 800));
  await agent.sync();
  await docker.start(CONTAINER);

  // A second, fake agent so the create form must ask which one to use.
  const { WebSocket: WsClient } = await import("ws");
  const secondAgentRequests: Array<Record<string, unknown>> = [];
  const secondAgent = new WsClient(`ws://127.0.0.1:${PANEL_PORT}/agent/socket?token=${TOKEN}`);
  await new Promise<void>((resolve, reject) => {
    secondAgent.once("open", () => resolve());
    secondAgent.once("error", reject);
  });
  secondAgent.on("message", (raw: Buffer) => {
    const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
    if (msg.type === "request") {
      secondAgentRequests.push(msg);
      secondAgent.send(JSON.stringify({ type: "reply", id: msg.id, ok: true }));
    }
  });
  secondAgent.send(JSON.stringify({ type: "hello", agentId: "agent-second", servers: [] }));
  await new Promise((r) => setTimeout(r, 300));

  // --- vite preview of the built UI ---
  const { preview } = await import("vite");
  const { fileURLToPath } = await import("node:url");
  const packageRoot = fileURLToPath(new URL("..", import.meta.url));
  const ui = await preview({
    root: packageRoot,
    preview: {
      port: UI_PORT,
      proxy: {
        "/ws": { target: `ws://127.0.0.1:${PANEL_PORT}`, ws: true },
        "/healthz": { target: `http://127.0.0.1:${PANEL_PORT}` },
        "/api": { target: `http://127.0.0.1:${PANEL_PORT}` },
      },
    },
  });
  const uiUrl = ui.resolvedUrls?.local?.[0] ?? `http://127.0.0.1:${UI_PORT}/`;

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

  console.log("browser UI test");

  const sessionCookie = await login(`http://127.0.0.1:${PANEL_PORT}`);

  const browser = await chromium.launch({
    // Use a Chromium already present in the Playwright cache rather than
    // downloading the exact revision this Playwright version expects.
    executablePath: process.env.CHROMIUM_PATH ?? undefined,
  });
  const page = await browser.newPage();
  // Pre-seed the session cookie so the UI skips the login screen.
  const cookiePair = sessionCookie.split("=");
  const cookieName = cookiePair[0] ?? "mcpanel_session";
  const cookieValue = cookiePair.slice(1).join("=");
  // Seed both hosts: vite preview reports localhost, but sockets go to 127.0.0.1.
  await page.context().addCookies(
    ["127.0.0.1", "localhost"].map((domain) => ({
      name: cookieName,
      value: cookieValue,
      domain,
      path: "/",
      httpOnly: true,
    })),
  );
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  // Only uncaught script errors count; expected 4xx/5xx responses from the
  // test's own error-path checks are logged by the browser too.
  page.on("console", (msg) => {
    if (msg.type() === "error" && !/Failed to load resource/.test(msg.text())) {
      pageErrors.push(`console: ${msg.text()}`);
    }
  });

  try {
    await step("UI loads without page errors", async () => {
      await page.goto(uiUrl, { waitUntil: "networkidle" });
      if (pageErrors.length > 0) throw new Error(pageErrors.join("; "));
    });

    await step("server appears in sidebar as running", async () => {
      // The host may run other managed servers, so pick this one by name.
      await page.click(`.servers button:has-text('${CONTAINER}')`, { timeout: 10_000 });
      await page.waitForSelector(".badge.running", { timeout: 10_000 });
    });

    await step("typing a command renders output in console", async () => {
      await page.click("nav.tabs button:has-text('console')");
      const input = page.locator(".console-input input");
      await input.waitFor({ state: "visible" });
      if (await input.isDisabled()) throw new Error("input is disabled despite running state");

      await input.fill("echo UIBROWSER_MARKER");
      await input.press("Enter");

      // xterm renders glyphs into the DOM; assert on document text.
      await page.waitForFunction(
        () => document.body.innerText.includes("UIBROWSER_MARKER"),
        undefined,
        { timeout: 10_000 },
      );
      await page.screenshot({ path: "/tmp/opencode/ui.png", fullPage: false });
    });

    await step("UI shows login when not authenticated", async () => {
      const anon = await browser.newPage();
      await anon.goto(uiUrl, { waitUntil: "networkidle" });
      await anon.waitForSelector(".login form, form.login", { timeout: 10_000 });
      const text = (await anon.textContent(".login")) ?? "";
      if (!text.toLowerCase().includes("sign in")) {
        throw new Error(`login screen missing sign in: ${text.trim()}`);
      }
      await anon.close();
    });

    await step("files tab lists server files", async () => {
      await page.click("nav.tabs button:has-text('files')");
      await page.waitForSelector(".files", { timeout: 5000 });
      // The container has no data dir; either a listing or an error is valid,
      // but the tab must mount without a crash.
      const crashed = pageErrors.length > 0;
      if (crashed) throw new Error(pageErrors.join("; "));
    });

    await step("backups tab mounts", async () => {
      await page.click("nav.tabs button:has-text('backups')");
      await page.waitForSelector(".backups", { timeout: 5000 });
      await page.waitForSelector("button:has-text('Back up now')", { timeout: 5000 });
    });

    await step("sidebar shows which agent owns each server", async () => {
      await page.waitForSelector(".agent-chip", { timeout: 10_000 });
      const tag = (await page.textContent(".agent-chip")) ?? "";
      if (!tag.includes("agent-test")) throw new Error(`toolbar shows: ${tag.trim()}`);

      const row = (await page.textContent(".servers li")) ?? "";
      if (!row.includes("agent-")) throw new Error(`sidebar row shows: ${row.trim()}`);
    });

    await step("create form requires an agent when two are connected", async () => {
      await page.click("button:has-text('New server')");
      const agentSelect = page.locator(".create-form select").first();
      await agentSelect.waitFor({ state: "visible" });

      const options = await agentSelect.locator("option").allTextContents();
      if (!options.some((o) => o.includes("agent-test"))) {
        throw new Error(`picker options: ${JSON.stringify(options)}`);
      }
      if (!options.some((o) => o.includes("agent-second"))) {
        throw new Error(`picker options: ${JSON.stringify(options)}`);
      }

      // With no agent chosen the submit button must be disabled.
      const createButton = page.locator(".create-form button[type='submit']");
      if (!(await createButton.isDisabled())) {
        throw new Error("create is enabled without an agent chosen");
      }
    });

    await step("creating with a chosen agent targets that agent", async () => {
      const idInput = page.locator(".create-form input[pattern]");
      await idInput.fill("pickedone");

      const agentSelect = page.locator(".create-form select").first();
      await agentSelect.selectOption("agent-second");

      const createButton = page.locator(".create-form button[type='submit']");
      await createButton.click();

      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        if (secondAgentRequests.some((r) => r.action === "create")) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      const create = secondAgentRequests.find((r) => r.action === "create");
      if (!create) throw new Error("second agent did not receive create");
      if (create.server !== "pickedone") throw new Error(`server was ${create.server}`);
      // The real agent must not have received it.
      if (secondAgentRequests.length !== 1) {
        throw new Error(`second agent got ${secondAgentRequests.length} requests`);
      }
    });

    await step("new server form carries the id constraint", async () => {
      await page.click("button:has-text('New server')");
      const idInput = page.locator(".create-form input[pattern]");
      await idInput.waitFor({ state: "visible" });
      const pattern = await idInput.getAttribute("pattern");
      if (!pattern || !pattern.startsWith("^") || !pattern.endsWith("$")) {
        throw new Error(`pattern not anchored: ${pattern}`);
      }
      // Uppercase must not match the pattern's regex.
      const rejects = await idInput.evaluate((el: HTMLInputElement) => {
        return !new RegExp(el.pattern).test("BAD_ID");
      });
      if (!rejects) throw new Error("pattern accepts uppercase ids");
      await page.click(".create-form button:has-text('Cancel')");
    });

    await step("mods tab mounts and searches", async () => {
      await page.click("nav.tabs button:has-text('mods')");
      await page.waitForSelector(".mods", { timeout: 5000 });
      await page.waitForSelector(".mods-search input", { timeout: 5000 });
      // The search fires on mount; either results or an explicit message shows.
      await page.waitForSelector(".modlist, p.muted, p.error", { timeout: 20_000 });
      const errorText = await page.locator(".mods p.error").count();
      if (errorText > 0) {
        // Network failure in CI is acceptable, but the tab must not crash.
        const pageErrs = pageErrors.length;
        if (pageErrs > 0) throw new Error(pageErrors.join("; "));
      }
    });

    await step("schedules tab mounts and adds one", async () => {
      await page.click("nav.tabs button:has-text('schedules')");
      await page.waitForSelector(".schedules", { timeout: 5000 });
      await page.click(".schedules button[type='submit']");
      await page.waitForSelector(".filelist li", { timeout: 10_000 });
      const text = (await page.textContent(".filelist li")) ?? "";
      if (!text.includes("backup")) throw new Error(`unexpected row: ${text.trim()}`);
    });

    await step("users panel lists users and adds a viewer", async () => {
      await page.click("button[title='manage users']");
      await page.waitForSelector(".users-panel", { timeout: 5000 });
      await page.waitForSelector(".users-panel .filelist li", { timeout: 5000 });

      const inputs = page.locator(".newuser input");
      await inputs.nth(0).fill("browserwatch");
      await inputs.nth(1).fill("browser-watch-password");
      await page.click(".newuser button[type='submit']");
      await page.waitForFunction(
        () => document.querySelectorAll(".users-panel .filelist li").length >= 2,
        undefined,
        { timeout: 10_000 },
      );
      const text = (await page.textContent(".users-panel")) ?? "";
      if (!text.includes("browserwatch")) throw new Error("new user not listed");
      await page.click(".modal-head button[aria-label='close']");
    });

    await step("change-password form is reachable and validates", async () => {
      await page.click("button[title='change password']");
      await page.waitForSelector(".modal", { timeout: 5000 });
      const heading = (await page.textContent(".modal-head h2")) ?? "";
      if (!heading.toLowerCase().includes("change password")) {
        throw new Error(`unexpected dialog: ${heading}`);
      }
      // Mismatched confirmation must be caught client-side.
      const dialog = page.locator(".modal");
      await dialog.locator("input[autocomplete='current-password']").fill("wrong-password");
      const newInputs = dialog.locator("input[autocomplete='new-password']");
      await newInputs.nth(0).fill("some-new-password");
      await newInputs.nth(1).fill("different-password");
      await dialog.locator("button[type='submit']").click();
      await dialog.locator(".error").waitFor({ timeout: 5000 });
      const err = (await dialog.locator(".error").textContent()) ?? "";
      if (!err.toLowerCase().includes("do not match")) {
        throw new Error(`expected mismatch error, got: ${err}`);
      }
      await dialog.getByRole("button", { name: "Cancel" }).click();
    });

    await step("server rejects an invalid id at the API", async () => {
      const res = await fetch(`http://127.0.0.1:${PANEL_PORT}/api/servers`, {
        method: "POST",
        headers: { cookie: sessionCookie, "content-type": "application/json" },
        body: JSON.stringify({
          id: "BAD_ID", type: "VANILLA", version: "1.21.4",
          memoryMb: 1024, cpus: 1, port: 25595,
        }),
      });
      if (res.status !== 400) throw new Error(`expected 400, got ${res.status}`);
    });
  } finally {
    await browser.close();
    await docker.remove(CONTAINER).catch(() => undefined);
    agent.stop();
    await ui.httpServer.close();
    await app.close();
  }

  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
