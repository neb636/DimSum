/* global window */
import { _electron as electron } from "playwright";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { assertQaWindowVisibility, qaEnvironment } from "./qa-environment.mjs";

// QA inventory for a session's overview and its switch to the terminal, on the simulated Claude Code CLI
// (scripts/fixtures/claude-hooks-cli.mjs) keeping a transcript as Claude Code does: no model calls, no network,
// ~/.claude untouched.
// - A session opens on its overview; Terminal shows the CLI with the keyboard in it; the shortcut switches both ways;
//   the choice is the session's own. The side panel has no activity tab.
// - A prompt sent from the composer shows as it was written, once (the transcript's copy of it is left out), with the
//   picture attached to it; the picture opens in the viewer; "Show as sent" has the composed prompt.
// - What the agent did reads from the transcript: its replies (Markdown, the answer marked), a run of steps in one line
//   with line counts and a failed step, the picture it read, its to-do list.
// - The turn: outcome, time, the files it changed. The status line below the overview and the terminal: figures, and
//   the changed files and the prompts, each opening a list; a prompt there jumps to its place.
// - Latest last: the overview follows it, stays put once scrolled back (with a way to return), and remembers the place
//   while a file is open. What led to an earlier answer folds into one line.
// - "Use as draft" fills an empty composer (with the files) and adds to a draft that is there.
// - Now: the turn under way with its time, and what it waits for, with a button to answer it in the terminal.
// - A reload ends the window's sessions; resuming brings back what the transcript holds, as earlier in the conversation.
// - Settings: "Show sessions as" Terminal opens a new session on its terminal.
const directory = await realpath(await mkdtemp(join(tmpdir(), "workbench-overview-qa-")));
const shots = process.env.QA_SHOTS ?? directory;
const repo = join(directory, "repo");
const executable = join(directory, "fixture-claude");
const fixtures = join(directory, "usage-fixtures");
const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
await mkdir(repo, { recursive: true });
await mkdir(fixtures);
await mkdir(join(directory, "claude-config"));
execFileSync("git", ["init", "--quiet", "-b", "main", repo]);
await writeFile(join(repo, "notes.txt"), "original\n");
execFileSync("git", ["-C", repo, "add", "."]);
execFileSync("git", ["-C", repo, "-c", "user.name=QA", "-c", "user.email=qa@example.invalid", "commit", "--quiet", "-m", "Start"]);
await writeFile(executable, `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(resolve("scripts/fixtures/claude-hooks-cli.mjs"))} "$@"\n`, { mode: 0o755 });
await writeFile(join(fixtures, "claude.json"), JSON.stringify({ status: 401 }));
await writeFile(join(directory, "workbench-state.json"), JSON.stringify({
  workspaces: [{ id: "qa", name: "Overview QA", path: repo, activeViewId: "agent", views: [
    { id: "agent", workspaceId: "qa", type: "agent", title: "Untitled", state: { providerId: "claude.cli" } },
    { id: "second", workspaceId: "qa", type: "agent", title: "Second", state: { providerId: "claude.cli" } },
    { id: "file", workspaceId: "qa", type: "file", title: "notes.txt", state: { root: repo, path: "notes.txt" } },
  ] }], activeWorkspaceId: "qa",
  layout: { leftCollapsed: false, rightCollapsed: true, rightPanel: "files" },
}));
await writeFile(join(directory, "execution-trust.json"), JSON.stringify([repo]));

