// Deterministic Claude Code stand-in for lifecycle QA; no model calls. It draws Claude's input prompt and runs the hooks
// it is given through --settings the way Claude Code does (`sh -c`, the event's JSON on stdin), so status can come
// from hooks while the screen alone would say something else.
//   QUIET       a spinner for 0.3 s, then working with none on screen for 2.5 s, then Stop
//   BLOCKED     another UserPromptSubmit hook rejects the prompt: no turn runs, no Stop
//   CONTINUE    another Stop hook keeps the turn going: Stop at 0.5 s, the spinner stays until 2 s, then Stop again
//   PERMISSION  a permission request with nothing on screen that reads as a question; any key answers it
//   APPROVED    another PermissionRequest hook approves the tool: the spinner stays while it runs for 3 s, then Stop
//   INTERRUPT   a spinner for 0.3 s, then working with none on screen, and no Stop after Esc (as Claude Code does)
//   EDIT        runs Write on notes.txt (PreToolUse names the file): appends a line to it and creates made.txt, then Stop
//   otherwise   a spinner for 0.7 s, then Stop
// With FIXTURE_TRANSCRIPT set (and CLAUDE_CONFIG_DIR, so the person's ~/.claude is never written), it also keeps a
// transcript the way Claude Code does, named by --session-id and in every hook's `transcript_path`: each prompt, a
// reply, and for EDIT a to-do list, the two Write calls with their results, and a Read of look.png when the folder has one.
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { setTimeout } from "node:timers";

// The model list and one-shot runs use -p; this fixture offers neither.
if (process.argv.includes("-p")) process.exit(1);

const argv = process.argv.slice(2);
const settings = argv.flatMap((arg, index) => (argv[index - 1] === "--settings" ? [arg] : []));
const merged = settings.length ? JSON.parse(settings.at(-1)) : {};
// What a tool the agent runs inherits: the channel, its token and PATH (with dimsum on it), so QA can run dimsum as the agent would.
const { DIMSUM_AGENT_CHANNEL: channel, DIMSUM_AGENT_TOKEN: token, PATH: path } = process.env;
appendFileSync(process.env.LIFECYCLE_QA_LOG, JSON.stringify({ type: "launch", settingsFlags: settings.length, keys: Object.keys(merged), hookEvents: Object.keys(merged.hooks ?? {}),
  env: { channel, token, path } }) + "\n");

// The conversation it was told to start (--session-id) or go on with (--resume).
const conversation = ["--session-id", "--resume"].flatMap((flag) => argv.includes(flag) ? [argv[argv.indexOf(flag) + 1]] : [])[0];
const transcript = process.env.FIXTURE_TRANSCRIPT && process.env.CLAUDE_CONFIG_DIR
  ? join(process.env.CLAUDE_CONFIG_DIR, "projects", process.cwd().replace(/[^a-zA-Z0-9]/g, "-"), `${conversation || "fixture"}.jsonl`) : undefined;
if (transcript) mkdirSync(join(transcript, ".."), { recursive: true });
let last = null;
const record = (type, content, extra = {}) => {
  if (!transcript) return;
  const uuid = randomUUID();
  appendFileSync(transcript, JSON.stringify({ parentUuid: last, isSidechain: false, type, uuid, timestamp: new Date().toISOString(), sessionId: "fixture", message: { role: type, content }, ...extra }) + "\n");
  last = uuid;
};
const said = (text) => record("assistant", [{ type: "text", text }]);
const used = (id, name, input) => record("assistant", [{ type: "tool_use", id, name, input }]);
const returned = (id, toolUseResult) => record("user", [{ type: "tool_result", tool_use_id: id, content: "ok" }], { toolUseResult });

let chain = Promise.resolve();
// One after another, as Claude Code waits for each synchronous hook.
const fire = (event, extra = {}) => {
  chain = chain.then(() => log({ type: "hook", event })).then(() => Promise.all((merged.hooks?.[event] ?? []).flatMap((group) => group.hooks).filter((hook) => hook.type === "command").map((hook) => new Promise((resolve) => {
    const child = spawn("/bin/sh", ["-c", hook.command], { stdio: ["pipe", "ignore", "ignore"] });
    child.on("exit", resolve);
    child.stdin.end(JSON.stringify({ session_id: "fixture", hook_event_name: event, cwd: process.cwd(), permission_mode: "default", ...(transcript ? { transcript_path: transcript } : {}), ...extra }));
  }))));
  return chain;
};

process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
const screen = (text) => process.stdout.write(`\x1b[2J\x1b[H\x1b[?2004hClaude fixture\r\n\r\n${text}`);
const ready = () => screen("❯ ");
let pending = "", prompt = "", waiting = false;
const log = (entry) => appendFileSync(process.env.LIFECYCLE_QA_LOG, JSON.stringify(entry) + "\n");

