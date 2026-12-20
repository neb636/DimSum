/* global window */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "playwright";
import { assertQaWindowVisibility, qaEnvironment } from "./qa-environment.mjs";

const profile = await realpath(await mkdtemp(join(tmpdir(), "dimsum-opencode-qa-")));
const repo = join(profile, "repo");
const executable = join(profile, "fixture-opencode");
const log = join(profile, "opencode.jsonl");
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
await mkdir(repo);
await writeFile(executable, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(resolve("scripts/fixtures/opencode-cli.mjs"))} "$@"\n`, { mode: 0o755 });
await writeFile(join(profile, "workbench-state.json"), JSON.stringify({
  activeWorkspaceId: "repo", workspaces: [{
    id: "repo", name: "OpenCode QA", path: repo, activeViewId: "chat",
    views: [{ id: "chat", workspaceId: "repo", type: "agent", title: "OpenCode QA", state: { providerId: "opencode.cli", autoTitle: true } }],
  }],
}));
await writeFile(join(profile, "execution-trust.json"), JSON.stringify([repo]));

const entries = async () => (await readFile(log, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
let app;
const launch = async () => {
  app = await electron.launch({ args: ["."], env: qaEnvironment({
    WORKBENCH_USER_DATA_DIR: profile, WORKBENCH_OPENCODE_PATH: executable, OPENCODE_QA_LOG: log,
    WORKBENCH_CODEX_PATH: join(profile, "missing-codex"), WORKBENCH_CLAUDE_PATH: join(profile, "missing-claude"),
    WORKBENCH_COPILOT_PATH: join(profile, "missing-copilot"),
  }) });
  const page = await app.firstWindow();
  await assertQaWindowVisibility(app);
  page.setDefaultTimeout(12_000);
  return page;
};
try {
  let page = await launch();
  const prompt = () => page.getByRole("textbox", { name: "Prompt", exact: true });
  const send = () => page.getByRole("button", { name: "Send prompt", exact: true }).click();
  const status = (name) => page.getByRole("button", { name: `Session status: ${name}`, exact: true }).waitFor();
  const terminalKey = async (key) => {
    await page.locator(".xterm-helper-textarea").focus();
    await page.keyboard.press(key);
  };

  await page.getByRole("radio", { name: /OpenCode/ }).waitFor();
  const providers = await page.evaluate(() => window.workbench.agent.providers());
  assert.equal(providers.find((provider) => provider.id === "opencode.cli")?.available, true);
  assert.equal(providers.find((provider) => provider.id === "opencode.cli")?.supportsInternalAi, false);
  // The list is the service's chat models with their own variants, after OpenCode's default.
  await page.waitForFunction(async () => (await window.workbench.agent.providers())
    .find((provider) => provider.id === "opencode.cli")?.models?.some((model) => model.id === "qa/qa-model"));
  const models = (await page.evaluate(() => window.workbench.agent.providers())).find((provider) => provider.id === "opencode.cli").models;
  assert.deepEqual(models, [
    { id: "default", label: "OpenCode default", efforts: [] },
    { id: "qa/qa-model", label: "QA Model", efforts: ["low", "high", "max"] },
    { id: "qa/qa-plain", label: "QA Plain", efforts: [] },
  ]);
  await page.getByRole("button", { name: /Select model/ }).click();
  // A model without variants has no effort picker; one with variants offers exactly those.
  await page.getByRole("option", { name: "QA Plain", exact: true }).click();
  assert.equal(await page.getByRole("button", { name: /Effort/ }).count(), 0);
  await page.getByRole("button", { name: /Model/ }).click();
  await page.getByRole("option", { name: "QA Model", exact: true }).click();
  await page.getByRole("button", { name: /Effort/ }).click();
  for (const effort of ["low", "high", "max"]) await page.getByRole("option", { name: effort, exact: true }).waitFor();
  assert.equal(await page.getByRole("option", { name: "medium", exact: true }).count(), 0);
  await page.getByRole("option", { name: "max", exact: true }).click();
  await page.getByRole("button", { name: "Start session", exact: true }).click();
  await status("Ready");
  await prompt().fill("Reply with OK.\nUse no tools.");
  await send();
  await status("Working");
  await page.waitForFunction(() => window.document.querySelector('textarea[aria-label="Prompt"]')?.value === "");
  // OpenCode asks for Esc a second time before it stops a turn.
  await page.getByRole("button", { name: "Interrupt", exact: true }).click();
  await status("Ready");
  // The Session activity panel has what OpenCode's service holds of the session: the prompt once, as it was written
  // (the service's copy of it is left out), then the command the agent ran and what it said.
  await page.getByRole("radiogroup", { name: "Side panel" }).getByRole("radio", { name: "Session activity" }).click();
  const feed = page.getByRole("complementary", { name: "Side panels" }).getByRole("list", { name: "Session activity" });
  await feed.getByText("OpenCode fixture reply 1").waitFor();
  assert.equal(await feed.locator(".activity-prompt").count(), 1);
  assert.equal(await feed.locator(".activity-prompt-text p").innerText(), "Reply with OK.\nUse no tools.");
  assert.equal(await feed.locator(".activity-steps-summary").innerText(), "Ran ls");
  await page.getByRole("radiogroup", { name: "Side panel" }).getByRole("radio", { name: "Files" }).click();
  // Plan is OpenCode's plan agent, chosen through its command menu; Code returns to the agent the session started in.
  const mode = async (name) => {
    await page.locator(".mode-select button").click();
    await page.getByRole("option", { name: new RegExp(`^${name}`) }).click();
  };
  await mode("Plan");
  await prompt().fill("Plan fixture");
  await page.getByRole("button", { name: "Send for planning", exact: true }).click();
  await status("Working");
  await page.getByRole("button", { name: "Interrupt", exact: true }).click();
  await status("Ready");
  await mode("Code");
  await prompt().fill("Code fixture");
  await send();
  await status("Working");
  await page.getByRole("button", { name: "Interrupt", exact: true }).click();
  await status("Ready");
  // A draft typed in the terminal owns the editor.
  await terminalKey("d");
  await page.getByText("A draft is already in the terminal. Send or clear it there first.", { exact: true }).waitFor();
  await terminalKey("Control+c");
  await prompt().fill("Permission fixture");
  await send();
  await status("Needs input");
  await prompt().fill("Draft while permission is open");
  assert.deepEqual((await entries()).filter((entry) => entry.type === "prompt").map((entry) => entry.prompt),
    ["Reply with OK.\nUse no tools.", "Plan fixture", "Code fixture", "Permission fixture"]);
  assert.deepEqual((await entries()).filter((entry) => entry.type === "prompt").map((entry) => entry.agent), ["build", "plan", "build", "build"]);
  assert.equal((await entries()).filter((entry) => entry.type === "late-reply").length, 0);
  const [firstLaunch] = await entries();
  assert.equal(firstLaunch.cwd, repo);
  assert.equal(firstLaunch.args[0], "mini");
  assert.match(firstLaunch.args[1], /^--session=ses_[a-f0-9]{32}$/);
  assert.deepEqual(firstLaunch.args.slice(2), ["--model=qa/qa-model#max"]);
  assert.equal((await entries()).filter((entry) => entry.type === "interrupt").length, 3);

  // A restored view resumes the same OpenCode session, which keeps the model it was started with.
  await app.close();
  page = await launch();
  await status("Ready");
  const launches = (await entries()).filter((entry) => entry.type === "launch");
  assert.deepEqual(launches[1].args, ["mini", firstLaunch.args[1]]);
  assert.equal(await prompt().inputValue(), "Draft while permission is open");
  console.log(`OpenCode QA passed: ${profile}`);
} finally {
  await app?.close();
}
