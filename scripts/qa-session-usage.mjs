/* global window */
import { _electron as electron } from "playwright";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { zstdCompressSync } from "node:zlib";
import assert from "node:assert/strict";
import { assertQaWindowVisibility, qaEnvironment } from "./qa-environment.mjs";

// QA inventory, with simulated CLIs (scripts/fixtures/usage-cli.mjs), a price list from a file, no network or model use:
// - Claude: the cost its status line payload carries, a real zero first; the person's own status line still runs, with
//   plan usage on and off; the subscription wording.
// - Codex: the conversation each process holds open, with two sessions in one folder; records repeated or half-written;
//   cached input; the priority and long-prompt rates; subagents counted and automatic reviews named; a model with no
//   price shows tokens; /new clears the figure; a resumed conversation shows its whole usage, compressed files included;
//   a file that goes away keeps its count and holds up nothing; a subagent that outlives the turn; the last request
//   before the CLI exits; a compressed file that can't be read means no cost.
// - The control by keyboard, and beside a collapsed composer; the price setting, which stops and allows the download.
const directory = await realpath(await mkdtemp(join(tmpdir(), "workbench-session-usage-qa-")));
const shots = process.env.QA_SHOTS ?? directory;
const executable = join(directory, "fixture-cli");
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
await writeFile(executable, `#!/bin/sh\n${quote(process.execPath)} ${quote(resolve("scripts/fixtures/usage-cli.mjs"))} "$@"\nexit $?\n`, { mode: 0o755 });
const [claudeConfig, codexHome, fixtures, folder] = ["claude-config", "codex-home", "fixtures", "workspace"].map((name) => join(directory, name));
await Promise.all([claudeConfig, codexHome, fixtures, folder].map((path) => mkdir(path)));
await writeFile(join(fixtures, "claude.json"), JSON.stringify({ status: 401 }));
await writeFile(join(fixtures, "codex.json"), JSON.stringify({ error: "not signed in" }));
await writeFile(join(claudeConfig, "settings.json"), JSON.stringify({ statusLine: { type: "command", command: "head -c 5 >/dev/null; echo mine" } }));
const prices = join(directory, "prices.json");
// Dollars per million tokens: input 1, cached 0.1, output 10; twice that with priority; three times past 272k.
const rates = (suffix, times) => ({ [`input_cost_per_token${suffix}`]: 1e-6 * times, [`cache_read_input_token_cost${suffix}`]: 1e-7 * times, [`output_cost_per_token${suffix}`]: 1e-5 * times });
await writeFile(prices, JSON.stringify({ "gpt-9-qa": { litellm_provider: "openai", mode: "chat", ...rates("", 1), ...rates("_priority", 2), ...rates("_above_272k_tokens", 3) } }));
const log = join(directory, "usage.jsonl");
const view = (id, title, providerId, model) => ({ id, workspaceId: "qa", type: "agent", title, state: { providerId, runIn: { kind: "checkout" }, modelSettings: { [providerId]: { model, effort: "low" } } } });
await writeFile(join(directory, "workbench-state.json"), JSON.stringify({
  workspaces: [{ id: "qa", name: "Session usage QA", path: folder, activeViewId: "claude", views: [view("claude", "Claude One", "claude.cli", "haiku"), view("claude2", "Claude Two", "claude.cli", "haiku"),
    view("codex", "Codex One", "codex.cli", "gpt-9-qa"), view("codex2", "Codex Two", "codex.cli", "gpt-9-qa"), view("codex3", "Codex Three", "codex.cli", "gpt-9-qa")] }],
  activeWorkspaceId: "qa", personas: [], instructionOptions: [], featureSettings: { "session-usage": { downloadPrices: false } },
}));
await writeFile(join(directory, "execution-trust.json"), JSON.stringify([folder]));

const app = await electron.launch({ args: ["."], env: qaEnvironment({ WORKBENCH_USER_DATA_DIR: directory, WORKBENCH_CLAUDE_PATH: executable, WORKBENCH_CODEX_PATH: executable,
  WORKBENCH_AI_USAGE_FIXTURES: fixtures, WORKBENCH_MODEL_PRICES: prices, CLAUDE_CONFIG_DIR: claudeConfig, CODEX_HOME: codexHome, USAGE_QA_LOG: log }) });