ready();
await fire("SessionStart", { source: "startup" });
process.stdin.on("data", (data) => {
  if (data === "\x1b" || data === "\x03") { log({ type: "interrupt" }); pending = ""; prompt = ""; ready(); return; }
  if (waiting) {
    waiting = false;
    void fire("PostToolUse", { tool_name: "Bash" });
    setTimeout(() => void fire("Stop"), 1500);
    return;
  }
  // eslint-disable-next-line no-control-regex
  pending += data.replace(/\x1b\[<\d+;\d+;\d+[Mm]/g, "");
  const start = pending.indexOf("\x1b[200~");
  const end = pending.indexOf("\x1b[201~");
  if (start >= 0 && end >= start) {
    prompt = pending.slice(start + 6, end);
    pending = pending.slice(end + 6);
    screen("❯ pasted draft");
  }
  if (!pending.includes("\r") || !prompt) return;
  const sent = prompt;
  pending = ""; prompt = "";
  log({ type: "prompt", prompt: sent });
  record("user", sent, { origin: { kind: "human" }, promptSource: "typed" });
  ready();
  void fire("UserPromptSubmit", { prompt: sent }).then(() => {
    const spin = () => screen("✻ Thinking… (esc to interrupt)\r\n❯ ");
    if (sent.includes("QUIET")) { spin(); setTimeout(ready, 300); setTimeout(() => void fire("Stop"), 2800); }
    else if (sent.includes("BLOCKED")) screen("  ⎿  Prompt blocked by a hook\r\n❯ ");
    else if (sent.includes("CONTINUE")) {
      spin();
      setTimeout(() => void fire("Stop").then(() => log({ type: "stop-overruled" })), 500);
      setTimeout(() => { ready(); void fire("Stop"); }, 2000);
    }
    else if (sent.includes("PERMISSION")) { waiting = true; void fire("PreToolUse", { tool_name: "Bash" }).then(() => fire("PermissionRequest", { tool_name: "Bash" })); }
    else if (sent.includes("APPROVED")) {
      spin();
      void fire("PreToolUse", { tool_name: "Bash" }).then(() => fire("PermissionRequest", { tool_name: "Bash" }));
      setTimeout(() => { ready(); void fire("PostToolUse", { tool_name: "Bash" }).then(() => fire("Stop")); }, 3000);
    }
    else if (sent.includes("EDIT")) {
      spin();
      said("I'll add a line to `notes.txt` and make **made.txt**.");
      used("todo-1", "TodoWrite", { todos: [{ content: "Edit notes.txt", status: "in_progress", activeForm: "Editing notes.txt" }, { content: "Make made.txt", status: "pending", activeForm: "Making made.txt" }] });
      if (existsSync("look.png")) { used("read-1", "Read", { file_path: join(process.cwd(), "look.png") }); returned("read-1", { type: "image" }); }
      used("write-1", "Write", { file_path: join(process.cwd(), "notes.txt"), content: "…" });
      void fire("PreToolUse", { tool_name: "Write", tool_input: { file_path: join(process.cwd(), "notes.txt"), content: "…" } }).then(() => {
        appendFileSync("notes.txt", "edited by the agent\n");
        writeFileSync("made.txt", "made by the agent\n");
        returned("write-1", { type: "update", filePath: join(process.cwd(), "notes.txt"), structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: [" original", "+edited by the agent"] }] });
        used("write-2", "Write", { file_path: join(process.cwd(), "made.txt"), content: "made by the agent\n" });
        returned("write-2", { type: "create", filePath: join(process.cwd(), "made.txt"), content: "made by the agent\n", structuredPatch: [] });
        used("bash-1", "Bash", { command: "npm test -- --watch=false", description: "Run the tests" });
        record("user", [{ type: "tool_result", tool_use_id: "bash-1", content: "1 failing", is_error: true }]);
        used("todo-2", "TodoWrite", { todos: [{ content: "Edit notes.txt", status: "completed", activeForm: "Editing notes.txt" }, { content: "Make made.txt", status: "completed", activeForm: "Making made.txt" }] });
        return fire("PostToolUse", { tool_name: "Write" });
      }).then(() => setTimeout(() => { said("Done. I added a line to `notes.txt` and made `made.txt`.\n\n- one test still fails\n- see [the docs](https://example.com/docs)"); ready(); void fire("Stop"); }, 500));
    }
    else if (sent.includes("TASKS")) {
      // Two tasks made, one finished, then both deleted: the list is there while the turn runs and gone by its end.
      spin();
      used("task-1", "TaskCreate", { subject: "Check the notes", description: "…" });
      returned("task-1", { task: { id: "1", subject: "Check the notes" } });
      used("task-2", "TaskCreate", { subject: "Tidy up", description: "…" });
      returned("task-2", { task: { id: "2", subject: "Tidy up" } });
      used("task-3", "TaskUpdate", { taskId: "1", status: "completed" });
      returned("task-3", { success: true, taskId: "1" });
      setTimeout(() => {
        used("task-4", "TaskUpdate", { taskId: "1", status: "deleted" });
        returned("task-4", { success: true, taskId: "1" });
        used("task-5", "TaskUpdate", { taskId: "2", status: "deleted" });
        returned("task-5", { success: true, taskId: "2" });
        said("The task list is cleared.");
        ready(); void fire("Stop");
      }, 2500);
    }
    else if (sent.includes("INTERRUPT")) { spin(); setTimeout(ready, 300); /* no Stop follows an interrupt */ }
    else { spin(); setTimeout(() => { said(`Fixture reply to: ${sent.slice(0, 60)}`); ready(); void fire("Stop"); }, 700); }
  });
});
