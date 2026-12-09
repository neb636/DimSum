// Terminal frames based on OpenCode 2.5.0's minimal interface (`opencode mini`). The fixture does not launch a model.
import { appendFileSync } from "node:fs";
import { setTimeout } from "node:timers";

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
log({ type: "launch", args, cwd: process.cwd() });

const write = (text) => process.stdout.write(text);
const at = (row, column = 1) => `\x1b[${row};${column}H`;
const model = args.find((arg) => arg.startsWith("--model="))?.slice(8) ?? "default";
let mode = "ready", editor = "", input = "", pasting = false;
function draw() {
  write(`\x1b[2J${at(2)}▪ oc mini v2.5.0 · ${process.cwd()}`);
  if (mode === "permission") {
    write(at(4) + "Permission required\r\n  bash: ls\r\n  Allow once · Always allow · Reject" + at(6, 3));
    return;
  }
  const lines = editor ? editor.split("\n") : [""];
  write(at(4) + lines.map((line, i) => `┃ ${line || (i || editor ? "" : "Ask anything, / for commands, @ for context…")}`).join("\r\n")
    + at(5 + lines.length) + `${mode === "working" ? "🯦 esc interrupt · " : ""}Build · ${model} · QA · ctrl+p menu`
    + at(3 + lines.length, 3 + (editor ? lines.at(-1).length : 0)));
}

process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
write("\x1b[?2004h");
draw();
process.stdout.on("resize", draw);
process.stdin.on("data", (chunk) => {
  if (mode === "permission") {
    log({ type: "decision-input", chunk });
    if (chunk === "\r") { mode = "working"; draw(); }
    return;
  }
  if (mode === "working") {
    if (chunk === "\x1b") { log({ type: "interrupt" }); mode = "ready"; draw(); }
    return;
  }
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
    log({ type: "prompt", prompt: editor });
    const permission = editor.startsWith("Permission fixture");
    editor = "";
    mode = "working";
    draw();
    if (permission) setTimeout(() => { mode = "permission"; draw(); }, 350);
  }
  if (!pasting) input = "";
});
