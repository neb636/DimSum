// AI providers: the launcher's square harness tiles, and Settings › AI providers turning harnesses on and off.
// Simulated CLIs only: Claude Code, Codex and Copilot are fixtures; OpenCode is missing, so it shows as not installed.
import { _electron as electron } from "playwright";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { qaEnvironment, assertQaWindowVisibility } from "./qa-environment.mjs";

const directory = await mkdtemp(join(tmpdir(), "wb-ai-providers-"));
const shots = process.env.QA_SHOTS ?? join(directory, "shots");
await mkdir(shots, { recursive: true });
const root = join(directory, "acme-api");
await mkdir(root);
await writeFile(join(root, "index.ts"), "export const greeting = 'hello';\n");
execFileSync("git", ["init", "-q"], { cwd: root });
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const fixture = async (name, script) => {
  const path = join(directory, name);
  await writeFile(path, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(resolve(`scripts/fixtures/${script}`))} "$@"\n`, { mode: 0o755 });
  return path;
};
await writeFile(join(directory, "workbench-state.json"), JSON.stringify({
  workspaces: [{ id: "qa", name: "acme-api", path: root, activeViewId: "agent", views: [
    { id: "agent", workspaceId: "qa", type: "agent", title: "Untitled", state: { autoTitle: true } },
  ] }],
  activeWorkspaceId: "qa", layout: { rightCollapsed: true, leftCollapsed: false }, personas: [], instructionOptions: [],
}));
const env = qaEnvironment({
  WORKBENCH_USER_DATA_DIR: directory,
  WORKBENCH_CLAUDE_PATH: await fixture("claude", "claude-hooks-cli.mjs"),
  WORKBENCH_CODEX_PATH: await fixture("codex", "composer-cli.mjs"),
  WORKBENCH_COPILOT_PATH: await fixture("copilot", "copilot-cli.mjs"),
  WORKBENCH_OPENCODE_PATH: join(directory, "missing-opencode"),
});
const saved = async () => JSON.parse(await readFile(join(directory, "workbench-state.json"), "utf8"));
const until = async (check, label) => {
  for (let i = 0; i < 80; i++) { if (await check()) return; await delay(100); }
  throw new Error(`Timed out: ${label}`);
};

const app = await electron.launch({ args: ["."], env });
try {
  const page = await app.firstWindow(); await assertQaWindowVisibility(app);
  const errors = []; page.on("pageerror", (e) => errors.push(String(e)));
  await page.setViewportSize({ width: 1280, height: 820 });
  const shoot = async (name, colorScheme) => {
    for (const scheme of colorScheme ? [colorScheme] : ["light", "dark"]) {
      await app.evaluate(({ nativeTheme }, value) => { nativeTheme.themeSource = value; }, scheme);
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(500);
      await page.screenshot({ path: join(shots, `${name}-${scheme}.png`) });
    }
  };

  // The launcher: an outlined tile per harness with its name beneath, no provider or Ready line, no check badge.
  const harnesses = page.getByRole("radiogroup", { name: "Coding harness" });
  await harnesses.getByRole("radio").first().waitFor();
  await until(async () => (await harnesses.getByRole("radio").count()) === 4, "four harness tiles");
  const art = await page.locator(".harness-option .harness-art").first().boundingBox();
  assert.ok(art.width > 80 && art.height > 65, `tile art: ${JSON.stringify(art)}`);
  // Names differ in length, but the tiles are evenly spaced and every name stays on one line.
  const lefts = await page.locator(".harness-option .harness-art").evaluateAll((tiles) => tiles.map((tile) => tile.getBoundingClientRect().left));
  const steps = lefts.slice(1).map((left, index) => left - lefts[index]);
  assert.ok(steps.every((step) => Math.abs(step - steps[0]) < 1), `tile spacing: ${JSON.stringify(steps)}`);
  const nameHeights = await page.locator(".harness-name").evaluateAll((names) => names.map((name) => name.getBoundingClientRect().height));
  assert.ok(nameHeights.every((height) => height < 20), `name heights: ${JSON.stringify(nameHeights)}`);
  assert.equal(await page.locator(".harness-check").count(), 0);
  assert.equal(await harnesses.getByText("Ready").count(), 0);
  assert.equal(await harnesses.getByText("Anthropic").count(), 0);
  assert.equal(await harnesses.getByRole("radio", { name: "OpenCode" }).isDisabled(), true);
  await page.locator(".harness-option", { hasText: "Codex" }).click();
  await until(async () => harnesses.getByRole("radio", { name: "Codex" }).isChecked(), "Codex chosen");
  const ring = () => page.locator(".harness-option[data-selected] .harness-art").evaluate((element) => element.ownerDocument.defaultView.getComputedStyle(element).borderTopColor);
  await until(async () => (await ring()) === "rgb(0, 122, 255)", "the chosen tile is outlined in blue");
  await page.mouse.move(0, 0);
  await shoot("01-launcher");

  // Settings › AI providers: status per harness, Codex turned off.
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("tab", { name: "AI providers" }).click();
  await dialog.getByRole("heading", { name: "AI providers", level: 1 }).waitFor();
  const rows = dialog.locator(".provider-row");
  await until(async () => (await rows.count()) === 4, "four provider rows");
  assert.match(await rows.filter({ hasText: "Claude Code" }).innerText(), /Ready/);
  assert.match(await rows.filter({ hasText: "OpenCode" }).innerText(), /Not installed/);
  await page.waitForTimeout(500);
  await shoot("02-settings");
  const toggle = (name) => dialog.locator(".provider-row", { hasText: name }).locator(".provider-switch").click();
  await toggle("Codex");
  assert.equal(await dialog.getByRole("switch", { name: "Use Codex" }).isChecked(), false);
  await until(async () => (await saved()).preferences?.disabledAgentProviders?.includes("codex.cli"), "Codex off saved");
  await shoot("03-settings-codex-off", "light");

  // Built-in AI refuses Codex even when asked for it by id: a diff never goes to a harness that is turned off.
  const refused = await page.evaluate((folder) => globalThis.workbench.sourceControl.generateCommitMessage(folder, "codex.cli", false).then(() => "sent", (error) => String(error)), root);
  assert.match(refused, /turned off/);

  // The Default CLI no longer offers Codex.
  await dialog.getByRole("tab", { name: "General" }).click();
  await dialog.locator(".settings-select .select-trigger").first().click();
  assert.equal(await page.getByRole("option", { name: /Codex/ }).count(), 0);
  await page.keyboard.press("Escape");
  await dialog.getByRole("button", { name: "Done" }).click();

  // The launcher leaves Codex out and falls back to another harness.
  await until(async () => (await harnesses.getByRole("radio").count()) === 3, "three tiles");
  assert.equal(await harnesses.getByRole("radio", { name: "Codex" }).count(), 0);
  assert.equal(await harnesses.getByRole("radio", { checked: true }).count(), 1);
  await shoot("04-launcher-codex-off", "light");

  // Every harness off: the launcher points at AI providers.
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await dialog.getByRole("tab", { name: "AI providers" }).click();
  for (const name of ["Claude Code", "GitHub Copilot CLI", "OpenCode"]) await toggle(name);
  await dialog.getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: "Turn one on in AI providers" }).waitFor();
  await shoot("05-launcher-all-off", "light");
  await page.getByRole("button", { name: "Turn one on in AI providers" }).click();
  await dialog.getByRole("heading", { name: "AI providers", level: 1 }).waitFor();

  assert.deepEqual(errors, []);
  console.log(`AI providers QA passed. Screenshots: ${shots}`);
} finally {
  await app.close();
}
