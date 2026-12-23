import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "playwright";
import { assertQaWindowVisibility, qaEnvironment } from "./qa-environment.mjs";

// Drive the composer and Settings against a simulated interactive CLI and deterministic one-shot responses.
const directory = await realpath(await mkdtemp(join(tmpdir(), "dimsum-session-titles-qa-")));
const repo = join(directory, "repo");
const codex = join(directory, "codex-fixture");
const claude = join(directory, "claude-fixture");
const shots = join(directory, "one-shots.jsonl");
const prompts = join(directory, "prompts.jsonl");
const attachment = join(directory, "attachment-only.txt");
const savedState = join(directory, "workbench-state.json");
const view = (title, index) => ({ id: `view-${index}`, workspaceId: "qa", type: "agent", title, state: {
  providerId: "codex.cli", autoTitle: index !== 0, modelSettings: { "codex.cli": { model: "gpt-6-luna", effort: "low" } },
} });
await mkdir(repo);
execFileSync("git", ["init", "--quiet", "-b", "main", repo]);
execFileSync("git", ["-C", repo, "-c", "user.email=qa@example.com", "-c", "user.name=QA", "commit", "--quiet", "--allow-empty", "-m", "Initial"]);
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
for (const cli of [codex, claude]) {
  await writeFile(cli, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(resolve("scripts/fixtures/composer-cli.mjs"))} "$@"\n`, { mode: 0o755 });
}
await writeFile(attachment, "Only the session should receive this attachment.\n");
await writeFile(join(directory, "execution-trust.json"), JSON.stringify([repo]));
await writeFile(savedState, JSON.stringify({
  workspaces: [{ id: "qa", name: "Title QA", path: repo, activeViewId: "view-1",
    views: ["Saved excerpt", "Worktree setup", "Late setup", "Fallback setup", "Unavailable setup", "Repeated failure", "Invalid setup", "Restart setup", "Close setup", "Disabled setup", "Warning setup"].map(view) }],
  activeWorkspaceId: "qa", personas: [{ id: "qa-persona", name: "QA reviewer", description: "", instructions: "Use the QA checklist.", scope: "workspace", workspaceId: "qa" }],
  instructionOptions: [], layout: { leftCollapsed: false, rightCollapsed: true },
}));

const lines = (path) => existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
const requests = () => lines(shots);
const env = qaEnvironment({ WORKBENCH_USER_DATA_DIR: directory, WORKBENCH_CODEX_PATH: codex, WORKBENCH_CLAUDE_PATH: claude,
  COMPOSER_QA_ONE_SHOTS: shots, COMPOSER_QA_LOG: prompts });
let app;
let page;
async function launch() {
  app = await electron.launch({ args: ["."], env });
  page = await app.firstWindow();
  await assertQaWindowVisibility(app);
  page.setDefaultTimeout(10_000);
}
const tab = (name) => page.getByRole("tab", { name, exact: true });
const row = (name) => page.getByRole("treegrid", { name: "Workspaces" }).getByRole("row", { name, exact: true });
const prompt = () => page.getByRole("textbox", { name: "Prompt", exact: true });
const activeTitle = () => page.getByRole("tab", { selected: true }).getAttribute("aria-label");
const toggle = () => page.getByRole("switch", { name: /Automatically name sessions/ });
const titleFailure = () => page.getByText("Built-in AI couldn’t name the session", { exact: true });
async function openSettings() {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await toggle().waitFor();
}
const closeSettings = () => page.getByRole("button", { name: "Done", exact: true }).click();
async function chooseCli(name) {
  await openSettings();
  await page.locator(".general-settings").getByRole("button", { name: /Default CLI/ }).click();
  await page.getByRole("option", { name, exact: true }).click();
  await closeSettings();
}
async function chooseFallback(name) {
  await openSettings();
  await page.getByRole("button", { name: /Fallback CLI/ }).click();
  assert.equal(await page.getByRole("option", { name: "Claude Code", exact: true }).count(), 0);
  await page.getByRole("option", { name, exact: true }).click();
  await closeSettings();
}
async function send(draft) {
  await prompt().fill(draft);
  await page.getByRole("button", { name: "Send prompt", exact: true }).click();
}

try {
  await launch();
  await row("Saved excerpt").waitFor();
  await openSettings();
  assert.equal(await toggle().isChecked(), true);
  await page.locator(".general-settings .settings-card").first().screenshot({ path: join(directory, "built-in-ai.png") });
  await closeSettings();
  await chooseCli("Codex");

  await page.getByRole("radio", { name: /New worktree/ }).click();
  await page.locator(".composer-box input[type=file]").setInputFiles(attachment);
  await page.locator(".attachment-tile").waitFor();
  await page.getByRole("button", { name: /^Instructions/ }).click();
  await page.locator(".prompt-select", { hasText: "Persona" }).getByRole("button").click();
  await page.getByRole("option", { name: /QA reviewer/ }).click();
  await page.keyboard.press("Escape");
  const draft = "Take a look at this change\nFocus on sidebar navigation in PR #629.";
  await send(draft);
  await tab("Take a look at this change").waitFor();
  assert.equal(await prompt().inputValue(), "");
  assert.match(lines(prompts).at(-1).prompt, /attachment-only\.txt/);
  assert.match(lines(prompts).at(-1).prompt, /Use the QA checklist/);
  assert.notEqual(lines(prompts).at(-1).cwd, repo);
  await tab("Review PR #629").waitFor();
  assert.equal(await row("Review PR #629").getAttribute("aria-level"), "3");
  const first = requests()[0];
  assert.equal(JSON.parse(first.prompt.split("\n").at(-1)), draft);
  assert.equal(first.argv[first.argv.indexOf("--model") + 1], "gpt-6-luna");
  assert.ok(first.argv.includes('model_reasoning_effort="medium"'));
  await send("Follow-up in the same session");
  await page.getByText("Prompt handed to the CLI.", { exact: false }).first().waitFor();
  assert.equal(requests().length, 1);

  await chooseCli("Claude Code");
  await row("Late setup").click();
  await send(`Take a look at this change\nLATE\n${"x".repeat(8_200)}\nPR #630`);
  await page.getByText("Delivery uncertain", { exact: false }).first().waitFor();
  assert.equal(requests().length, 1);
  await tab("Review PR #630").waitFor();
  const second = requests()[1];
  const bounded = JSON.parse(second.prompt.split("\n").at(-1));
  assert.equal(bounded.length, 8_000);
  assert.ok(bounded.startsWith("Take a look at this change\nLATE") && bounded.endsWith("PR #630"));
  assert.equal(second.argv[second.argv.indexOf("--model") + 1], "haiku");
  assert.equal(second.argv[second.argv.indexOf("--effort") + 1], "medium");

  await chooseFallback("Codex");
  await row("Fallback setup").click();
  await send("QA CLAUDE LIMIT for PR #636");
  await tab("Review PR #636").waitFor();
  const [limited, recovered] = requests().slice(2);
  assert.equal(limited.argv[limited.argv.indexOf("--model") + 1], "haiku");
  assert.equal(recovered.argv[recovered.argv.indexOf("--model") + 1], "gpt-6-luna");
  assert.equal(limited.prompt, recovered.prompt);
  assert.equal(await titleFailure().count(), 0);

  await chooseFallback("None");
  await rename(claude, `${claude}.unavailable`);
  await row("Unavailable setup").click();
  await send("Default CLI unavailable");
  await tab("Default CLI unavailable").waitFor();
  await titleFailure().waitFor();
  await page.locator(".wb-toast", { has: titleFailure() }).getByRole("button", { name: "Dismiss" }).click();
  await titleFailure().waitFor({ state: "hidden" });
  await row("Repeated failure").click();
  await send("Default CLI still unavailable");
  await tab("Default CLI still unavailable").waitFor();
  await page.waitForTimeout(500);
  assert.equal(await titleFailure().count(), 0);
  await chooseCli("Codex");
  await row("Invalid setup").click();
  await send("INVALID TITLE for PR #631");
  await tab("INVALID TITLE for PR #631").waitFor();

  await row("Restart setup").click();
  await send("SLOW TITLE for PR #632");
  await tab("SLOW TITLE for PR #632").waitFor();
  await page.getByRole("button", { name: /Model/ }).click();
  await page.getByRole("option", { name: "gpt-6-astra", exact: true }).click();
  await page.getByRole("button", { name: /Restart with gpt-6-astra/ }).click();
  await page.waitForTimeout(4_200);
  await tab("SLOW TITLE for PR #632").waitFor();

  await row("Close setup").click();
  await send("SLOW TITLE for PR #633");
  await tab("SLOW TITLE for PR #633").waitFor();
  await tab("SLOW TITLE for PR #633").getByRole("button", { name: "Close SLOW TITLE for PR #633", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: /Close/ }).click();
  await tab("SLOW TITLE for PR #633").waitFor({ state: "detached" });

  await row("Warning setup").click();
  await send(`Warning for PR #634\nCredential ghp_${"a".repeat(36)}`);
  await page.getByRole("button", { name: "Send anyway", exact: true }).click();
  await tab("Warning for PR #634").waitFor();

  await openSettings();
  await toggle().focus();
  await page.keyboard.press("Space");
  assert.equal(await toggle().isChecked(), false);
  await closeSettings();
  await row("Disabled setup").click();
  await send("Naming disabled for PR #635");
  await tab("Naming disabled for PR #635").waitFor();
  await page.waitForTimeout(4_200);
  assert.equal(await activeTitle(), "Naming disabled for PR #635");
  assert.equal(requests().length, 7);
  await row("INVALID TITLE for PR #631").waitFor();

  await app.close();
  await launch();
  await row("Review PR #629").waitFor();
  await row("Review PR #630").waitFor();
  await row("Saved excerpt").waitFor();
  assert.equal(await row("Review PR #633").count(), 0);
  await row("Review PR #636").waitFor();
  assert.equal(requests().length, 7);
  await openSettings();
  assert.equal(await toggle().isChecked(), false);
  console.log(`Session titles QA passed. Fixture logs: ${directory}`);
} finally {
  await app?.close();
}
