/* global window */
// Generated extensions (plans/generated-extensions). Each milestone extends `npm run qa:extension-packages`, which also
// runs qa-extension-packages-store.mjs: milestone 2, packages, the sandbox and approval.
//
// Milestone 1, providers can come and go: a simulated provider is added and removed while one of its sessions runs;
// its saved conversation waits for it to come back; nothing picks it for the person; and Settings > Extensions lists
// what is installed, with working switches.
//
// The provider is added from inside the main process, which only a debugger can do: no window, agent, file or
// environment variable can. The packaged app's fuses turn debuggers off (scripts/harden-package.mjs), checked below.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "playwright";
import { assertQaWindowVisibility, qaEnvironment } from "./qa-environment.mjs";

const profile = await realpath(await mkdtemp(join(tmpdir(), "dimsum-packages-qa-")));
const shots = process.env.QA_SHOTS ?? join(profile, "shots");
const home = join(profile, "home");
const repo = join(profile, "repo");
const untrusted = join(profile, "untrusted");
const acme = join(profile, "acme");
const codex = join(profile, "codex");
const log = join(profile, "acme.jsonl");
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const fixture = (path, script) => writeFile(path, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(resolve(`scripts/fixtures/${script}`))} "$@"\n`, { mode: 0o755 });
const extension = async (folder, name, title) => {
  await mkdir(join(folder, "extensions", name), { recursive: true });
  await writeFile(join(folder, "extensions", name, "index.tsx"), `import { defineExtension } from "@dimsum/sdk";
