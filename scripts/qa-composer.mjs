/* global ClipboardEvent, DataTransfer, DragEvent, File, window */
import { _electron as electron } from "playwright";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { assertQaWindowVisibility, qaEnvironment } from "./qa-environment.mjs";

// QA inventory: shell layout and sidebar sessions, the launcher (its New worktree fields; qa-worktrees starts one), Persona and
// Instructions menus (including a conditional option and a migrated instruction), the three instruction
// layers (everywhere in ~/.dimsum, shared in .dimsum/instructions.json, read from the older .workbench/ until the first
// save, only me in .dimsum/instructions.local.json) and their manager, composed
// prompt order, title from the first prompt, the Session activity panel and recall, attachments (picker, drop, paste,
// the viewer with its markup, cropping and resizing, limit, restart, cleanup), resuming after a restart (the tab the app opens on resumes, others wait for a click; draft and attachments stay),
// uncertain delivery handoff, the CLI's own suggestions told from drafts and Send anyway, an uncertain delivery the CLI takes late, tall drafts drawn in full, Plan chosen before the CLI starts,
// Files tree and read-only viewer, Source control commit, file tabs, tab overflow, and
// layout persistence across restart. Runs against a deterministic fake CLI; no model calls.
const directory = await realpath(await mkdtemp(join(tmpdir(), "workbench-composer-qa-")));
const repo = join(directory, "repo");
const executable = join(directory, "fixture-cli");
const log = join(directory, "prompts.jsonl");
const launchLog = join(directory, "launches.jsonl");
const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
await mkdir(join(repo, "src"), { recursive: true });
execFileSync("git", ["init", "--quiet", "-b", "main", repo]);
git("config", "user.email", "qa@example.com");
git("config", "user.name", "QA");
await writeFile(join(repo, "tracked.txt"), "one\n");
await writeFile(join(repo, "src", "app.ts"), "export const answer: number = 42;\n// The workbench renders this file read-only.\n");
// Instructions checked into the repo and shared with everyone who works in it.
const SHARED_TEXT = "Follow the team style guide in docs/style.md.";
const sharedFile = join(repo, ".workbench", "instructions.json");
// Where shared instructions go from the first save on; the older file is no longer read once it exists.
const dimsumShared = join(repo, ".dimsum", "instructions.json");
await mkdir(join(repo, ".workbench"));
await writeFile(sharedFile, JSON.stringify({ version: 1, instructions: [
  { id: "team-style", kind: "toggle", label: "Follow the team style", category: "Team", defaultOn: false, text: SHARED_TEXT },
] }, null, 2));
git("add", ".");
git("commit", "--quiet", "-m", "initial");
// Remote-tracking refs without a reachable remote: the picker lists them and the fetch before creating fails quietly.
const originBranch = (name) => git("update-ref", `refs/remotes/origin/${name}`, "HEAD");
originBranch("main");
originBranch("feature/qa-base");
originBranch("feature/other");
git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
git("branch", "local/qa-branch");
await writeFile(join(repo, "tracked.txt"), "two\n");
await writeFile(join(repo, "notes.md"), "# Notes\n");
await writeFile(executable, `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(resolve("scripts/fixtures/composer-cli.mjs"))} "$@"\n`, { mode: 0o755 });
// Written in the pre-prompt-options format, so loading also exercises the migration.
await writeFile(join(directory, "workbench-state.json"), JSON.stringify({
  workspaces: [{ id: "qa", name: "Composer QA", path: repo, activeViewId: "agent", views: [
    { id: "agent", workspaceId: "qa", type: "agent", title: "Untitled", state: { autoTitle: true } },
    { id: "other", workspaceId: "qa", type: "agent", title: "Other", state: { providerId: "codex.cli" } },
    { id: "plan-first", workspaceId: "qa", type: "agent", title: "Plan first", state: { providerId: "codex.cli", runIn: { kind: "checkout" } } },
    { id: "plan-held", workspaceId: "qa", type: "agent", title: "Plan held", state: { providerId: "codex.cli", runIn: { kind: "checkout" } } },
  ] }], activeWorkspaceId: "qa",
  personas: [{ id: "p", name: "Concise", instructions: "Be concise.", description: "Brief answers", scope: "global" }],
  selectedPersonaByWorkspace: { qa: "p" },
  appendedInstructions: [{ id: "i", workspaceId: "qa", content: "Explain the tradeoffs.", enabled: true }],
}));

const OPEN_PR = "When the change is ready, open a draft pull request that summarizes the change and how it was verified.";
const WRITE_TESTS = "Add or update unit tests that cover this change, and run them before finishing.";
await writeFile(join(directory, "execution-trust.json"), JSON.stringify([repo]));

