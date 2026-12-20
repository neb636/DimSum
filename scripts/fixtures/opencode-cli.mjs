// Terminal frames based on OpenCode 2.5.0's minimal interface (`opencode mini`). The fixture does not launch a model.
import { appendFileSync, readFileSync } from "node:fs";
import { setTimeout } from "node:timers";
import { URLSearchParams } from "node:url";

const log = (entry) => appendFileSync(process.env.OPENCODE_QA_LOG, JSON.stringify(entry) + "\n");
const args = process.argv.slice(2);
// The model list DimSum reads in the background, in the shape OpenCode's service answers `GET /api/model`.
if (args.join(" ") === "api GET /api/model") {
  const variants = (...ids) => ids.map((id) => ({ id, settings: { reasoningEffort: id } }));
  process.stdout.write(JSON.stringify({ location: { directory: "/tmp" }, data: [
    { id: "qa-model", providerID: "qa", type: "chat", name: "QA Model", enabled: true, variants: variants("low", "high", "max") },
    { id: "qa-plain", providerID: "qa", type: "chat", name: "QA Plain", enabled: true, variants: [] },
    { id: "qa-embed", providerID: "qa", type: "embedding", name: "QA Embedding", enabled: true, variants: [] },
  ] }));
  process.exit(0);
}
// Conversations DimSum lists for a folder, through the same service.
if (args[0] === "api" && args[1] === "GET" && args[2]?.startsWith("/api/session?")) {
  process.stdout.write(JSON.stringify({ data: [], cursor: { previous: null, next: null } }));
  process.exit(0);
}
// A session's messages, newest first, in the shape the service answers `GET /api/session/<id>/message`: for each
// prompt this log has, the person's message and an assistant's with a reply and a command it ran. A page holds
// `limit` of them, and its cursor names where the next older page starts.
if (args[0] === "api" && args[1] === "GET" && /^\/api\/session\/[\w-]+\/message\?/.test(args[2] ?? "")) {
  const query = new URLSearchParams(args[2].split("?")[1]);
  const limit = Number(query.get("limit") ?? 50), from = Number(query.get("cursor") ?? 0);
  const prompts = readFileSync(process.env.OPENCODE_QA_LOG, "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter((entry) => entry.type === "prompt");
  const data = prompts.flatMap((entry, index) => [
    { id: `msg_user_${index}`, type: "user", time: { created: entry.at }, text: entry.prompt },
    { id: `msg_assistant_${index}`, type: "assistant", time: { created: entry.at + 1 }, content: [
      { id: `prt_tool_${index}`, type: "tool", name: "shell", time: { created: entry.at + 2 }, state: { status: "completed", input: { command: "ls", description: "List the folder" }, metadata: { exit: 0 } } },
      { id: `prt_text_${index}`, type: "text", time: { created: entry.at + 3 }, text: `OpenCode fixture reply ${index + 1}` },
    ] },
  ]).reverse();
  process.stdout.write(JSON.stringify({ data: data.slice(from, from + limit), cursor: { previous: null, next: from + limit < data.length ? String(from + limit) : null } }));
  process.exit(0);
}
log({ type: "launch", args, cwd: process.cwd() });

const write = (text) => process.stdout.write(text);
const at = (row, column = 1) => `\x1b[${row};${column}H`;
const model = args.find((arg) => arg.startsWith("--model="))?.slice(8) ?? "default";
const AGENTS = { build: "The default agent. Executes tools based on configured permissions.", plan: "Read-only agent for exploring the codebase and planning work before implementation." };
let mode = "ready", editor = "", input = "", pasting = false, agent = "build", escaped = false;
// The command menu (ctrl+p) and its agent picker, each filtered by what is typed.
let menu, filter = "";
function draw() {
  write(`\x1b[2J${at(2)}▪ oc mini v2.5.0 · ${process.cwd()}`);
  if (menu) {
    const entries = menu === "commands" ? ["Open editor", "Switch agent", "Switch model"].filter((entry) => entry.toLowerCase().includes(filter.toLowerCase()))
      : Object.entries(AGENTS).filter(([name]) => name.includes(filter)).map(([name, about]) => `${name.padEnd(6)} ${about}`);
    write(at(4) + `  ${menu === "commands" ? "Commands" : `Select agent ${entries.length}`}${" ".repeat(40)}esc`
      + entries.map((entry, i) => at(8 + i) + `  ${entry}`).join("") + at(6) + `  ${filter || "Search"}` + at(6, 3 + filter.length));
    return;
  }
  if (mode === "permission") {
    write(at(4) + "Permission required\r\n  bash: ls\r\n  Allow once · Always allow · Reject" + at(6, 3));
    return;
  }
  const lines = editor ? editor.split("\n") : [""];
  write(at(4) + lines.map((line, i) => `┃ ${line || (i || editor ? "" : "Ask anything, / for commands, @ for context…")}`).join("\r\n")
    + at(5 + lines.length) + (escaped ? "🯦 Press esc again to interrupt"
      : `${mode === "working" ? "🯦 esc interrupt · " : ""}${agent[0].toUpperCase()}${agent.slice(1)} · ${model} · QA · ctrl+p menu`)
    + at(3 + lines.length, 3 + (editor ? lines.at(-1).length : 0)));
}

process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
// OpenCode asks for the palette as it starts. A reply after it stopped waiting is read as typing, and lands in its
// editor as a draft: DimSum's headless terminal leaves these unanswered, and the window's terminal must too.
write("\x1b[?2004h\x1b]4;0;?\x07\x1b]4;1;?\x07");
draw();
process.stdout.on("resize", draw);
process.stdin.on("data", (chunk) => {
  if (mode === "permission") {
    log({ type: "decision-input", chunk });
    if (chunk === "\r") { mode = "working"; draw(); }
    return;
  }
  if (mode === "working") {
    // The first Esc only asks; Esc Esc in one read is Alt+Esc, which does nothing.
    if (chunk === "\x1b" && !escaped) { escaped = true; draw(); }
    else if (chunk === "\x1b") { log({ type: "interrupt" }); escaped = false; mode = "ready"; draw(); }
    return;
  }
  if (menu) {
    if (chunk === "\x1b") menu = undefined;
    else if (chunk === "\r" && menu === "commands" && filter === "Switch agent") { menu = "agents"; filter = ""; }
    else if (chunk === "\r" && menu === "agents") {
      const chosen = Object.keys(AGENTS).find((name) => name.includes(filter));
      if (chosen) { agent = chosen; log({ type: "agent", agent }); }
      menu = undefined;
    } else if (chunk !== "\r") filter += chunk;
    draw();
    return;
  }
  if (chunk === "\x10") { menu = "commands"; filter = ""; draw(); return; }
  // eslint-disable-next-line no-control-regex
  if (/^\x1b\]4;/.test(chunk)) { log({ type: "late-reply", chunk }); editor += chunk.replace(/^\x1b\]4;|\x1b\\$|\x07$/g, ""); draw(); return; }
  if (chunk === "d") { editor = "Native draft"; draw(); return; }
  if (chunk === "\x03") { editor = ""; draw(); return; }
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
    log({ type: "prompt", prompt: editor, agent, at: Date.now() });
    const permission = editor.startsWith("Permission fixture");
    editor = "";
    mode = "working";
    draw();
    if (permission) setTimeout(() => { mode = "permission"; draw(); }, 350);
  }
  if (!pasting) input = "";
});