export default defineExtension({ name: "${title}", activate(ctx) {
  ctx.widgets.register({ id: "${name}.status", slot: "statusbar.start", component: () => <span className="qa-${name}">${title} here</span> });
} });
`);
};
await mkdir(shots, { recursive: true });
await fixture(acme, "opencode-cli.mjs");
await fixture(codex, "composer-cli.mjs");
await extension(home, "greeter", "Greeter");
await extension(join(repo, ".dimsum"), "hello", "Hello");
await extension(join(untrusted, ".dimsum"), "stranger", "Stranger");
const agent = (id, title, workspaceId = "repo") => ({ id, workspaceId, type: "agent", title, state: { autoTitle: true } });
await writeFile(join(profile, "workbench-state.json"), JSON.stringify({
  activeWorkspaceId: "repo", layout: { rightCollapsed: true, leftCollapsed: false },
  workspaces: [
    { id: "repo", name: "Packages QA", path: repo, activeViewId: "chat", views: [agent("chat", "Acme chat"), agent("other", "Second")] },
    { id: "untrusted", name: "Untrusted", path: untrusted, views: [agent("third", "Third", "untrusted")] },
  ],
}));
await writeFile(join(profile, "execution-trust.json"), JSON.stringify([repo]));

const ACME = {
  id: "acme.agent", label: "Acme CLI", vendor: "Acme", executable: acme,
  icon: { viewBox: "0 0 24 24", paths: [{ d: "M4 4h16v16H4z", fill: "currentColor" }, { d: "M9 9h6v6H9z", fill: "white" }] },
};
const entries = async (type) => (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter((entry) => entry.type === type);
const json = async (file) => JSON.parse(await readFile(file, "utf8"));
const until = async (check, what) => {
  for (let i = 0; i < 100; i++) { if (await Promise.resolve().then(check).catch(() => false)) return; await page.waitForTimeout(100); }
  throw new Error(`Timed out waiting for ${what}`);
};

let app;
let page;
const errors = [];
const launch = async () => {
  app = await electron.launch({ args: ["."], env: qaEnvironment({
    WORKBENCH_USER_DATA_DIR: profile, DIMSUM_HOME: home, OPENCODE_QA_LOG: log,
    COMPOSER_QA_LOG: join(profile, "codex.jsonl"), COMPOSER_QA_LAUNCHES: join(profile, "codex-launches.jsonl"),
    WORKBENCH_CODEX_PATH: codex, WORKBENCH_CLAUDE_PATH: join(profile, "missing-claude"),
    WORKBENCH_COPILOT_PATH: join(profile, "missing-copilot"), WORKBENCH_OPENCODE_PATH: join(profile, "missing-opencode"),
  }) });
  page = await app.firstWindow();
  await assertQaWindowVisibility(app);
  page.setDefaultTimeout(12_000);
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.setViewportSize({ width: 1280, height: 820 });
};
/** Adds the simulated provider as a later milestone's loader will: an adapter handed to the registry. */
const addProvider = (provider = ACME) => app.evaluate(({ app: electronApp }, options) => {
  // The modules the app itself loaded, from the module cache.
  const load = (file) => process.mainModule.require(`${electronApp.getAppPath()}/dist-electron/main/${file}`);
  const { OpenCodeAgentProvider } = load("providers/opencode-agent-provider.js");
  try { (globalThis.qaRemove ??= {})[options.id] = load("index.js").agentProviders.add(Object.assign(new OpenCodeAgentProvider(), options)); return undefined; }
  catch (error) { return error.message; }
}, provider);
const removeProvider = () => app.evaluate((_electron, id) => { globalThis.qaRemove[id](); }, ACME.id);
const offered = async () => (await page.evaluate(() => window.workbench.agent.providers())).map((provider) => provider.id);
const shot = async (name) => {
  for (const scheme of ["light", "dark"]) {
    await app.evaluate(({ nativeTheme }, value) => { nativeTheme.themeSource = value; }, scheme);
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(shots, `${name}-${scheme}.png`) });
  }
};
const prompt = () => page.getByRole("textbox", { name: "Prompt", exact: true });
const button = (name) => page.getByRole("button", { name, exact: true });
const status = (name) => button(`Session status: ${name}`).waitFor();
const tab = (name) => page.getByRole("tab", { name: new RegExp(name) }).click();
const harness = (name) => page.getByRole("radiogroup", { name: "Coding harness" }).getByRole("radio", { name });
const dialog = () => page.getByRole("dialog", { name: "Settings" });
const settings = async (section) => {
  if (!await dialog().isVisible()) await button("Settings").click();
  await dialog().getByRole("tab", { name: section, exact: true }).click();
  await dialog().getByRole("heading", { name: section, level: 1 }).waitFor();
};
const done = () => dialog().getByRole("button", { name: "Done" }).click();

const BUILT_IN = ["claude.cli", "codex.cli", "copilot.cli", "opencode.cli"];
try {
  await launch();
  // The person's own extension waits for them and says so; once allowed, it runs after every launch below.
  await app.evaluate(({ dialog: system }) => { system.showMessageBox = async () => ({ response: 0, checkboxChecked: false }); });
  await button("Show extensions").click();
  await dialog().getByRole("button", { name: "Allow greeter" }).click();
  await page.locator(".qa-greeter").waitFor({ state: "attached" });
  await done();
  await dialog().waitFor({ state: "detached" });

  // --- A provider arrives while the app runs -------------------------------------------------------------------------
  await harness(/Codex/).waitFor();
  assert.deepEqual(await offered(), BUILT_IN);
  assert.equal(await addProvider(), undefined);
  await harness(/Acme CLI/).waitFor();
  assert.deepEqual(await offered(), [...BUILT_IN, ACME.id], "built-in providers come first");
  const info = (await page.evaluate(() => window.workbench.agent.providers())).find((provider) => provider.id === "acme.agent");
  assert.deepEqual([info.source, info.vendor, info.icon, info.available], ["extension", "Acme", ACME.icon, true]);
  assert.ok((await page.evaluate(() => window.workbench.agent.providers())).filter((provider) => provider.id !== "acme.agent").every((provider) => provider.source === "builtin" && provider.vendor));
  assert.match(await harness(/Acme CLI/).locator("xpath=ancestor::label").innerText(), /Extension/);
  // An id in use is refused: nothing can stand in for a built-in provider, or for another extension's.
  assert.match(await addProvider({ ...ACME, id: "claude.cli" }), /already exists/);
  assert.match(await addProvider(), /already exists/);
  // One that takes an id the window uses for something else is left out of it.
  await addProvider({ ...ACME, id: "terminal.local", label: "Impostor" });
  await until(async () => (await offered()).includes("terminal.local"), "the second provider");
  assert.equal(await harness(/Impostor/).count(), 0);
  await app.evaluate(() => globalThis.qaRemove["terminal.local"]());
  // Its model list is read from its CLI as soon as it arrives.
  await page.waitForFunction(() => window.workbench.agent.providers().then((items) => items.find((item) => item.id === "acme.agent")?.models?.some((model) => model.id === "qa/qa-model")));
  // It is offered, never picked: the installed built-in harness stays chosen.
  assert.equal(await harness(/Codex/).isChecked(), true);
  await page.mouse.move(0, 0);
  await shot("1-launcher");

  // --- It leaves while one of its sessions runs ----------------------------------------------------------------------
  await page.locator(".harness-option", { hasText: "Acme CLI" }).click();
  await page.getByRole("button", { name: /Model/ }).click();
  await page.getByRole("option", { name: "QA Plain", exact: true }).click();
  await button("Start session").click();
  await status("Ready");
  await prompt().fill("First prompt");
  await button("Send prompt").click();
  await status("Working");
  await removeProvider();
  await until(async () => !(await offered()).includes(ACME.id), "the provider to go");
  await button("Interrupt").click();
  await status("Ready");
  // Another version takes its id, without Plan mode: the running session is still the old one.
  await addProvider({ ...ACME, label: "Acme CLI 2", capabilities: undefined });
  await until(async () => (await page.evaluate(() => window.workbench.agent.providers())).some((provider) => provider.label === "Acme CLI 2"), "the replacement");
  // The session keeps the adapter it started with: prompts go, Plan mode included, and it keeps its name and mark.
  await page.locator(".mode-select button").click();
  await page.getByRole("option", { name: /^Plan/ }).click();
  await prompt().fill("Plan after it left");
  await button("Send for planning").click();
  await status("Working");
  await button("Interrupt").click();
  await status("Ready");
  assert.deepEqual((await entries("prompt")).map((entry) => [entry.prompt, entry.agent]), [["First prompt", "build"], ["Plan after it left", "plan"]]);
  await page.getByPlaceholder("Ask Acme CLI to build, investigate, or refine…").waitFor();
  await page.locator(".status-bar").getByText("Acme CLI", { exact: false }).waitFor();
  await removeProvider();
  await until(async () => !(await offered()).includes(ACME.id), "the replacement to go");
  await until(async () => await page.locator(`[role="tab"] path[d="${ACME.icon.paths[0].d}"]`).count() === 1, "only the running session to keep the mark");
  await shot("2-running-without-provider");
  // Its models went with it, so nothing offers to restart the session with another one.
  assert.equal(await page.getByRole("button", { name: /QA Plain/ }).count(), 0);
  // Nothing new starts in it.
  await tab("Second");
  await harness(/Codex/).waitFor();
  assert.equal(await harness(/Acme CLI/).count(), 0);
  assert.equal(await harness(/Codex/).isChecked(), true, "the harness last used here has gone, so a built-in one is chosen");
  await assert.rejects(page.evaluate((cwd) => window.workbench.agent.create({ providerId: "acme.agent", workspacePath: cwd, viewId: "other", cols: 80, rows: 24 }), repo), /Unknown agent provider/);

  // A harness the person had chosen isn't swapped for another when it goes.
  await addProvider();
  await until(() => harness(/Acme CLI/).isChecked(), "the harness last chosen in this workspace to be chosen again");
  await page.locator(".harness-option", { hasText: "Codex" }).click();
  await page.locator(".harness-option", { hasText: "Acme CLI" }).click();
  await removeProvider();
  await page.getByText("Acme CLI isn't available: the extension that adds it is off or was removed.", { exact: false }).waitFor();
  assert.equal(await page.getByRole("radiogroup", { name: "Coding harness" }).getByRole("radio", { checked: true }).count(), 0);
  await prompt().fill("Must not go anywhere");
  assert.equal(await button("Send prompt").isDisabled(), true);
  await shot("3-chosen-harness-gone");
  await prompt().fill("");
  await tab("First prompt|Acme chat");
  await status("Ready");

  // --- A saved conversation waits for its provider -------------------------------------------------------------------
  await until(async () => (await json(join(profile, "workbench-state.json"))).workspaces[0].views[0].state.conversation?.providerId === ACME.id, "the conversation to be saved");
  const { id: conversation } = (await json(join(profile, "workbench-state.json"))).workspaces[0].views[0].state.conversation;
  await app.close();
  await launch();
  const resume = page.getByRole("region", { name: "Resume agent session" });
  await resume.getByText("isn't available: the extension that adds it is off or was removed.", { exact: false }).waitFor();
  assert.equal(await resume.getByText("Checking…").count(), 0);
  assert.equal(await resume.getByRole("button", { name: "Resume session" }).count(), 0);
  await shot("4-resume-missing");
  // A prompt belongs to that conversation: it isn't sent to another harness instead.
  await prompt().fill("Stays here");
  assert.equal(await button("Send prompt").isDisabled(), true);
  await resume.getByRole("button", { name: "Open Extensions" }).click();
  await dialog().getByRole("heading", { name: "Extensions", level: 1 }).waitFor();
  await done();
  assert.equal((await entries("launch")).length, 1);
  await addProvider();
  await resume.getByText("Acme CLI", { exact: true }).waitFor();
  await shot("5-resume-back");
  await resume.getByRole("button", { name: "Resume session" }).click();
  await status("Ready");
  assert.equal(await prompt().inputValue(), "Stays here");
  const launches = await entries("launch");
  assert.equal(launches.length, 2);
  assert.ok(launches[1].args.some((arg) => arg.includes(conversation.replaceAll("-", ""))), `resumes ${conversation}: ${launches[1].args}`);

  // --- Settings ------------------------------------------------------------------------------------------------------
  await settings("AI providers");
  const providers = dialog().locator(".provider-row");
  assert.match(await providers.filter({ hasText: "Acme CLI" }).innerText(), /Extension[\s\S]*Acme\. Offered when you start a session/);
  assert.equal(await providers.filter({ hasText: "Codex" }).getByText("Extension", { exact: true }).count(), 0);
  await shot("6-ai-providers");
  // With every installed built-in harness turned off, the extension's is still only offered.
  const use = (name) => dialog().locator(".provider-row", { hasText: name }).locator(".provider-switch").click();
  await use("Codex");
  await done();
  await page.getByRole("treegrid", { name: "Workspaces" }).getByRole("row", { name: /Third/ }).first().click();
  await harness(/Acme CLI/).waitFor();
  assert.equal(await harness(/Codex/).count(), 0);
  assert.equal(await harness(/Acme CLI/).isChecked(), false);
  assert.equal(await button("Start session").count(), 0);
  await settings("AI providers");
  await use("Codex");
  await done();
  await harness(/Codex/).waitFor();
  await page.getByRole("treegrid", { name: "Workspaces" }).getByRole("row", { name: /First prompt/ }).first().click();
  await status("Ready");
  await settings("AI providers");
  await removeProvider();
  await until(async () => (await providers.count()) === 4, "the row to go");

  await settings("Extensions");
  const list = (name) => dialog().getByRole("list", { name, exact: true });
  const toggle = (name) => dialog().locator(".extension-row", { hasText: name }).locator(".instruction-row-switch").click();
  await list("Yours, everywhere").getByText(/Running · extensions\/greeter/).waitFor();
  await list("In Packages QA").getByText(/Running · extensions\/hello/).waitFor();
  assert.equal(await list("Built in").getByText("Workbench", { exact: true }).count(), 1);
  assert.equal(await list("Built in").getByRole("switch").count(), 0);
  await shot("7-extensions");
  await toggle("Greeter");
  await page.locator(".qa-greeter").waitFor({ state: "detached" });
  await list("Yours, everywhere").getByText(/^Off/).waitFor();
  assert.deepEqual((await json(join(home, "settings.json"))).extensions.disabled, ["user:greeter"]);
  await toggle("Hello");
  await page.locator(".qa-hello").waitFor({ state: "detached" });
  assert.deepEqual((await json(join(repo, ".dimsum", "settings.local.json"))).extensions.disabled, ["workspace:hello"]);
  await shot("8-extensions-off");
  await toggle("greeter");
  await page.locator(".qa-greeter").waitFor({ state: "attached" });
  await toggle("hello");
  await page.locator(".qa-hello").waitFor({ state: "attached" });
  await done();
  // A workspace that isn't trusted: its extension waits, and has no switch.
  await page.getByRole("treegrid", { name: "Workspaces" }).getByRole("row", { name: /Untrusted/ }).first().click();
  await settings("Extensions");
  await list("In Untrusted").getByText(/Waiting for trust/).waitFor();
  assert.equal(await list("In Untrusted").getByRole("switch").count(), 0);
  await dialog().getByRole("button", { name: "Trust workspace" }).waitFor();
  await shot("9-extensions-untrusted");
  await done();

  // --- The way in above is closed in the packaged app ----------------------------------------------------------------
  const fuses = await readFile("scripts/harden-package.mjs", "utf8");
  for (const fuse of ["RunAsNode", "EnableNodeOptionsEnvironmentVariable", "EnableNodeCliInspectArguments"]) assert.match(fuses, new RegExp(`${fuse}\\]: false`));
  assert.equal(await page.evaluate(() => Object.keys(window.workbench.agent).some((name) => /add|register|remove/i.test(name))), false);

  assert.deepEqual(errors, []);
  console.log(`Extension packages QA passed. Screenshots: ${shots}`);
} catch (error) {
  await page?.screenshot({ path: join(shots, "failure.png") }).catch(() => undefined);
  console.error(`Failed. Screenshots: ${shots}`);
  throw error;
} finally {
  await app?.close();
}
