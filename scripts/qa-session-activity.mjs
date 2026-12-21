/* global window */
import { _electron as electron } from "playwright";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { assertQaWindowVisibility, qaEnvironment } from "./qa-environment.mjs";

// QA inventory for the Session activity panel, on the simulated Claude Code CLI (scripts/fixtures/claude-hooks-cli.mjs)
// keeping a transcript as Claude Code does: no model calls, no network, ~/.claude untouched.
// - The panel isn't offered until an agent session's CLI has started, and is once it has.
// - A prompt sent from the composer shows as it was written, once (the transcript's copy of it is left out), with the
//   picture attached to it; the picture opens in the viewer; "Show as sent" has the composed prompt.
// - What the agent did reads from the transcript: its replies (Markdown, the answer marked), a run of steps in one line
//   with line counts and a failed step, the picture it read, its to-do list.
// - The turn: outcome, time, the files it changed with line counts from the checkpoints, and the figures above.
// - A prompt typed in the terminal shows too; the first prompt stays in view; "Your prompts" lists only prompts.
// - "Use as draft" fills an empty composer (with the files) and adds to a draft that is there.
// - Now: the turn under way with its time, and what it waits for, with a badge on the panel's button.
// - A reload ends the window's sessions: the panel goes with the last one. Resuming the conversation brings back what
//   its transcript holds, as earlier in the conversation.
// - A new session opens the side panel on Session activity, even when it was hidden; resuming one leaves the side panel
//   as it was, and so does a new one once "Show Session activity when a session starts" is off in Settings.
const directory = await realpath(await mkdtemp(join(tmpdir(), "workbench-activity-qa-")));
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
  workspaces: [{ id: "qa", name: "Activity QA", path: repo, activeViewId: "agent", views: [
    { id: "agent", workspaceId: "qa", type: "agent", title: "Untitled", state: { providerId: "claude.cli" } },
    { id: "second", workspaceId: "qa", type: "agent", title: "Second", state: { providerId: "claude.cli" } },
  ] }], activeWorkspaceId: "qa",
  // The side panel is hidden: the first session to start shows it, on Session activity.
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
    const bytes = await app.evaluate(async ({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; const [width, height] = w.getContentSize(); return (await w.capturePage()).resize({ width, height }).toPNG(); });
    await writeFile(join(shots, `activity-${name}.png`), Buffer.from(bytes));
  };
  const prompt = () => page.getByRole("textbox", { name: "Prompt", exact: true });
  const pill = (label) => page.waitForFunction((text) => document.querySelector(".composer-shell .session-pill, .session-strip .session-pill, .session-pill")?.textContent.includes(text), label);
  const panels = () => page.getByRole("radiogroup", { name: "Side panel" });
  const side = () => page.getByRole("complementary", { name: "Side panels" });
  const timeline = () => side().getByRole("list", { name: "Session activity" });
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

  // No session has started: the panel isn't offered, and the side panel stays hidden.
  const showSide = () => page.getByRole("button", { name: "Show side panel" });
  await showSide().waitFor();
  assert.equal(await panels().getByRole("radio", { name: "Session activity" }).count(), 0);
  await shot("1-before-session");

  // A prompt with a picture, sent from the composer, starts the CLI. The panel is there from then on.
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
  await panels().getByRole("radio", { name: "Session activity" }).waitFor();
  // Starting the session showed the side panel, on Session activity.
  await showSide().waitFor({ state: "detached" });
  assert(await panels().getByRole("radio", { name: "Session activity" }).isChecked());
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
  const stats = (await side().locator(".activity-stats").innerText()).replace(/\s+/g, " ");
  assert.match(stats, /Turns 1 Changes \+2 −0 2 files Working time \d+s/);
  assert.equal(await side().getByRole("region", { name: "First prompt" }).count(), 0);
  await shot("2-first-turn");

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
  assert.equal(await bubbles.first().locator(".activity-prompt-text p").innerText(), "Typed in the terminal");
  await bubbles.first().getByText("Terminal", { exact: true }).waitFor();
  await timeline().locator(".activity-group").first().getByText(/Turn 2\s*Completed/).waitFor();
  // What the session set out to do stays in view.
  assert.match(await side().getByRole("region", { name: "First prompt" }).innerText(), /EDIT the notes/);
  await shot("4-terminal-prompt");

  // Only the prompts.
  await side().getByRole("radiogroup", { name: "Show" }).getByRole("radio", { name: "Your prompts" }).click();
  const mine = side().getByRole("list", { name: "Your prompts" });
  assert.equal(await mine.locator(".activity-prompt").count(), 2);
  assert.equal(await mine.locator(".activity-reply, .activity-steps, .activity-turn").count(), 0);
  await shot("5-prompts-only");

  // Use as draft: into an empty composer with its files, and after a draft that is there.
  await mine.locator(".activity-prompt").nth(1).getByRole("button", { name: "Use as draft" }).click();
  await page.waitForFunction(() => document.querySelector(".composer-box textarea")?.value === "EDIT the notes\nand make a file");
  await page.locator('.attachment-tile img[alt="mock.png"]').waitFor();
  await page.locator(".attachment-tile").first().hover();
  await page.getByRole("button", { name: "Remove mock.png" }).click();
  await prompt().fill("keep me  ");
  await mine.locator(".activity-prompt").first().getByRole("button", { name: "Use as draft" }).click();
  await page.waitForFunction(() => document.querySelector(".composer-box textarea")?.value === "keep me\n\nTyped in the terminal");
  await prompt().fill("");
  await side().getByRole("radiogroup", { name: "Show" }).getByRole("radio", { name: "Everything" }).click();

  // Now: the turn under way, with its time.
  await send("QUIET turn");
  const now = side().getByRole("region", { name: "Now" });
  await now.getByText("Working").waitFor();
  assert.match(await now.locator(".activity-elapsed").innerText(), /^\d+s$/);
  await shot("6-working");
  await pill("Ready");
  await now.waitFor({ state: "detached" });

  // Waiting for the person: said in the panel, and on its button while another panel shows.
  // The composer goes straight from handing the prompt over to saying what the CLI asks.
  await submit("PERMISSION please");
  await now.getByText("Waiting for your permission").waitFor();
  await panels().getByRole("radio", { name: "Session activity" }).getByLabel("A session needs your input").waitFor();
  await shot("7-waiting");
  await type("y");
  await pill("Ready");
  await now.waitFor({ state: "detached" });
  assert.equal(await panels().getByRole("radio", { name: "Session activity" }).getByLabel("A session needs your input").count(), 0);
  await timeline().getByText("Asked you: Bash needs permission").waitFor();
  assert.equal(await bubbles.count(), 4);

  // A reload ends the session, and the panel goes with it. The tab resumes its conversation: what the transcript
  // holds is back, as earlier in this conversation (the prompts as the CLI got them), under what happens now.
  // Another panel is showing when it reloads: resuming the conversation leaves it there.
  await panels().getByRole("radio", { name: "Files" }).click();
  await page.reload();
  await panels().getByRole("radio", { name: "Session activity" }).waitFor();
  await pill("Ready");
  assert(await panels().getByRole("radio", { name: "Files" }).isChecked());
  await panels().getByRole("radio", { name: "Session activity" }).click();
  await timeline().getByText("Earlier in this conversation").waitFor();
  await timeline().getByText("Fixture reply to: Typed in the terminal").waitFor();
  assert.equal(await bubbles.count(), 4);
  assert.equal(await timeline().getByText("Terminal", { exact: true }).count(), 0);
  assert.match(await bubbles.last().locator(".activity-prompt-text p").innerText(), /mock\.png[^]*EDIT the notes\nand make a file$/);
  await send("After resuming");
  await timeline().getByText("Fixture reply to: After resuming").waitFor();
  assert.equal(await bubbles.count(), 5);
  assert.equal(await bubbles.first().locator(".activity-prompt-text p").innerText(), "After resuming");
  // What is new comes before the divider, the conversation's past after it.
  assert.equal(await timeline().locator(".activity-group").nth(1).getByText("Earlier in this conversation").count(), 1);
  await shot("8-resumed");

  // A to-do list the agent makes shows while it stands (here with the step under way), and goes once the agent
  // deletes its last task: a cleared list is not left showing as work still to do.
  await send("TASKS please");
  const todos = side().getByRole("list", { name: "To-dos" });
  await todos.getByText("Tidy up").waitFor();
  assert.equal(await todos.getByRole("listitem").count(), 2);
  assert.equal(await todos.getByRole("img", { name: "Done" }).count(), 1);
  await timeline().getByText("The task list is cleared.").waitFor();
  await pill("Ready");
  await todos.waitFor({ state: "detached" });
  assert.equal(await timeline().locator(".activity-group").first().getByText("To-dos").count(), 0);

  // Turned off in Settings, a new session leaves the hidden side panel hidden.
  await side().getByRole("button", { name: "Hide side panel" }).click();
  await showSide().waitFor();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  const autoShow = settings.getByRole("switch", { name: /Show Session activity when a session starts/ });
  assert(await autoShow.isChecked());
  await autoShow.locator("xpath=ancestor-or-self::label").click();
  assert(!(await autoShow.isChecked()));
  await page.keyboard.press("Escape");
  await settings.waitFor({ state: "detached" });
  await page.getByRole("tab", { name: "Second", exact: true }).click();
  await page.getByRole("button", { name: /Select model/ }).click();
  await page.getByRole("option", { name: "Haiku", exact: true }).click();
  await send("Second session");
  await pill("Ready");
  assert.equal(await showSide().count(), 1);

  assert.deepEqual(errors, []);
  console.log(`Session activity QA passed. Screenshots: ${shots}`);
} finally {
  await app?.close();
}
