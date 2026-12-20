// Terminal frames based on Copilot CLI 1.0.114. The fixture does not launch a model.
import { appendFileSync, mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { setTimeout } from "node:timers";

const log = (entry) => appendFileSync(process.env.COPILOT_QA_LOG, JSON.stringify(entry) + "\n");
const args = process.argv.slice(2);
// The model list DimSum reads in the background, in the shape `copilot help config` prints it.
if (args[0] === "help" && args[1] === "config") {
  process.stdout.write('Configuration Settings:\n\n  `model`: AI model to use for Copilot CLI.\n    - "qa-copilot-model"\n    - "qa-other-model"\n\n  `contextTier`: context window tier.\n');
  process.exit(0);
}
log({ type: "launch", args, cwd: process.cwd() });
// With COPILOT_HOME set (so the person's ~/.copilot is never written), the session keeps its events the way Copilot
// does: session-state/<id>/events.jsonl, one event for each message and tool call.
const session = args.find((arg) => /^--(session-id|resume)=/.test(arg))?.split("=")[1];
const events = process.env.COPILOT_HOME && session ? join(process.env.COPILOT_HOME, "session-state", session, "events.jsonl") : undefined;
if (events) mkdirSync(join(events, ".."), { recursive: true });
const event = (type, data) => { if (events) appendFileSync(events, JSON.stringify({ type, data, id: randomUUID(), timestamp: new Date().toISOString(), parentId: null }) + "\n"); };

const write = (text) => process.stdout.write(text);
const at = (row, column = 1) => `\x1b[${row};${column}H`;
const state = (value) => write(`\x1b]7501;state=${value}:app=copilot\x07`);
let mode = args.includes("--resume") ? "picker" : "trust";
let editor = "", input = "", pasting = false, cursorOnFirstLine = false;
function draw() {
  const rows = process.stdout.rows;
  write("\x1b[2J\x1b[H [Current]  Sessions   Issues   Pull requests   Gists");
  if (mode === "trust" || mode === "picker" || mode === "permission") {
    const heading = { trust: "Confirm folder trust", picker: "Resume a session", permission: "Allow once or always?" }[mode];
    write(at(rows - 4) + `╭──────────────────────────╮\r\n│ ${heading}\r\n│ ❯ 1. Continue\r\n│ ↑/↓ to navigate · enter to select\r\n╰──────────────────────────╯` + at(rows - 2, 5));
    return;
  }
  const lines = editor.split("\n");
  const rule = "─".repeat(Math.min(process.stdout.columns, 72));
  if (mode === "signed-out") write(at(rows - 4) + "Please use /login to sign in to use Copilot");
  write(at(rows - lines.length - 2) + [rule, ...lines.map((line, i) => `${i ? "  " : "❯ "}${line}`), rule,
    mode === "working" ? " ◎ Working ctrl+c interrupt" : " Interactive · Manual Approval · / commands"].join("\r\n")
    + (cursorOnFirstLine ? at(rows - 1 - lines.length, 3) : at(rows - 2, 3 + (lines.at(-1)?.length ?? 0))));
}

process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
write("\x1b[?1049h\x1b[?2004h");
state("idle");
draw();
process.stdout.on("resize", draw);
process.stdin.on("data", (chunk) => {
  if (mode === "trust" || mode === "picker" || mode === "permission") {
    log({ type: "decision-input", mode, chunk });
    if (chunk === "\r") { mode = mode === "trust" && !args.some((arg) => arg.startsWith("--resume=")) ? "signed-out" : "ready"; state("idle"); draw(); }
    return;
  }
  if (mode === "signed-out") {
    log({ type: "decision-input", mode, chunk });
    if (chunk === "\r") { mode = "ready"; draw(); }
    return;
  }
  if (mode === "working") {
    if (chunk === "\x03") { log({ type: "interrupt" }); mode = "ready"; state("done"); draw(); }
    return;
  }
  if (chunk === "d") { editor = "\nNative draft"; cursorOnFirstLine = true; draw(); return; }
  if (chunk === "\x03" && cursorOnFirstLine) { editor = ""; cursorOnFirstLine = false; draw(); return; }
  input += chunk;
  if (input.startsWith("\x1b[200~")) { pasting = true; input = input.slice(6); }
  if (pasting) {
    const end = input.indexOf("\x1b[201~");
    if (end === -1) return;
    editor = input.slice(0, end);
    input = input.slice(end + 6);
    pasting = false;
    draw();
  }
  if (input === "\r" && editor) {
    log({ type: "prompt", prompt: editor });
    event("user.message", { content: editor, transformedContent: editor, attachments: [] });
    event("user.message", { content: "What you remember about this folder", source: "memory" });
    event("tool.execution_start", { toolCallId: "call-todo", toolName: "update_todo", arguments: { todos: "- [x] Read the README\n- [ ] Run the tests" } });
    // A subagent's own steps and checklist, which are not the session's.
    event("tool.execution_start", { toolCallId: "call-sub-todo", toolName: "update_todo", parentToolCallId: "call-task", arguments: { todos: "- [ ] A subagent's own step" } });
    event("tool.execution_start", { toolCallId: "call-sub-bash", toolName: "bash", parentToolCallId: "call-task", arguments: { command: "ls" } });
    event("tool.execution_start", { toolCallId: "call-view", toolName: "view", arguments: { path: join(process.cwd(), "README.md") } });
    event("tool.execution_complete", { toolCallId: "call-view", success: true });
    event("tool.execution_start", { toolCallId: "call-edit", toolName: "edit", arguments: { path: join(process.cwd(), "README.md"), old_str: "one", new_str: "one\ntwo" } });
    event("tool.execution_complete", { toolCallId: "call-edit", success: true });
    event("tool.execution_start", { toolCallId: "call-bash", toolName: "bash", arguments: { command: "npm test", description: "Run the tests" } });
    event("tool.execution_complete", { toolCallId: "call-bash", success: true, shellExecution: { exitCode: 1 } });
    event("assistant.message", { content: "Copilot fixture reply", toolRequests: [] });
    const permission = editor.startsWith("Permission fixture");
    editor = "";
    mode = "working";
    state("working");
    draw();
    if (permission) setTimeout(() => { mode = "permission"; draw(); }, 350);
  }
  if (!pasting) input = "";
});