try {
  const page = await app.firstWindow();
  await assertQaWindowVisibility(app);
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  const usage = () => page.getByRole("button", { name: /^Session usage: / });
  const shows = async (text, tries = 150) => {
    for (let i = 0; i < tries; i++) { if ((await usage().innerText({ timeout: 200 }).catch(() => "")) === text) return; await page.waitForTimeout(100); }
    await page.screenshot({ path: join(shots, "failure.png") });
    throw new Error(`Expected "${text}", found "${await usage().innerText({ timeout: 200 }).catch(() => "nothing")}"`);
  };
  const open = (title) => page.getByText(title, { exact: true }).first().click();
  const start = () => page.getByRole("button", { name: "Start session", exact: true }).click();
  const send = async (text) => {
    await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(text);
    await page.getByRole("button", { name: "Send prompt", exact: true }).click();
    await page.waitForFunction(() => document.querySelector(".composer-feedback")?.textContent.includes("Prompt handed"));
    await page.waitForFunction(() => /Ready/.test(document.querySelector(".session-pill")?.textContent ?? ""));
  };
  const details = async () => {
    await usage().focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Session usage" });
    await dialog.waitFor();
    const text = await dialog.innerText();
    await page.waitForTimeout(300); // faded in, for the screenshots
    return { text, close: async () => { await page.keyboard.press("Escape"); await dialog.waitFor({ state: "detached" }); } };
  };
  const lines = async () => (await readFile(log, "utf8")).trim().split("\n").map((line) => JSON.parse(line).statusLine);

  // Claude: the CLI's own figure, from zero.
  await start();
  await shows("$0.00");
  await send("COST 1.234");
  await shows("~$1.23");
  let panel = await details();
  assert.match(panel.text, /Claude Code’s own estimate[\s\S]*runs on your subscription[\s\S]*not a charge[\s\S]*doesn’t report token totals/);
  await page.screenshot({ path: join(shots, "session-usage-claude.png") });
  await panel.close();
  await send("COST 0.004");
  await shows("<$0.01");

  // With the plan usage meter off, its status line is gone: ours still runs the person's own.
  await page.evaluate(() => window.workbench.aiUsage.configure([]));
  await open("Claude Two");
  await start();
  await shows("$0.00");
  assert.deepEqual([...new Set(await lines())], ["mine\n"], "the person's status line shows, with and without the meter");

  // Codex: nothing until there is usage. Prices may not be downloaded yet, so the model has none.
  await open("Codex One");
  await start();
  await page.waitForFunction(() => /Ready/.test(document.querySelector(".session-pill")?.textContent ?? ""));
  assert.equal(await usage().count(), 0);
  await send("USE gpt-9-qa default 200000 100000 10000");
  await shows("210K tokens");
  panel = await details();
  assert.match(panel.text, /No published price is known for gpt-9-qa/);
  await panel.close();
  // The Session activity panel has what the rollout this process holds tells of the conversation: the prompt once,
  // as it was written (the rollout's copy of it is left out), the steps in a line, what Codex said, and what it used.
  await page.getByRole("radiogroup", { name: "Side panel" }).getByRole("radio", { name: "Session activity" }).click();
  const side = page.getByRole("complementary", { name: "Side panels" });
  const feed = side.getByRole("list", { name: "Session activity" });
  await feed.getByText("Codex fixture reply").waitFor();
  assert.equal(await feed.locator(".activity-prompt").count(), 1);
  assert.equal(await feed.locator(".activity-prompt-text p").innerText(), "USE gpt-9-qa default 200000 100000 10000");
  assert.equal((await feed.locator(".activity-steps-summary").innerText()).replace(/\s+/g, " "), "Searched for usage in src, edited usage.md +1 −0");
  assert.match((await side.locator(".activity-stats").innerText()).replace(/\s+/g, " "), /Used 210K tokens/);
  await page.getByRole("radiogroup", { name: "Side panel" }).getByRole("radio", { name: "Files" }).click();

  // Allowed, the list is read at the next look: 0.1 + 0.01 + 0.1.
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByText("Download current model prices").scrollIntoViewIfNeeded();
  await settings.getByText("Download current model prices").click();
  await page.screenshot({ path: join(shots, "session-usage-settings.png") });
  await settings.getByRole("button", { name: "Done" }).click();
  await send("Nothing new");
  await shows("~$0.21");
  // Priority doubles it (+0.42); a prompt past 272k triples its rates (+0.9 for 300k of input).
  await send("USE gpt-9-qa priority 200000 100000 10000");
  await shows("~$0.63");
  await send("USE gpt-9-qa default 300000 0 0");
  await shows("~$1.53");

  // A second session in the same folder has its own figure, and the first keeps its own.
  await open("Codex Two");
  await start();
  await send("USE gpt-9-qa default 50000 0 0");
  await shows("~$0.05");
  await open("Codex One");
  await shows("~$1.53");
  // Subagents count (a million tokens at the long-prompt rate); the automatic review is only named.
  await send("SUBAGENT");
  await shows("~$4.53");
  panel = await details();
  assert.match(panel.text, /Estimated from this conversation’s tokens[\s\S]*runs on your subscription[\s\S]*Input\n1,500,000\nInput read from cache\n200,000\nOutput, with reasoning\n20,000[\s\S]*automatic approval reviews aren’t counted/);
  await page.screenshot({ path: join(shots, "session-usage-codex.png") });
  await panel.close();

  // Beside a collapsed composer too.
  await page.getByRole("button", { name: "Collapse composer" }).click();
  await shows("~$4.53");
  panel = await details();
  await page.screenshot({ path: join(shots, "session-usage-collapsed.png") });
  await panel.close();
  await page.getByRole("button", { name: "Show composer" }).click();

  // A subagent's file goes away: what it used stays counted, and the conversation's own new requests still are.
  const rollouts = async () => Promise.all((await readdir(join(codexHome, "sessions"), { recursive: true })).filter((name) => name.endsWith(".jsonl"))
    .map(async (name) => { const path = join(codexHome, "sessions", name); return { path, text: await readFile(path, "utf8") }; }));
  const spawned = (await rollouts()).find((file) => file.text.includes("thread_spawn"));
  await rm(spawned.path);
  await send("USE gpt-9-qa default 10000 0 0");
  await shows("~$4.54");
  // Back, but compressed, as Codex leaves files it hasn't written to for days.
  await writeFile(`${spawned.path}.zst`, zstdCompressSync(spawned.text));

  // Resumed elsewhere, the conversation's whole usage shows, subagents included.
  await send("NEW");
  await usage().waitFor({ state: "detached" });
  await open("Codex Three");
  await page.getByRole("button", { name: /Resume previous/ }).click();
  await shows("~$4.54");
  // One request without a price, and there is no estimate rather than a wrong one.
  await send("USE gpt-9-unknown default 100000 0 0");
  await shows("1.8M tokens");
  await open("Codex Two");
  await shows("~$0.05");
  // A subagent still at work after the turn counts, and so does what the CLI wrote just before it exited.
  await send("LATE");
  await page.waitForTimeout(4000);
  await shows("~$0.15", 250);
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("QUIT");
  await page.getByRole("button", { name: "Send prompt", exact: true }).click();
  await shows("~$0.25");

  // A file that can't be read: tokens and a note, not a cost that leaves it out.
  await open("Codex One");
  await send("USE gpt-9-qa default 50000 0 0");
  await shows("~$0.05");
  const own = (await rollouts()).sort((a, b) => b.text.split("\n")[0].localeCompare(a.text.split("\n")[0]))[0];
  const meta = JSON.parse(own.text.split("\n")[0]);
  const whole = zstdCompressSync([JSON.stringify({ ...meta, payload: { ...meta.payload, id: "broken" } }), ...Array.from({ length: 40_000 }, () => JSON.stringify({ filler: Math.random() }))].join("\n"));
  await writeFile(join(own.path, "..", "rollout-2026-12-13T10-00-00-broken.jsonl.zst"), whole.subarray(0, whole.length / 2));
  await send("Nothing new");
  await shows("50K tokens");
  panel = await details();
  assert.match(panel.text, /files couldn’t be read/);
  await panel.close();
  assert.equal(JSON.parse(await readFile(join(directory, "model-prices.json"), "utf8")).models["gpt-9-qa"].output_cost_per_token, 1e-5, "the list is kept for a day");
  assert.deepEqual(errors, []);
  console.log(`Session usage QA passed. Screenshots in ${shots}`);
} finally {
  await app.close();
}
