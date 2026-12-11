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
import { appendFileSync, writeFileSync } from "node:fs";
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

let chain = Promise.resolve();
// One after another, as Claude Code waits for each synchronous hook.
const fire = (event, extra = {}) => {
  chain = chain.then(() => log({ type: "hook", event })).then(() => Promise.all((merged.hooks?.[event] ?? []).flatMap((group) => group.hooks).filter((hook) => hook.type === "command").map((hook) => new Promise((resolve) => {
    const child = spawn("/bin/sh", ["-c", hook.command], { stdio: ["pipe", "ignore", "ignore"] });
    child.on("exit", resolve);
    child.stdin.end(JSON.stringify({ session_id: "fixture", hook_event_name: event, cwd: process.cwd(), permission_mode: "default", ...extra }));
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
      void fire("PreToolUse", { tool_name: "Write", tool_input: { file_path: join(process.cwd(), "notes.txt"), content: "…" } }).then(() => {
        appendFileSync("notes.txt", "edited by the agent\n");
        writeFileSync("made.txt", "made by the agent\n");
        return fire("PostToolUse", { tool_name: "Write" });
      }).then(() => setTimeout(() => { ready(); void fire("Stop"); }, 500));
    }
    else if (sent.includes("INTERRUPT")) { spin(); setTimeout(ready, 300); /* no Stop follows an interrupt */ }
    else { spin(); setTimeout(() => { ready(); void fire("Stop"); }, 700); }
  });
});