let app;
try {
  const launch = async () => {
    app = await electron.launch({ args: ["."], env: qaEnvironment({ WORKBENCH_USER_DATA_DIR: directory, WORKBENCH_CODEX_PATH: executable,
      WORKBENCH_CLAUDE_PATH: join(directory, "missing-claude"), COMPOSER_QA_LOG: log, COMPOSER_QA_LAUNCHES: launchLog }) });
    const window = await app.firstWindow();
    await assertQaWindowVisibility(app);
    window.setDefaultTimeout(10_000);
    return window;
  };
  let page = await launch();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  const shot = async (name) => {
    await page.waitForTimeout(150);
    await page.screenshot({ path: join(directory, `${name}.png`), scale: "css" });
  };
  const prompts = async () => (await readFile(log, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  const launches = async () => (await readFile(launchLog, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  const expect_ = async (check) => { for (let i = 0; i < 100; i++) { if (await check()) return; await page.waitForTimeout(100); } throw new Error("Timed out waiting for the CLI to receive the prompt"); };
  const prompt = () => page.getByRole("textbox", { name: "Prompt", exact: true });
  const waitFeedback = (value) => page.waitForFunction((text) => document.querySelector(".composer-feedback")?.textContent.includes(text), value)
    .catch(async (error) => { throw new Error(`Waiting for "${value}", the composer says "${await page.locator(".composer-feedback").first().textContent().catch(() => "?")}": ${error.message}`); });
  const sidebar = page.getByRole("treegrid", { name: "Workspaces" });

  // Shell: three panes, nested sessions, and the launcher for a session that has not started.
  await sidebar.getByRole("row", { name: /Composer QA/ }).waitFor();
  assert.match(await sidebar.getByRole("row", { name: /Untitled/ }).innerText(), /Setup/);
  await page.getByRole("heading", { name: "Start a new session" }).waitFor();
  assert(await page.getByRole("radio", { name: /Claude Code/ }).isDisabled());
  await page.getByRole("radio", { name: /Codex/ }).waitFor();
  // Each harness shows its own mark, even when not installed, and a tab shows its session's harness or the default one.
  const mark = (scope) => scope.locator("svg[data-harness-mark]").getAttribute("data-harness-mark");
  assert.equal(await mark(page.locator(".harness-option").filter({ hasText: "Claude Code" })), "claude");
  assert.equal(await mark(page.locator(".harness-option").filter({ hasText: "Codex" })), "codex");
  assert.equal(await mark(page.getByRole("tab", { name: "Other" })), "codex");
  assert.equal(await mark(page.getByRole("tab", { name: "Untitled" })), "codex");
  // A session runs in its own checkout unless asked; a new worktree starts from origin's default branch, and the picker
  // searches the other branches.
  await page.waitForFunction(() => document.querySelector('[role="radio"][aria-checked="true"]')?.textContent.includes("Local checkout"));
  await page.getByRole("radio", { name: /New worktree/ }).click();
  await page.getByRole("button", { name: "Create from: origin/main" }).click();
  for (const group of ["Remote", "Local"]) await page.getByRole("group", { name: group }).waitFor();
  await page.getByRole("option", { name: "local/qa-branch" }).waitFor();
  await shot("create-from-open");
  await page.getByRole("searchbox", { name: "Search branches" }).fill("qa-b");
  await page.getByRole("option", { name: "origin/feature/qa-base" }).waitFor();
  assert.equal(await page.getByRole("option", { name: "origin/feature/other" }).count(), 0);
  await shot("create-from-search");
  await page.keyboard.press("Enter"); // The first match is already active.
  await page.getByRole("button", { name: "Create from: origin/feature/qa-base" }).waitFor();
  await page.getByRole("textbox", { name: "Branch" }).fill("local/qa-branch");
  await page.getByText("A branch with this name already exists.").waitFor();
  await page.getByRole("textbox", { name: "Branch" }).fill("wb/qa-task");
  assert.match(await page.locator(".launcher-location").innerText(), /worktrees\/repo-[0-9a-f]{8}\/wb-qa-task$/);
  await shot("launcher");
  // This session stays in the checkout; qa-worktrees covers one that starts in a new worktree.
  await page.getByRole("radio", { name: /Local checkout/ }).click();

  // Persona menu: a list select from stored personas, prepended, cleared after send.
  await page.getByRole("button", { name: "Persona", exact: true }).click();
  await page.getByRole("option", { name: /Concise/ }).click();
  await shot("persona-menu");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Persona: Concise" }).waitFor();

  // Instructions menu: built-ins, the migrated instruction, and a conditional text option.
  await page.getByRole("button", { name: "Instructions: 1" }).click();
  assert.equal(await page.getByRole("switch", { name: "Explain the tradeoffs." }).isChecked(), true);
  assert.equal(await page.getByRole("textbox", { name: "Test focus" }).count(), 0);
  await page.getByText("Open PR", { exact: true }).click();
  assert.equal(await page.getByRole("switch", { name: "Open PR" }).isChecked(), true);
  await page.getByRole("radio", { name: "Write new" }).click();
  await page.getByRole("textbox", { name: "Test focus" }).fill("error handling");
  await shot("instructions-menu");
  await page.keyboard.press("Escape");

  // No model is chosen for a new session, so Send can't go yet and Start session isn't offered.
  await prompt().fill("Waiting for a model");
  await page.getByRole("button", { name: /Select model/ }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Send prompt", exact: true }).isDisabled(), true);
  assert.equal(await page.getByRole("button", { name: "Start session", exact: true }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Resume previous…", exact: true }).isDisabled(), false);
  await waitFeedback("Choose a model to start.");
  await shot("no-model-selected");

  // Model and effort are launch arguments of the new conversation. The list is the one the CLI just reported.
  await page.getByRole("button", { name: /Model/ }).click();
  await page.getByRole("option", { name: "qa-fresh-model", exact: true }).waitFor();
  assert.equal(await page.getByRole("option", { name: /CLI default/ }).count(), 0);
  assert.equal(await page.getByRole("option", { name: "qa-hidden-model", exact: true }).count(), 0);
  await shot("model-list");
  await page.getByRole("option", { name: "gpt-6-astra", exact: true }).click();
  await page.getByRole("button", { name: /Effort/ }).click();
  await page.getByRole("option", { name: "high", exact: true }).click();

  // First send starts the CLI in the checkout, waits for its input, and delivers the composed prompt.
  await prompt().fill("Explain this failure.");
  await page.getByRole("button", { name: "Send prompt", exact: true }).click();
  await waitFeedback("Prompt handed");
  const [first] = await prompts();
  assert.equal(first.prompt, ["Be concise.", "Explain this failure.", OPEN_PR, WRITE_TESTS, "Focus the new tests on error handling.", "Explain the tradeoffs."].join("\n\n"));
  assert.equal(first.cwd, repo);
  assert.equal(first.model, "gpt-6-astra");
  assert.equal(first.effort, "high");
  assert.equal(await prompt().inputValue(), "");
  await page.getByRole("button", { name: "Persona", exact: true }).waitFor();
  await page.getByRole("button", { name: "Instructions: 4" }).waitFor();
  await page.getByRole("tab", { name: "Explain this failure." }).waitFor();
  assert.match(await sidebar.getByRole("row", { name: /Explain this failure\./ }).innerText(), /Ready/);
  await shot("session");

  // The Session activity panel, offered now that the CLI has started: the prompt as it was written (not as it was
  // composed, which "Show as sent" has), and the prompt back in the composer.
  const sidePanels = page.getByRole("complementary", { name: "Side panels" });
  await page.getByRole("radiogroup", { name: "Side panel" }).getByRole("radio", { name: "Session activity" }).click();
  const timeline = sidePanels.getByRole("list", { name: "Session activity" });
  assert.equal(await timeline.locator(".activity-prompt-text p").innerText(), "Explain this failure.");
  await timeline.getByRole("button", { name: "Show as sent" }).click();
  assert.equal(await timeline.getByLabel("The prompt as it was sent").innerText(), first.prompt);
  await shot("activity-panel");
  await timeline.getByRole("button", { name: "Use as draft" }).click();
  assert.equal(await prompt().inputValue(), "Explain this failure.");
  await page.getByRole("radiogroup", { name: "Side panel" }).getByRole("radio", { name: "Files" }).click();

  // Uncertain delivery keeps the draft and leaves the CLI waiting for input in the terminal.
  await prompt().fill("UNCERTAIN");
  await page.getByRole("button", { name: "Send prompt", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".session-pill")?.textContent.includes("Needs input"));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.focus());
  await page.locator(".xterm-helper-textarea").focus();
  // Allow the terminal focus handoff to settle before native keyboard dispatch.
  await page.waitForTimeout(150);
  await page.keyboard.press("Control+c");
  await page.waitForFunction(() => document.querySelector(".session-pill")?.textContent.includes("Ready"));

  // A CLI that takes the prompt after the deadline: uncertain at first, then confirmed, with no retry.
  await prompt().fill("LATE pickup");
  await page.getByRole("button", { name: "Send prompt", exact: true }).click();
  await waitFeedback("Delivery uncertain");
  await waitFeedback("The CLI took the prompt after all.");
  assert.equal(await prompt().inputValue(), "");
  assert.equal((await prompts()).filter((item) => item.prompt.includes("LATE pickup")).length, 1);
  await shot("late-confirmation");

  // A draft drawn in full, taller than the old 12-row search for the prompt and saying "sign in" (a decision's words),
  // then one taller than the terminal: both are handed over with Enter.
  for (const lines of [14, 80]) {
    await prompt().fill(["AS TYPED: fix the sign in page", ...Array.from({ length: lines }, (_, i) => `- /attachments/view-${i}/${"x".repeat(i % 3 ? 20 : 140)}.png`)].join("\n"));
    await page.getByRole("button", { name: "Send prompt", exact: true }).click();
    await waitFeedback("Prompt handed");
    assert.match((await prompts()).at(-1).prompt, new RegExp(`view-${lines - 1}/`));
    await page.waitForFunction(() => document.querySelector(".session-pill")?.textContent.includes("Ready"));
  }

  // A reply that says "sign in" stays in the transcript above the next draft: that follow-up is handed over too.
  for (const text of ["SAYS SIGN IN", "Follow-up under a reply that says sign in"]) {
    await prompt().fill(text);
    await page.getByRole("button", { name: "Send prompt", exact: true }).click();
    await waitFeedback("Prompt handed");
    await page.waitForFunction(() => document.querySelector(".session-pill")?.textContent.includes("Ready"));
  }

  // The CLI's own suggestion in its empty input isn't a draft, whatever it says and however it looks, also after a key
  // that types nothing, and after something typed was deleted again. What is typed still is one.
  const pillSays = (label) => page.waitForFunction((text) => document.querySelector(".session-pill")?.textContent.includes(text), label);
  const inTerminal = async (key) => { await page.locator(".xterm-helper-textarea").focus(); await page.waitForTimeout(150); await page.keyboard.press(key); await page.waitForTimeout(400); };
  const sendAndHand = async (text) => {
    await prompt().fill(text);
    await page.getByRole("button", { name: "Send prompt", exact: true }).click();
    await waitFeedback("Prompt handed");
    await pillSays("Ready");
  };
  for (const scene of ["SUGGESTS", "FRAMED"]) {
    await sendAndHand(`${scene} the next prompt`);
    await inTerminal("Shift+Tab");
    await sendAndHand(`${scene} again, after Shift+Tab`);
    await inTerminal("x");
    await waitFeedback("A draft is already in the terminal.");
    await inTerminal("Backspace");
    await sendAndHand(`Plain prompt after ${scene}`);
    assert.match((await prompts()).at(-1).prompt, new RegExp(`Plain prompt after ${scene}`));
  }
  // One that is misread as a draft holds the prompt, until the person sends it anyway.
  // (The prompt before it can't be confirmed either: the input never reads as empty again.)
  await prompt().fill("MISREAD the next prompt");
  await page.getByRole("button", { name: "Send prompt", exact: true }).click();
  await waitFeedback("Delivery uncertain");
  await prompt().fill("Sent over the suggestion");
  await page.getByRole("button", { name: "Send prompt", exact: true }).click();
  await waitFeedback("If it’s only the CLI’s suggestion, send anyway.");
  await shot("send-anyway");
  assert.doesNotMatch((await prompts()).at(-1).prompt, /Sent over the suggestion/);
  await page.getByRole("button", { name: "Send anyway", exact: true }).click();
  await waitFeedback("Prompt handed");
  assert.match((await prompts()).at(-1).prompt, /Sent over the suggestion/);
  await pillSays("Ready");

  // Changing the model after a prompt offers a restart that keeps the draft.
  await page.getByRole("button", { name: /Model/ }).click();
  await page.getByRole("option", { name: "gpt-6-luna", exact: true }).click();
  await waitFeedback("Restart to use gpt-6-luna high");
  await shot("restart-model");
  await page.getByRole("button", { name: "Restart with gpt-6-luna high" }).click();
  await prompt().fill("After the restart");
  await page.getByRole("button", { name: "Send prompt", exact: true }).click();
  await waitFeedback("Prompt handed");
  const restarted = (await prompts()).at(-1);
  assert.match(restarted.prompt, /After the restart/);
  assert.equal(restarted.model, "gpt-6-luna");
  assert.equal(restarted.effort, "high");

  // Attachments: the picker, a drop and a pasted screenshot all become tiles; the prompt carries their stored paths.
  const picture = async (name, from, to, width = 480, height = 320) => {
    const data = await page.evaluate(([start, end, w, h]) => {
      const canvas = Object.assign(document.createElement("canvas"), { width: w, height: h });
      const context = canvas.getContext("2d");
      const fill = context.createLinearGradient(0, 0, w, h);
      fill.addColorStop(0, start); fill.addColorStop(1, end);
      context.fillStyle = fill; context.fillRect(0, 0, w, h);
      return canvas.toDataURL("image/png").split(",")[1];
    }, [from, to, width, height]);
    const file = join(directory, name);
    await writeFile(file, Buffer.from(data, "base64"));
    return file;
  };
  const tiles = page.locator(".attachment-tile");
  const firstPicture = await picture("reference one.png", "#f472d0", "#38e1dc");
  const notes = join(directory, "requirements.md");
  await writeFile(notes, "# Requirements\n");
  await page.locator(".composer-box input[type=file]").setInputFiles([firstPicture, notes]);
  await tiles.nth(1).waitFor();
  await page.locator('.attachment-tile img[alt="reference one.png"]').waitFor();
  assert.equal(await tiles.nth(1).locator("img").count(), 0);
  assert.match(await tiles.nth(1).innerText(), /requirements\s+MD/);
  const synthesized = (type) => page.evaluate((eventType) => {
    const box = document.querySelector(".composer-box");
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array([137, 80, 78, 71])], eventType === "drop" ? "dropped.txt" : "image.png", { type: eventType === "drop" ? "text/plain" : "image/png" }));
    if (eventType === "paste") box.querySelector("textarea").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    else box.dispatchEvent(new DragEvent(eventType, { dataTransfer: data, bubbles: true, cancelable: true }));
  }, type);
  await synthesized("dragover");
  await page.getByText("Drop to attach").waitFor();
  await page.waitForTimeout(500);
  await shot("attachments-drop");
  await synthesized("drop");
  await page.getByText("Drop to attach").waitFor({ state: "detached" });
  await tiles.nth(2).waitFor();
  await synthesized("paste");
  await tiles.nth(3).waitFor();
  await page.getByRole("button", { name: "Remove dropped.txt" }).click();
  await page.getByRole("button", { name: "Remove image.png" }).click();
  assert.equal(await tiles.count(), 2);
  // Clicking a thumbnail opens the viewer on the original: full resolution, fitted to the window, dismissed by Escape, the veil or the button.
  const trigger = page.getByRole("button", { name: "Preview reference one.png" });
  const viewer = (name) => page.getByRole("dialog", { name: `Preview of ${name}` });
  const viewed = (name) => viewer(name).locator("img.image-viewer-picture");
  const naturalSize = (name) => viewed(name).evaluate((image) => [image.naturalWidth, image.naturalHeight]);
  const tool = (name) => page.getByRole("button", { name, exact: true }).click();
  assert.equal(await tiles.nth(1).getByRole("button", { name: /^Preview/ }).count(), 0);
  await trigger.hover();
  await page.waitForTimeout(200);
  await shot("attachment-hover");
  await trigger.click();
  await viewed("reference one.png").waitFor();
  assert.deepEqual(await naturalSize("reference one.png"), [480, 320]);
  await page.waitForTimeout(300);
  await shot("attachment-preview");
  await page.keyboard.press("Escape");
  await viewer("reference one.png").waitFor({ state: "detached" });
  assert.equal(await trigger.evaluate((button) => button === document.activeElement), true);
  await trigger.click();
  await viewed("reference one.png").waitFor();
  await page.mouse.click(30, 200);
  await viewer("reference one.png").waitFor({ state: "detached" });
  const poster = await picture("poster.png", "#1d2671", "#f7971e", 2400, 1500);
  await page.locator(".composer-box input[type=file]").setInputFiles([poster]);
  await tiles.nth(2).locator("img").waitFor();

  // The arrows, on screen and on the keyboard, go through every attachment; a file that isn't a picture shows as a card.
  await trigger.click();
  await viewed("reference one.png").waitFor();
  assert.equal(await page.getByRole("button", { name: "Previous attachment" }).count(), 0);
  await tool("Next attachment");
  await viewer("requirements.md").locator(".image-viewer-file").waitFor();
  assert.equal(await page.getByRole("toolbar", { name: "Edit image" }).count(), 0);
  await page.waitForTimeout(300);
  await shot("attachment-preview-file");
  await page.keyboard.press("ArrowRight");
  await viewed("poster.png").waitFor();
  assert.equal(await page.getByRole("button", { name: "Next attachment" }).count(), 0);
  assert.deepEqual(await naturalSize("poster.png"), [2400, 1500]);
  const box = await viewed("poster.png").boundingBox();
  const viewport = await page.evaluate(() => [window.innerWidth, window.innerHeight]);
  assert(box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport[0] && box.y + box.height <= viewport[1]);
  await page.waitForTimeout(300);
  await shot("attachment-preview-large");
  await page.getByRole("button", { name: "Zoom: Fit" }).click();
  await page.getByRole("menuitemradio", { name: "100%" }).click();
  await page.getByRole("button", { name: "Zoom: 100%" }).waitFor();
  assert.equal(Math.round((await viewed("poster.png").boundingBox()).width), 2400);
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await viewed("reference one.png").waitFor();

  // Markup: each tool leaves a mark, undo and redo step through them, the eraser and Delete remove one, and leaving asks first.
  await tool("Markup");
  const marks = page.locator(".image-viewer-marks > *");
  let frame = await page.locator(".image-viewer-frame").boundingBox();
  const at = (x, y) => [frame.x + frame.width * x, frame.y + frame.height * y];
  const stroke = async (from, to) => {
    await page.mouse.move(...at(...from));
    await page.mouse.down();
    await page.mouse.move(...at((from[0] + to[0]) / 2, (from[1] + to[1]) / 2), { steps: 4 });
    await page.mouse.move(...at(...to), { steps: 4 });
    await page.mouse.up();
  };
  const chooseShape = async (name) => {
    await page.getByRole("button", { name: /^Shape/ }).click();
    await page.getByRole("menuitemradio", { name }).click();
  };
  assert.equal(await page.getByRole("button", { name: "Save", exact: true }).isDisabled(), true);
  await stroke([0.1, 0.2], [0.4, 0.3]);
  await chooseShape("Rectangle");
  await stroke([0.5, 0.2], [0.9, 0.5]);
  await chooseShape("Arrow");
  await stroke([0.2, 0.8], [0.45, 0.5]);
  assert.equal(await marks.count(), 3);
  await page.getByRole("button", { name: "Color", exact: true }).click();
  await shot("attachment-markup-colors");
  await page.getByRole("listbox", { name: "Color" }).getByRole("option").nth(4).click();
  await tool("Text");
  await page.mouse.click(...at(0.55, 0.75));
  await page.keyboard.type("Move this left");
  await page.keyboard.press("Enter");
  assert.equal(await page.locator(".image-viewer-marks text").textContent(), "Move this left");
  await page.waitForTimeout(300);
  await shot("attachment-markup");
  await page.keyboard.press("ControlOrMeta+z");
  assert.equal(await marks.count(), 3);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  assert.equal(await marks.count(), 4);
  await tool("Erase markup");
  await page.mouse.click(...at(0.5, 0.35));
  assert.equal(await marks.count(), 3);
  await tool("Select");
  await page.mouse.click(...at(0.6, 0.75));
  await page.locator(".image-viewer-selection").waitFor();
  await stroke([0.6, 0.75], [0.6, 0.65]);
  await shot("attachment-markup-selected");
  await page.keyboard.press("Delete");
  assert.equal(await marks.count(), 2);
  await page.keyboard.press("Escape");
  await page.getByRole("alertdialog", { name: "Discard markup?" }).waitFor();
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).last().click();
  await page.getByRole("alertdialog").waitFor({ state: "detached" });
  assert.equal(await marks.count(), 2);
  // Saving puts a copy with the marks in it on the prompt, in the same place; the viewer stays open on it.
  await tool("Save");
  await page.getByRole("toolbar", { name: "Edit image" }).waitFor();
  await viewed("reference one.png").waitFor();
  assert.deepEqual(await naturalSize("reference one.png"), [480, 320]);
  const inked = await viewed("reference one.png").evaluate((image) => {
    const canvas = Object.assign(document.createElement("canvas"), { width: image.naturalWidth, height: image.naturalHeight });
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let count = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] === 224 && data[i + 1] === 36 && data[i + 2] === 36) count += 1;
    return count;
  });
  assert(inked > 100, `The saved picture has ${inked} pixels of the marks' red.`);
  await page.waitForTimeout(300);
  await shot("attachment-markup-saved");

  // Crop: handles resize the area, dragging inside and the arrow keys move it, it stops at the picture's edges, and Save keeps only what is in it.
  const area = async () => (await page.getByRole("group", { name: /^Crop area/ }).getAttribute("aria-label")).match(/\d+/g).map(Number);
  // The pointer moves by whole screen pixels, so a drag can land a picture pixel or so away.
  const nearArea = async (expected) => {
    const actual = await area();
    assert(actual.every((value, index) => Math.abs(value - expected[index]) <= 2), `The crop area is ${actual}, not ${expected}.`);
    return actual;
  };
  const pixel = (x, y) => viewed("reference one.png").evaluate((image, [left, top]) => {
    const context = Object.assign(document.createElement("canvas"), { width: image.naturalWidth, height: image.naturalHeight }).getContext("2d");
    context.drawImage(image, 0, 0);
    return [...context.getImageData(left, top, 1, 1).data];
  }, [x, y]);
  await tool("Crop");
  frame = await page.locator(".image-viewer-frame").boundingBox();
  assert.deepEqual(await area(), [480, 320, 0, 0]);
  assert.equal(await page.getByRole("button", { name: "Save", exact: true }).isDisabled(), true);
  await stroke([0, 0], [0.25, 0.25]);
  await nearArea([360, 240, 120, 80]);
  await stroke([1, 0.625], [0.75, 0.625]);
  await nearArea([240, 240, 120, 80]);
  await stroke([0.5, 0.5], [0.5, -0.2]);
  const [width, height, left, top] = await nearArea([240, 240, 120, 0]);
  assert.equal(top, 0);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+ArrowLeft");
  assert.deepEqual(await area(), [width - 1, height, left, 1]);
  await shot("attachment-crop");
  await page.getByRole("button", { name: "Proportions: Freeform" }).click();
  await page.getByRole("menuitemradio", { name: "Square" }).click();
  assert.deepEqual(await area(), [320, 320, 80, 0]);
  // A corner pulled along one side only still takes the other with it, inward and back out.
  await stroke([80 / 480, 0], [140 / 480, 0]);
  await nearArea([260, 260, 140, 60]);
  await stroke([140 / 480, 60 / 320], [140 / 480, 100 / 320]);
  await nearArea([220, 220, 180, 100]);
  await stroke([180 / 480, 100 / 320], [140 / 480, 100 / 320]);
  const [squareWidth, squareHeight] = await nearArea([260, 260, 140, 60]);
  assert.equal(squareWidth, squareHeight);
  for (const key of ["ArrowLeft", "ArrowUp"]) await page.keyboard.press(`Shift+${key}`);
  assert.deepEqual((await area()).slice(0, 2), [squareWidth - 2, squareHeight - 2]);
  await page.waitForTimeout(300);
  await shot("attachment-crop-square");
  await page.keyboard.press("Escape");
  await page.getByRole("toolbar", { name: "Edit image" }).waitFor();
  await tool("Crop");
  await stroke([0, 0], [0.25, 0.25]);
  const [keptWidth, keptHeight, keptLeft, keptTop] = await nearArea([360, 240, 120, 80]);
  const corner = await pixel(keptLeft + 10, keptTop + 10);
  await tool("Save");
  await page.getByRole("toolbar", { name: "Edit image" }).waitFor();
  await page.waitForFunction((kept) => document.querySelector("img.image-viewer-picture")?.naturalWidth === kept, keptWidth);
  assert.deepEqual(await naturalSize("reference one.png"), [keptWidth, keptHeight]);
  assert.deepEqual(await pixel(10, 10), corner);
  await page.waitForTimeout(300);
  await shot("attachment-crop-saved");

  // Resize: the height follows the width, and Save stores the picture at that size.
  await tool("Resize");
  await page.getByRole("textbox", { name: "Width" }).fill("240");
  const follows = Math.round(240 * keptHeight / keptWidth);
  assert.equal(await page.getByRole("textbox", { name: "Height" }).inputValue(), String(follows));
  await shot("attachment-resize");
  await tool("Save");
  await page.getByRole("toolbar", { name: "Edit image" }).waitFor();
  await page.waitForFunction(() => document.querySelector("img.image-viewer-picture")?.naturalWidth === 240);
  assert.deepEqual(await naturalSize("reference one.png"), [240, follows]);
  await tool("Close preview");
  await viewer("reference one.png").waitFor({ state: "detached" });
  assert.equal(await tiles.count(), 3);
  await page.locator('.attachment-tile img[alt="reference one.png"]').waitFor();
  assert.equal(await tiles.first().locator("img").getAttribute("alt"), "reference one.png");
  await page.getByRole("button", { name: "Remove poster.png" }).click();
  assert.equal(await tiles.count(), 2);

  await prompt().fill("Build this from the references");
  await shot("attachments");
  await page.getByRole("button", { name: "Send prompt", exact: true }).click();
  await page.waitForFunction(() => !document.querySelector(".attachment-tile"));
  const attachedPrompt = (await prompts()).at(-1).prompt;
  const storedPicture = attachedPrompt.match(/^- (.*reference one\.png)$/m)[1];
  // The edited copy went, not the original.
  assert.equal((await readFile(storedPicture)).readUInt32BE(16), 240);
  assert(storedPicture.startsWith(join(directory, "attachments")));

  // A prompt holds ten attachments; the tiles scroll instead of growing the composer. One stays for the restart below.
  const manyFiles = [firstPicture];
  for (let index = 1; index <= 11; index += 1) { manyFiles.push(join(directory, `file-${index}.csv`)); await writeFile(manyFiles[index], "a,b\n"); }
  await page.locator(".composer-box input[type=file]").setInputFiles(manyFiles);
  await waitFeedback("A prompt can hold 10 attachments.");
  assert.equal(await tiles.count(), 10);
  assert.equal(await page.getByRole("button", { name: "Attach files" }).isDisabled(), true);
  await page.waitForTimeout(400);
  await shot("attachments-full");
  for (let index = 0; index < 9; index += 1) await page.locator(".attachment-remove").last().click();
  assert.equal(await tiles.count(), 1);

  // Plan before the CLI exists: Send starts it, waits for startup, enters Plan mode (the fixture shows it late), then delivers.
  const chooseModel = async () => {
    await page.getByRole("button", { name: /Select model/ }).click();
    await page.getByRole("option", { name: "gpt-6-luna", exact: true }).click();
  };
  const choosePlan = async () => {
    await page.locator(".mode-select button").click();
    await page.getByRole("option", { name: /^Plan/ }).click();
  };
  await page.getByRole("tab", { name: "Plan first" }).click();
  await page.getByRole("heading", { name: "Start a new session" }).waitFor();
  await chooseModel();
  await choosePlan();
  await prompt().fill("Plan the first step");
  await shot("plan-before-start");
  await page.getByRole("button", { name: "Send for planning", exact: true }).click();
  await waitFeedback("Planning request handed");
  const planned = (await prompts()).at(-1);
  assert.match(planned.prompt, /Plan the first step/);
  assert.equal(planned.plan, true);
  await page.locator(".xterm-rows").getByText("Plan mode").waitFor();
  await shot("plan-after-start");
  // The composer returns to Code after a send, and sending with Code leaves Plan mode.
  await prompt().fill("Now build it");
  await page.getByRole("button", { name: "Send prompt", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".composer-feedback")?.textContent.includes("Prompt handed"));
  assert.equal((await prompts()).at(-1).plan, false);

  // A first Plan prompt waits out startup work instead of being refused.
  await page.getByRole("tab", { name: "Plan held" }).click();
  await chooseModel();
  await page.getByRole("button", { name: "Start session", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".session-pill")?.textContent.includes("Ready"));
  await choosePlan();
  await prompt().fill("Plan after startup work");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.focus());
  await page.locator(".xterm-helper-textarea").focus();
  await page.keyboard.press("Control+b");
  await page.waitForFunction(() => /working/i.test(document.querySelector(".session-pill")?.textContent ?? ""));
  await page.getByRole("button", { name: "Send for planning", exact: true }).click();
  await waitFeedback("Waiting for the CLI to be ready");
  await waitFeedback("Planning request handed");
  assert.equal((await prompts()).at(-1).plan, true);
  await page.getByRole("tab", { name: "Explain this failure." }).click();

  // Files: lazy tree, a preview tab you can edit and save (⌘S), search by name.
  await page.getByRole("radio", { name: "Files" }).click();
  const tree = page.getByRole("treegrid", { name: "Files in Composer QA" });
  await tree.getByRole("row", { name: "src" }).waitFor();
  await tree.getByRole("button", { name: "Expand src" }).click();
  await tree.getByRole("row", { name: "app.ts" }).click();
  await page.getByRole("tab", { name: "app.ts" }).waitFor();
  await page.waitForFunction(() => document.querySelector(".cm-content")?.textContent.includes("export const answer"));
  await page.locator(".cm-content").click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+End" : "Control+End");
  await page.keyboard.type("// saved from QA\n");
  await page.locator(".view-tab .dirty-dot").waitFor();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+s" : "Control+s");
  await page.waitForFunction(() => document.querySelector(".code-footer")?.textContent.includes("Saved"));
  assert.match(await readFile(join(repo, "src", "app.ts"), "utf8"), /saved from QA/);
  await page.getByRole("searchbox", { name: "Find files" }).fill("notes");
  await page.getByRole("grid", { name: "Matching files" }).getByRole("row", { name: /notes\.md/ }).waitFor();
  await page.getByRole("searchbox", { name: "Find files" }).fill("");
  await shot("file-view");

  // Source control for the workspace checkout: list changes, commit them all.
  await page.getByRole("radio", { name: "Source control" }).click();
  const changes = page.getByRole("grid", { name: "Changes" });
  await changes.getByRole("row", { name: /tracked\.txt/ }).waitFor();
  assert.match(await changes.getByRole("row", { name: /notes\.md/ }).innerText(), /U/);
  // A change opens as a diff against the last commit.
  await changes.getByRole("row", { name: /tracked\.txt/ }).click();
  await page.getByRole("tab", { name: "tracked.txt" }).waitFor();
  await page.waitForFunction(() => document.querySelector(".code-footer")?.textContent.includes("diff vs last commit"));
  await shot("source-control");
  await page.getByRole("textbox", { name: "Commit message" }).fill("QA commit");
  // The fourth is .dimsum/.gitignore, left by moving this profile's "only me" instructions to .dimsum/instructions.local.json.
  await changes.getByRole("row", { name: /\.gitignore/ }).waitFor();
  await page.getByRole("button", { name: "Commit 4 changes" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Commit", exact: true }).click();
  await page.getByText("No uncommitted changes.").waitFor();
  assert.equal(git("log", "-1", "--format=%s").trim(), "QA commit");

  // Instructions come in three layers: everywhere (the person's own), shared in the repo (checked in), and only me here.
  // The composed prompt is read from what the CLI received; the draft is put back so the next check starts from it.
  const previewText = async () => {
    const draft = await prompt().inputValue();
    if (!draft) await prompt().fill("Composed prompt check");
    const before = (await prompts()).length;
    await page.getByRole("button", { name: /^Send (prompt|for planning)$/ }).click();
    await page.waitForFunction(() => !document.querySelector(".composer-feedback")?.textContent.includes("Delivering"));
    await expect_(async () => (await prompts()).length > before);
    const text = (await prompts()).at(-1).prompt;
    await prompt().fill(draft);
    return text;
  };
  const openInstructions = () => page.getByRole("button", { name: /^Instructions/ }).click();
  await page.getByRole("tab", { name: "Explain this failure." }).locator(".view-tab-title").click();
  await prompt().waitFor();
  await openInstructions();
  // Only layers other than Everywhere are marked, so a shared instruction says where it comes from.
  const teamSwitch = page.getByRole("switch", { name: /Follow the team style.*Shared in Composer QA/ });
  assert.equal(await teamSwitch.isChecked(), false);
  assert.equal(await page.getByRole("switch", { name: /Open PR.*Shared/ }).count(), 0);
  await page.getByText("Follow the team style", { exact: true }).click();
  assert.equal(await teamSwitch.isChecked(), true);
  await shot("instructions-popover-tags");
  await page.keyboard.press("Escape");
  let composed = await previewText();
  assert(composed.indexOf(SHARED_TEXT) > composed.indexOf(OPEN_PR), "shared instructions follow global ones");
  assert(composed.indexOf(SHARED_TEXT) < composed.indexOf("Explain the tradeoffs."), "personal instructions come last");

  await openInstructions();
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  const manager = page.getByRole("dialog", { name: "Settings" });
  const summary = manager.locator(".instructions-summary");
  assert.equal(await summary.innerText(), "In Composer QA, the composer offers 7 instructions: 5 everywhere, 1 shared, 1 only yours.");
  const everywhere = manager.getByRole("grid", { name: "Everywhere" });
  const sharedList = manager.getByRole("grid", { name: "Shared in Composer QA" });
  const onlyMe = manager.getByRole("grid", { name: "Only me in Composer QA" });
  for (const label of ["Create issue", "Open PR", "Write report", "Unit tests", "Test focus"]) await everywhere.getByRole("row", { name: label }).waitFor();
  await sharedList.getByRole("row", { name: "Follow the team style" }).waitFor();
  await onlyMe.getByRole("row", { name: "Explain the tradeoffs." }).waitFor();
  await shot("instructions-manager");

  // A global instruction can be turned off for this repo alone.
  const writeReport = everywhere.getByRole("row", { name: "Write report" });
  assert.equal(await writeReport.getByRole("switch", { name: "On in Composer QA" }).isChecked(), true);
  await writeReport.locator(".instruction-row-switch").click();
  await everywhere.getByRole("row", { name: "Write report" }).getByText("Off in Composer QA").waitFor();
  assert.equal(await summary.innerText(), "In Composer QA, the composer offers 6 instructions: 4 everywhere, 1 shared, 1 only yours. 1 turned off here.");

  // Former built-ins are ordinary instructions: edit one.
  const EDITED_PR = "Open a draft pull request and link it in your reply.";
  await everywhere.getByRole("row", { name: "Open PR" }).click();
  await manager.getByRole("textbox", { name: "Appended text" }).fill(EDITED_PR);
  await manager.getByRole("button", { name: "Save instruction" }).click();

  // An edit never overwrites a shared instruction someone else changed while the form was open.
  await sharedList.getByRole("row", { name: "Follow the team style" }).click();
  const original = await readFile(sharedFile, "utf8");
  const changedElsewhere = original.replace(SHARED_TEXT, "Follow the style guide an agent just rewrote.");
  await writeFile(sharedFile, changedElsewhere);
  await page.waitForTimeout(800); // The watch reloads the file.
  await manager.getByRole("textbox", { name: "Label" }).fill("My stale edit");
  await manager.getByRole("button", { name: "Save instruction" }).click();
  await manager.getByRole("alert").filter({ hasText: "changed in .workbench/instructions.json while you were editing" }).waitFor();
  assert.equal(await readFile(sharedFile, "utf8"), changedElsewhere);
  await writeFile(sharedFile, original);
  await page.waitForTimeout(800);

  // Moving one into the shared layer writes it to the checked-in file, readable and stable for review.
  // It keeps its id, so having turned it off in this repo still applies there.
  await everywhere.getByRole("row", { name: "Create issue" }).locator(".instruction-row-switch").click();
  await everywhere.getByRole("row", { name: "Create issue" }).click();
  await manager.getByRole("radio", { name: "Shared in repo" }).click();
  await manager.getByText("Saved to .dimsum/instructions.json in Composer QA. Commit it to share it with everyone who works there.", { exact: false }).waitFor();
  await manager.getByRole("button", { name: "Save instruction" }).click();
  await sharedList.getByRole("row", { name: "Create issue" }).waitFor();
  await everywhere.getByRole("row", { name: "Create issue" }).waitFor({ state: "detached" });
  await sharedList.getByRole("row", { name: "Create issue" }).getByText("Off in Composer QA").waitFor();
  await sharedList.getByRole("row", { name: "Create issue" }).locator(".instruction-row-switch").click();
  const written = await readFile(dimsumShared, "utf8");
  assert.deepEqual(JSON.parse(written).instructions.map((option) => option.id), ["team-style", "create-issue"]);
  assert.match(written, /^\{\n {2}"version": 1,\n {2}"instructions": \[\n/);

  // A personal instruction only for this repo.
  await manager.getByRole("button", { name: "Add to Only me in Composer QA" }).click();
  await manager.getByRole("textbox", { name: "Label" }).fill("Mention the ticket");
  await manager.getByRole("textbox", { name: "Appended text" }).fill("Mention QA-1 in the summary.");
  await manager.getByText("On by default", { exact: true }).click();
  await manager.getByRole("button", { name: "Add instruction" }).click();
  await onlyMe.getByRole("row", { name: "Mention the ticket" }).waitFor();

  // A deleted default can be restored.
  await everywhere.getByRole("row", { name: "Write report" }).click();
  await manager.getByRole("button", { name: "Delete instruction" }).click();
  // Deleting rewrites ~/.dimsum/instructions.json, so the row goes once the file is saved.
  await everywhere.getByRole("row", { name: "Write report" }).waitFor({ state: "detached" });
  await manager.getByRole("button", { name: "Restore 1 default instruction" }).click();
  await everywhere.getByRole("row", { name: "Write report" }).waitFor();
  // One rewritten into a different instruction gets an id of its own, so it isn't mistaken for the default.
  await everywhere.getByRole("row", { name: "Write report" }).click();
  await manager.getByRole("textbox", { name: "Label" }).fill("Skip the review page");
  await manager.getByRole("textbox", { name: "Appended text" }).fill("Don't add a review page.");
  await manager.getByRole("radio", { name: "Shared in repo" }).click();
  await manager.getByRole("button", { name: "Save instruction" }).click();
  await sharedList.getByRole("row", { name: "Skip the review page" }).waitFor();
  await everywhere.getByRole("row", { name: "Write report" }).waitFor({ state: "detached" });
  assert.match(JSON.parse(await readFile(dimsumShared, "utf8")).instructions.at(-1).id, /^instruction-/);
  await manager.getByRole("button", { name: "Restore 1 default instruction" }).click();
  await everywhere.getByRole("row", { name: "Write report" }).waitFor();
  // The same within one layer, in the same place.
  await everywhere.getByRole("row", { name: "Write report" }).click();
  await manager.getByRole("textbox", { name: "Label" }).fill("Thank the reviewer");
  await manager.getByRole("textbox", { name: "Appended text" }).fill("Thank the reviewer.");
  await manager.getByRole("button", { name: "Save instruction" }).click();
  await everywhere.getByRole("row", { name: "Thank the reviewer" }).waitFor();
  assert.equal(await everywhere.getByRole("row", { name: "Write report" }).count(), 0);
  await manager.getByRole("button", { name: "Restore 1 default instruction" }).click();
  await everywhere.getByRole("row", { name: "Write report" }).waitFor();
  await shot("instructions-manager-edited");
  await manager.getByRole("button", { name: "Done", exact: true }).click();

  composed = await previewText();
  assert(composed.includes(EDITED_PR) && !composed.includes(OPEN_PR), "the edited global instruction is used");
  assert(composed.includes(SHARED_TEXT));
  assert(composed.trimEnd().endsWith("Explain the tradeoffs.\n\nMention QA-1 in the summary."), composed);

  // An unreadable shared file is reported in the manager and contributes nothing.
  await writeFile(dimsumShared, "{ not json");
  await openInstructions();
  await page.getByRole("switch", { name: /Follow the team style/ }).waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  await manager.getByRole("alert").filter({ hasText: "Couldn’t read .dimsum/instructions.json" }).waitFor();
  assert.equal(await manager.getByRole("button", { name: "Add to Shared in Composer QA" }).isDisabled(), true);
  await shot("instructions-invalid-file");
  await manager.getByRole("button", { name: "Done", exact: true }).click();
  assert(!(await previewText()).includes(SHARED_TEXT));
  // Move a selected instruction out of its dropdown. Its selection survives and contributes once.
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await manager.getByRole("tab", { name: "Prompt composer" }).click();
  await manager.getByRole("tab", { name: "Layout" }).click();
  await manager.getByRole("button", { name: "Pin Open PR" }).click();
  await manager.getByRole("button", { name: "Done", exact: true }).click();
  await manager.waitFor({ state: "detached" });
  const pinned = page.getByTestId("composer").locator(".toolbar-item").filter({ hasText: "Open PR" });
  assert(await pinned.getByRole("switch").isChecked());
  assert.equal((await previewText()).split(EDITED_PR).length, 2);
  await pinned.getByText("Open PR").click();
  assert(!(await previewText()).includes(EDITED_PR));
  // Reading the composed prompt sent it, which cleared the attachments; one goes back for the restart below.
  await page.locator(".composer-box input[type=file]").setInputFiles([firstPicture]);
  await page.locator('.attachment-tile img[alt="reference one.png"]').waitFor();
  // Check all open views, including tabs in overflow. The old Active views panel is gone.
  const savedWorkspace = JSON.parse(await readFile(join(directory, "workbench-state.json"), "utf8")).workspaces[0];
  assert.deepEqual(savedWorkspace.views.filter((view) => view.type === "file").map((view) => view.title), ["app.ts", "tracked.txt"]);
  // Resuming stays in the checkout, where the CLI's earlier conversations are, even with New worktree chosen.
  await page.getByRole("tab", { name: "Other" }).click();
  await page.getByRole("radio", { name: /New worktree/ }).click();
  const worktrees = git("worktree", "list");
  await page.getByRole("button", { name: "Resume previous…" }).click();
  await page.locator(".terminal-card").waitFor();
  assert.equal(git("worktree", "list"), worktrees);

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1100, 760));
  for (let index = 0; index < 5; index += 1) {
    await page.getByRole("button", { name: "Create view" }).click();
    await page.getByRole("menuitem", { name: /Agent session/ }).click();
  }
  await page.locator(".tab-overflow").waitFor();
  await page.locator(".tab-overflow").click();
  assert((await page.getByRole("menu", { name: "More views" }).getByRole("menuitem").count()) >= 1);
  await shot("tab-overflow");
  await page.keyboard.press("Escape");

  // Layout persists across restart.
  await page.getByRole("button", { name: "Hide sidebar" }).click();
  await page.getByRole("button", { name: "Show sidebar" }).waitFor();
  await page.waitForTimeout(400);
  assert.deepEqual(errors, []);
  await page.getByRole("button", { name: "Show sidebar" }).click();
  await page.getByRole("treegrid", { name: "Workspaces" }).getByRole("row", { name: /Explain this failure\./ }).click();
  await prompt().waitFor();
  await page.getByRole("button", { name: "Hide sidebar" }).click();
  await page.getByRole("button", { name: "Show sidebar" }).waitFor();
  await page.waitForTimeout(400);
  // Typed right before quitting: the save on close has to catch it.
  await prompt().fill("Keep this draft");
  await app.close();
  let launchesBefore = (await launches()).length;
  // The CLI logs its launch a moment after the terminal appears; the pause also catches any launch that shouldn't happen.
  const settledLaunches = async (expected) => {
    for (let waited = 0; waited < 5000 && (await launches()).length < expected; waited += 100) await page.waitForTimeout(100);
    await page.waitForTimeout(600);
    assert.equal((await launches()).length, expected);
    return (await launches()).at(-1);
  };
  // Every session here ran in the checkout, so none can safely take "the latest" conversation there: the CLI's picker asks.
  const assertResumed = (launched) => {
    assert.equal(launched.argv[0], "resume");
    assert.equal(launched.argv.includes("--last"), false);
    assert.equal(launched.cwd, first.cwd);
    assert.equal(launched.argv.includes("--model"), false);
  };
  const restoredRow = () => page.getByRole("treegrid", { name: "Workspaces" }).getByRole("row", { name: /Explain this failure\./ });
  // Selected without a click (arrow keys), so the pane stays.
  const arrowToSaved = async () => {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.focus());
    await page.getByRole("tab", { name: "Other" }).focus();
    await page.waitForTimeout(150);
    await page.keyboard.press("ArrowLeft");
    await page.getByRole("heading", { name: "Resume this session" }).waitFor();
  };
  await mkdir(join(directory, "attachments", "closed-view"), { recursive: true });
  page = await launch();
  await page.getByRole("button", { name: "Show sidebar" }).click();
  // The tab the app opens on resumes by itself, in its folder, with its composer intact; nothing else starts.
  await page.locator(".terminal-card").waitFor();
  assertResumed(await settledLaunches(launchesBefore + 1));
  assert.equal(await prompt().inputValue(), "Keep this draft");
  // A draft's attachment survives the restart; the folder of a view that no longer exists does not.
  await page.locator('.attachment-tile img[alt="reference one.png"]').waitFor();
  await page.waitForFunction(() => document.querySelector(".attachment-tile img")?.naturalWidth > 0);
  assert.equal(await stat(join(directory, "attachments", "closed-view")).then(() => true, () => false), false);

  // A saved session that isn't the one the app opens on waits, with its composer intact, until it's clicked.
  await page.getByRole("tab", { name: "Other" }).click();
  await page.waitForTimeout(400);
  await app.close();
  launchesBefore = (await launches()).length;
  page = await launch();
  await page.getByRole("heading", { name: "Start a new session" }).waitFor();
  await restoredRow().waitFor();
  assert.match(await restoredRow().locator(".session-row-content").getAttribute("title"), /Resumable · Codex/);
  await settledLaunches(launchesBefore);
  await arrowToSaved();
  await page.locator('.attachment-tile img[alt="reference one.png"]').waitFor();
  assert.equal(await prompt().inputValue(), "Keep this draft");
  await settledLaunches(launchesBefore);
  await shot("resume-pane");
  await page.getByRole("tab", { name: "Explain this failure." }).locator(".view-tab-title").click();
  await page.locator(".terminal-card").waitFor();
  assertResumed(await settledLaunches(launchesBefore + 1));
  assert.equal(await prompt().inputValue(), "Keep this draft");

  // Sending from the resume pane continues the conversation too, instead of starting a new one.
  await page.getByRole("tab", { name: "Other" }).click();
  await page.waitForTimeout(400);
  await app.close();
  launchesBefore = (await launches()).length;
  page = await launch();
  await page.getByRole("heading", { name: "Start a new session" }).waitFor();
  await arrowToSaved();
  await prompt().fill("Sent while waiting to resume");
  await page.getByRole("button", { name: "Send prompt", exact: true }).click();
  await waitFeedback("Prompt handed");
  assertResumed(await settledLaunches(launchesBefore + 1));
  assert.match((await prompts()).at(-1).prompt, /Sent while waiting to resume/);
  assert.equal(await page.locator(".attachment-tile").count(), 0);

  // A conversation the CLI can't reopen fails in the terminal; starting over from there keeps what was typed.
  await page.waitForTimeout(400);
  await prompt().fill("A different idea");
  await page.waitForTimeout(400);
  await app.close();
  await writeFile(`${log}.no-conversations`, "");
  page = await launch();
  await page.locator(".terminal-card").waitFor();
  await page.getByRole("button", { name: "Start new session" }).click();
  await page.getByRole("heading", { name: "Start a new session" }).waitFor();
  assert.equal(await prompt().inputValue(), "A different idea");
  console.log("Composer QA passed. Artifacts:", directory);
} finally { if (app) await app.close(); console.log("QA artifacts:", directory); }
