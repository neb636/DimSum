/* global window */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "playwright";
import { assertQaWindowVisibility, qaEnvironment } from "./qa-environment.mjs";

const profile = await realpath(await mkdtemp(join(tmpdir(), "dimsum-copilot-qa-")));
const repo = join(profile, "repo");
const executable = join(profile, "fixture-copilot");
const log = join(profile, "copilot.jsonl");
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
await mkdir(repo);
await writeFile(executable, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(resolve("scripts/fixtures/copilot-cli.mjs"))} "$@"\n`, { mode: 0o755 });
await writeFile(join(profile, "workbench-state.json"), JSON.stringify({
  activeWorkspaceId: "repo", workspaces: [{
    id: "repo", name: "Copilot QA", path: repo, activeViewId: "chat",
    views: [{ id: "chat", workspaceId: "repo", type: "agent", title: "Copilot QA", state: { providerId: "copilot.cli", autoTitle: true } }],
  }],
}));
await writeFile(join(profile, "execution-trust.json"), JSON.stringify([repo]));

const entries = async () => (await readFile(log, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
let app;
const launch = async () => {
  app = await electron.launch({ args: ["."], env: qaEnvironment({
    WORKBENCH_USER_DATA_DIR: profile, WORKBENCH_COPILOT_PATH: executable, COPILOT_QA_LOG: log, COPILOT_HOME: join(profile, "copilot-home"),
    WORKBENCH_CODEX_PATH: join(profile, "missing-codex"), WORKBENCH_CLAUDE_PATH: join(profile, "missing-claude"),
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

  await page.getByRole("radio", { name: /GitHub Copilot CLI/ }).waitFor();
  const providers = await page.evaluate(() => window.workbench.agent.providers());
  assert.equal(providers.find((provider) => provider.id === "copilot.cli")?.available, true);
  assert.equal(providers.find((provider) => provider.id === "copilot.cli")?.supportsInternalAi, false);
  // The model list is the one the CLI's help reported, with Copilot's own automatic choice first.
  await page.waitForFunction(async () => (await window.workbench.agent.providers())
    .find((provider) => provider.id === "copilot.cli")?.models?.some((model) => model.id === "qa-copilot-model"));
  await page.getByRole("button", { name: /Select model/ }).click();
  // Auto ignores effort, so it has no effort picker; a named model offers one.
  await page.getByRole("option", { name: "Auto", exact: true }).click();
  assert.equal(await page.getByRole("button", { name: /Effort/ }).count(), 0);
  await page.getByRole("button", { name: /Model/ }).click();
  await page.getByRole("option", { name: "qa-copilot-model", exact: true }).click();
  await page.getByRole("button", { name: /Effort/ }).click();
  await page.getByRole("option", { name: "high", exact: true }).click();
  await page.getByRole("button", { name: "Start session", exact: true }).click();
  await status("Needs input");
  await prompt().fill("Reply with OK.\nUse no tools.");
  await send();
  assert.deepEqual((await entries()).map((entry) => entry.type), ["launch"]);
  await terminalKey("Enter");
  await page.waitForFunction(() => window.document.querySelector(".terminal-card")?.textContent?.includes("Please use /login"));
  await status("Needs input");
  assert.deepEqual((await entries()).map((entry) => entry.type), ["launch", "decision-input"]);
  await terminalKey("Enter");
  await status("Working");
  await page.waitForFunction(() => window.document.querySelector('textarea[aria-label="Prompt"]')?.value === "");
  await page.getByRole("button", { name: "Interrupt", exact: true }).click();
  await status("Ready");
  // The Session activity panel has what Copilot's events tell of the session: the prompt once, as it was written
  // (Copilot's copy of it and the message it added itself are left out), the steps in a line, and what it said.
  await page.getByRole("radiogroup", { name: "Side panel" }).getByRole("radio", { name: "Session activity" }).click();
  const feed = page.getByRole("complementary", { name: "Side panels" }).getByRole("list", { name: "Session activity" });
  await feed.getByText("Copilot fixture reply").waitFor();
  assert.equal(await feed.locator(".activity-prompt").count(), 1);
  assert.equal(await feed.locator(".activity-prompt-text p").innerText(), "Reply with OK.\nUse no tools.");
  assert.equal((await feed.locator(".activity-steps-summary").innerText()).replace(/\s+/g, " "), "Read README.md, edited README.md +2 −1, ran npm test, 1 failed");
  // The to-do list is the session's own: a subagent's checklist and steps are left out.
  await feed.getByRole("button", { name: /To-dos\s*1 of 2 done/ }).waitFor();
  await page.getByRole("radiogroup", { name: "Side panel" }).getByRole("radio", { name: "Files" }).click();
  // A native draft with its cursor on a blank first line still owns the editor.
  await terminalKey("d");
  await page.getByText("A draft is already in the terminal. Send or clear it there first.", { exact: true }).waitFor();
  await terminalKey("Control+c");
  await prompt().fill("$");
  await send();
  await page.getByText(/Use native commands directly in the terminal/).waitFor();
  assert.equal(await prompt().inputValue(), "$");
  await prompt().fill("Permission fixture");
  await send();
  await status("Needs input");
  await prompt().fill("Draft while permission is open");
  assert.deepEqual((await entries()).filter((entry) => entry.type === "prompt").map((entry) => entry.prompt),
    ["Reply with OK.\nUse no tools.", "Permission fixture"]);
  const [firstLaunch] = await entries();
  assert.equal(firstLaunch.cwd, repo);
  assert.match(firstLaunch.args[0], /^--session-id=[a-f0-9-]{36}$/);
  assert.deepEqual(firstLaunch.args.slice(1), ["--model=qa-copilot-model", "--reasoning-effort=high"]);
  assert.equal((await entries()).filter((entry) => entry.type === "interrupt").length, 1);
  assert.deepEqual((await entries()).filter((entry) => entry.type === "decision-input").map(({ mode, chunk }) => ({ mode, chunk })),
    [{ mode: "trust", chunk: "\r" }, { mode: "signed-out", chunk: "\r" }]);

  await app.close();
  page = await launch();
  await status("Needs input");
  const launches = (await entries()).filter((entry) => entry.type === "launch");
  assert.deepEqual(launches[1].args, [firstLaunch.args[0].replace("--session-id=", "--resume=")]);
  assert.equal(await prompt().inputValue(), "Draft while permission is open");
  console.log(`Copilot CLI QA passed: ${profile}`);
} finally {
  await app?.close();
}