let app;
try {
  app = await electron.launch({ args: ["."], env: qaEnvironment({ WORKBENCH_USER_DATA_DIR: directory, WORKBENCH_CLAUDE_PATH: executable,
    WORKBENCH_CODEX_PATH: join(directory, "missing-codex"), CLAUDE_CONFIG_DIR: join(directory, "claude-config"), WORKBENCH_AI_USAGE_FIXTURES: fixtures,
    LIFECYCLE_QA_LOG: join(directory, "lifecycle.jsonl"), FIXTURE_TRANSCRIPT: "1" }) });
  let page = await app.firstWindow();
  await assertQaWindowVisibility(app);
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  const shot = async (name) => {
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(shots, `overview-${name}.png`), scale: "css" });
  };
  const prompt = () => page.getByRole("textbox", { name: "Prompt", exact: true });
  const pill = (label) => page.waitForFunction((text) => document.querySelector(".composer-shell .session-pill, .session-strip .session-pill, .session-pill")?.textContent.includes(text), label);
  const session = () => page.getByRole("region", { name: "Agent session" });
  const switcher = (name) => page.getByRole("radiogroup", { name: "Session view" }).getByRole("radio", { name });
  const timeline = () => page.getByRole("list", { name: "Session overview" });
  const statusline = () => page.getByRole("group", { name: "Session details" });
  const inTerminal = () => page.waitForFunction(() => document.activeElement?.classList.contains("xterm-helper-textarea"));
  const resize = (width, height) => app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height]);
  const distance = () => page.locator(".session-scroll").evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight);
  // From the keyboard: a notification can lie over the Send button for a few seconds after a turn.
  const submit = async (text) => { await prompt().fill(text); await prompt().press("ControlOrMeta+Enter"); };
  const send = async (text) => {
    await submit(text);
    await page.waitForFunction(() => document.querySelector(".composer-feedback")?.textContent.includes("Prompt handed"))
      .catch(async (error) => { throw new Error(`Sending "${text}", the composer says "${await page.locator(".composer-feedback").textContent().catch(() => "?")}": ${error.message}`); });
  };
  const picture = async (file, from, to) => {
    const data = await page.evaluate(([start, end]) => {
      const canvas = Object.assign(document.createElement("canvas"), { width: 480, height: 320 });
      const context = canvas.getContext("2d");
      const fill = context.createLinearGradient(0, 0, 480, 320);
      fill.addColorStop(0, start); fill.addColorStop(1, end);
      context.fillStyle = fill; context.fillRect(0, 0, 480, 320);
      return canvas.toDataURL("image/png").split(",")[1];
    }, [from, to]);
    await writeFile(file, Buffer.from(data, "base64"));
    return file;
  };

  await resize(1440, 900);
  assert.equal(await switcher("Overview").count(), 0);
  await shot("1-before-session");

  // A prompt with a picture, sent from the composer, starts the CLI, shown on its overview.
  const mock = await picture(join(directory, "mock.png"), "#f472d0", "#38e1dc");
  await picture(join(repo, "look.png"), "#1d2671", "#f7971e");
  await page.getByRole("button", { name: /Select model/ }).click();
  await page.getByRole("option", { name: "Haiku", exact: true }).click();
  // The session's id, from the first thing it reports: what is typed in its terminal is written to it.
  await page.evaluate(() => { const off = window.workbench.agent.onEvent((event) => { window.qaSession = event.sessionId; off(); }); });
  const type = (data) => page.evaluate((text) => window.workbench.agent.input(window.qaSession, text), data);
  await page.locator(".composer-box input[type=file]").setInputFiles([mock]);
  await page.locator('.attachment-tile img[alt="mock.png"]').waitFor();
  await send("EDIT the notes\nand make a file");
  await switcher("Overview").waitFor();
  assert(await switcher("Overview").isChecked());
  await pill("Ready");
  await timeline().getByText("Done. I added a line to").waitFor();

  // The prompt as written, once: the transcript's copy (the composed prompt, with the picture's path) is left out.
  const bubbles = timeline().locator(".activity-prompt");
  assert.equal(await bubbles.count(), 1);
  assert.equal(await bubbles.first().locator(".activity-prompt-text p").innerText(), "EDIT the notes\nand make a file");
  assert.equal(await bubbles.first().getByText("Terminal", { exact: true }).count(), 0);
  assert.equal(await bubbles.first().getByText("Not confirmed").count(), 0);
  await bubbles.first().locator('img[alt="mock.png"]').waitFor();
  await bubbles.first().getByRole("button", { name: "Show as sent" }).click();
  assert.match(await bubbles.first().getByLabel("The prompt as it was sent").innerText(), /mock\.png[^]*EDIT the notes\nand make a file$/);
  await bubbles.first().getByRole("button", { name: "Hide what was sent" }).click();

  // What the agent did, from its transcript: the steps in a line, the picture it read, its replies, its to-do list.
  const group = timeline().locator(".activity-group").first();
  const summary = group.locator(".activity-steps-summary").first();
  assert.equal((await summary.innerText()).replace(/\s+/g, " "), "Read look.png, edited notes.txt +1 −0, created made.txt, ran npm test -- --watch=false, 1 failed");
  await group.locator('.activity-steps img[alt="look.png"]').waitFor();
  await summary.click();
  const steps = group.getByRole("list", { name: "Steps" });
  assert.equal(await steps.getByRole("listitem").count(), 4);
  assert.match(await steps.getByRole("listitem").nth(3).innerText(), /Ran\s+npm test -- --watch=false\s+Failed\s+Run the tests/);
  assert.match(await steps.getByRole("listitem").nth(1).innerText(), /Edited\s+notes\.txt\s+\+1 −0/);
  assert.equal(await group.locator(".activity-reply").count(), 2);
  const answer = group.locator(".activity-reply.is-final");
  assert.equal(await answer.count(), 1);
  assert.match(await answer.innerText(), /Done\. I added a line to notes\.txt and made made\.txt\./);
  assert.equal(await answer.locator("a[href='https://example.com/docs']").getAttribute("target"), "_blank");
  assert.equal(await answer.locator("li").count(), 2);
  await group.getByRole("button", { name: /To-dos\s*2 of 2 done/ }).click();
  assert.equal(await group.getByRole("list", { name: "To-dos" }).getByRole("img", { name: "Done" }).count(), 2);

  // The turn, with what the checkpoints say it changed, and the session in figures.
  assert.match(await group.locator(".activity-turn-line").innerText(), /Turn 1\s*Completed/);
  await group.getByRole("button", { name: "Turn 1: 2 files changed" }).click();
  const files = group.getByRole("list", { name: "Files changed in turn 1" });
  assert.match((await files.innerText()).replace(/\s+/g, " "), /Added made\.txt \+1 −0 .*Changed notes\.txt \+1 −0/);
  assert.match((await statusline().innerText()).replace(/\s+/g, " "), /Haiku.*1 turn.*\d+s.*2 files \+2 −0.*1 prompt/);
  await shot("2-first-turn");
  await statusline().getByRole("button", { name: /2 files/ }).click();
  const changed = page.getByRole("dialog", { name: "Changed files" });
  await changed.getByRole("button", { name: "made.txt, added" }).waitFor();
  assert.match(await changed.getByRole("button", { name: "notes.txt, modified" }).innerText(), /\+1 −0/);
  await shot("2-changed-files");
  await page.keyboard.press("Escape");
  await changed.waitFor({ state: "detached" });
  // The overview is drawn in the terminal's colors.
  assert.deepEqual(...await page.evaluate(() => {
    const colors = (selector) => window.getComputedStyle(document.querySelector(selector)).backgroundColor;
    return [colors(".session-card"), colors(".session-card .terminal-card")];
  }));

  // The picture sent with the prompt opens in the viewer.
  await bubbles.first().getByRole("button", { name: "Open mock.png" }).click();
  await page.locator(".image-viewer").waitFor();
  await shot("3-viewer");
  await page.keyboard.press("Escape");
  await page.locator(".image-viewer").waitFor({ state: "detached" });

  // A prompt typed in the terminal is in the feed too, marked as such, with the agent's reply.
  await type("\x1b[200~Typed in the terminal\x1b[201~");
  await page.waitForTimeout(300);
  await type("\r");
  await timeline().getByText("Fixture reply to: Typed in the terminal").waitFor();
  await pill("Ready");
  assert.equal(await bubbles.count(), 2);
  assert.equal(await bubbles.last().locator(".activity-prompt-text p").innerText(), "Typed in the terminal");
  await bubbles.last().getByText("Terminal", { exact: true }).waitFor();
  await timeline().locator(".activity-group").last().getByText(/Turn 2\s*Completed/).waitFor();
  // What led to the earlier answer is one line now, with its picture; opened, it is all there. The answer stays.
  const folded = timeline().locator(".activity-group").first();
  assert.equal(await folded.locator(".activity-reply").count(), 1);
  assert.equal(await folded.locator(".activity-steps").count(), 1);
  await folded.locator('.activity-steps img[alt="look.png"]').waitFor();
  await folded.locator(".activity-steps .activity-steps-trigger").first().click();
  assert.equal(await folded.locator(".activity-reply").count(), 2);
  await shot("4-terminal-prompt");

  // To the terminal and back: the keyboard goes along, and the CLI isn't told a new size.
  const size = () => page.evaluate(() => window.workbench.agent.attach(window.qaSession).then(({ cols, rows }) => [cols, rows]));
  const before = await size();
  await switcher("Terminal").click();
  await inTerminal();
  await page.locator(".terminal-card").waitFor();
  assert.equal(await timeline().count(), 0);
  await statusline().getByRole("button", { name: "2 prompts" }).waitFor();
  await shot("5-terminal");
  await page.keyboard.press("ControlOrMeta+Shift+O");
  await timeline().waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Prompt");
  assert(await page.locator(".terminal-card").isHidden());
  await page.keyboard.press("ControlOrMeta+Shift+O");
  await inTerminal();
  await switcher("Overview").click();
  assert.deepEqual(await size(), before);

  // Use as draft: into an empty composer with its files, and after a draft that is there.
  await bubbles.first().getByRole("button", { name: "Use as draft" }).click();
  await page.waitForFunction(() => document.querySelector(".composer-box textarea")?.value === "EDIT the notes\nand make a file");
  await page.locator('.attachment-tile img[alt="mock.png"]').waitFor();
  await page.locator(".attachment-tile").first().hover();
  await page.getByRole("button", { name: "Remove mock.png" }).click();
  await prompt().fill("keep me  ");
  await bubbles.last().getByRole("button", { name: "Use as draft" }).click();
  await page.waitForFunction(() => document.querySelector(".composer-box textarea")?.value === "keep me\n\nTyped in the terminal");
  await prompt().fill("");

  // Scrolled back, the overview stays where it is as more comes in, also after a file was open, and offers the way back.
  await resize(1100, 640);
  await page.waitForFunction(() => { const e = document.querySelector(".session-scroll"); return e.scrollHeight - e.scrollTop - e.clientHeight < 2; });
  await page.locator(".session-scroll").evaluate((element) => { element.scrollTop = 40; });
  await session().getByRole("button", { name: "Latest" }).waitFor();
  await type("\x1b[200~Typed while reading\x1b[201~");
  await page.waitForTimeout(300);
  await type("\r");
  await session().getByRole("button", { name: "New activity" }).waitFor();
  await pill("Ready");
  assert.equal(await page.locator(".session-scroll").evaluate((element) => element.scrollTop), 40);
  await page.getByRole("tab", { name: /notes\.txt/ }).click();
  await timeline().waitFor({ state: "detached" });
  await page.getByRole("tab").first().click();
  await timeline().waitFor();
  assert.equal(await page.locator(".session-scroll").evaluate((element) => element.scrollTop), 40);
  await shot("5-scrolled-back");
  await session().getByRole("button", { name: /Latest|New activity/ }).click();
  assert(await distance() < 2);
  // A prompt in the status line's list goes to its place.
  await statusline().getByRole("button", { name: "3 prompts" }).click();
  const details = page.getByRole("dialog", { name: "Your prompts" });
  assert.equal(await details.getByRole("listitem").count(), 3);
  await shot("5-details");
  await details.getByRole("button", { name: /EDIT the notes/ }).click();
  await details.waitFor({ state: "detached" });
  await page.waitForFunction(() => document.querySelector(".session-scroll").scrollTop < 20);

  // Now: the turn under way, with its time.
  // Sending goes back to the latest.
  await send("QUIET turn");
  const now = page.getByRole("region", { name: "Now" });
  await now.getByText("Working").waitFor();
  assert.match(await now.locator(".activity-elapsed").innerText(), /^\d+s$/);
  await page.waitForFunction(() => { const e = document.querySelector(".session-scroll"); return e.scrollHeight - e.scrollTop - e.clientHeight < 32; });
  await shot("6-working");
  await pill("Ready");
  await now.waitFor({ state: "detached" });

  // Waiting for the person: said below the overview, on the switch, and answered in the terminal.
  // The composer goes straight from handing the prompt over to saying what the CLI asks.
  await submit("PERMISSION please");
  await now.getByText("Waiting for your permission").waitFor();
  await switcher(/Terminal/).getByLabel("Needs your input").waitFor();
  await shot("7-waiting");
  await now.getByRole("button", { name: "Answer in terminal" }).click();
  await inTerminal();
  await page.keyboard.press("y");
  await switcher("Overview").click();
  await pill("Ready");
  await now.waitFor({ state: "detached" });
  assert.equal(await switcher(/Terminal/).getByLabel("Needs your input").count(), 0);
  await timeline().getByText("Asked you: Bash needs permission").waitFor();
  assert.equal(await bubbles.count(), 5);

  // A reload ends the session. The tab resumes its conversation: what the transcript holds is back, as earlier in this
  // conversation (the prompts as the CLI got them), above what happens now.
  await page.reload();
  await pill("Ready");
  await timeline().getByText("Earlier in this conversation").waitFor();
  await timeline().getByText("Fixture reply to: Typed in the terminal").waitFor();
  assert.equal(await bubbles.count(), 5);
  assert.equal(await timeline().getByText("Terminal", { exact: true }).count(), 0);
  assert.match(await bubbles.first().locator(".activity-prompt-text p").innerText(), /mock\.png[^]*EDIT the notes\nand make a file$/);
  await send("After resuming");
  await timeline().getByText("Fixture reply to: After resuming").waitFor();
  assert.equal(await bubbles.count(), 6);
  assert.equal(await bubbles.last().locator(".activity-prompt-text p").innerText(), "After resuming");
  assert.equal(await timeline().locator(".activity-group").first().getByText("Earlier in this conversation").count(), 1);
  assert.equal(await timeline().locator(".activity-group").last().getByText("Since you resumed").count(), 1);
  await shot("8-resumed");

  // A to-do list the agent makes shows while it stands (here with the step under way), and goes once the agent
  // deletes its last task: a cleared list is not left showing as work still to do.
  await send("TASKS please");
  await now.getByRole("button", { name: /To-dos\s*1 of 2 done/ }).click();
  const todos = now.getByRole("list", { name: "To-dos" });
  await todos.getByText("Tidy up").waitFor();
  assert.equal(await todos.getByRole("listitem").count(), 2);
  assert.equal(await todos.getByRole("img", { name: "Done" }).count(), 1);
  await timeline().getByText("The task list is cleared.").waitFor();
  await pill("Ready");
  await todos.waitFor({ state: "detached" });
  assert.equal(await timeline().locator(".activity-group").last().getByText("To-dos").count(), 0);

  // Set to Terminal in Settings, a new session opens on its terminal; this one stays as it was switched.
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("radiogroup", { name: "Show sessions as" }).getByRole("radio", { name: "Terminal" }).click();
  await shot("9-settings");
  await page.keyboard.press("Escape");
  await settings.waitFor({ state: "detached" });
  await timeline().waitFor();
  await page.getByRole("tab", { name: "Second", exact: true }).click();
  await page.getByRole("button", { name: /Select model/ }).click();
  await page.getByRole("option", { name: "Haiku", exact: true }).click();
  await send("Second session, with a prompt much longer than the list of prompts in the status line is wide");
  await pill("Ready");
  assert(await switcher("Terminal").isChecked());
  await page.locator(".terminal-card").waitFor();

  // The list stays inside its popover, however long a prompt is; from the terminal, a prompt goes to the overview.
  await statusline().getByRole("button", { name: "1 prompt" }).click();
  await details.waitFor();
  assert(await details.evaluate((element) => element.scrollWidth <= element.clientWidth));
  await details.getByRole("button", { name: /Second session/ }).click();
  await timeline().waitFor();
  assert.deepEqual(errors, []);
  console.log(`Session overview QA passed. Screenshots: ${shots}`);
} finally {
  await app?.close();
}
