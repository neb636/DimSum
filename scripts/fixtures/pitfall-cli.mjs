// A simulated agent CLI that asks at the worst moments. It draws an ordinary editor, and the file PITFALL_SCENARIO names
// what goes wrong, read again at every step, so QA changes it while the CLI runs. It never launches a model. Everything
// typed while it asks is logged as "answer": an Enter there is the mistake DimSum must never make.
import { appendFileSync, readFileSync } from "node:fs";
import { setInterval, setTimeout } from "node:timers";

const log = (entry) => appendFileSync(process.env.PITFALL_QA_LOG, JSON.stringify(entry) + "\n");
const scenario = () => { try { return JSON.parse(readFileSync(process.env.PITFALL_SCENARIO, "utf8")); } catch { return {}; } };
log({ type: "launch", args: process.argv.slice(2), cwd: process.cwd() });

const { modes = ["default", "accept edits", "plan", "bypass permissions"], ask } = scenario();
const write = (text) => process.stdout.write(text);
const rule = "─".repeat(72);
let mode = 0, editor = "", marker = "", asking = ask === "start" ? scenario().question : undefined, working = false, input = "", transcript = ["Welcome to Pitfall", ""];

function draw() {
  const rows = process.stdout.rows;
  const out = [...transcript];
  let cursor;
  if (asking && !asking.keepEditor) {
    out.push(...asking.lines);
    cursor = [out.length, 3];
  } else {
    const lines = (marker || editor).split("\n");
    out.push(rule, ...lines.map((line, index) => `${index ? "  " : "❯ "}${line}`));
    cursor = [out.length, 3 + lines.at(-1).length];
    out.push(rule, scenario().footer ?? `  ${working ? "esc to interrupt" : "idle"} · mode: ${modes[mode]}`);
    if (asking) out.push(...asking.lines);
  }
  const cut = Math.max(0, out.length - rows);
  write(`\x1b[2J\x1b[H${out.slice(cut).join("\r\n")}\x1b[${cursor[0] - cut};${cursor[1]}H`);
}

process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
write("\x1b[?2004h");
draw();
process.stdout.on("resize", draw);
// QA redraws by changing the scenario: a question can come up with nothing typed.
setInterval(() => { if (!asking && scenario().ask === "now") { asking = scenario().question; draw(); } }, 50).unref();
process.stdin.on("data", (chunk) => {
  if (asking) {
    log({ type: "answer", chunk });
    if (chunk === "\x1b") { asking = undefined; editor = ""; marker = ""; input = ""; draw(); }
    return;
  }
  input += chunk;
  const start = input.indexOf("\x1b[200~"), end = input.indexOf("\x1b[201~");
  if (start >= 0) {
    if (end < 0) return;
    const pasted = input.slice(start + 6, end);
    input = "";
    const { ask: when, question, collapse, forget } = scenario();
    if (when === "swallow") { asking = question; log({ type: "swallowed", pasted }); draw(); return; }
    if (forget) { log({ type: "swallowed", pasted }); draw(); return; }
    editor = pasted;
    marker = collapse ? `[Pasted ${pasted.split("\n").length} lines]` : "";
    draw();
    if (when === "after-paste") setTimeout(() => { asking = { ...question, keepEditor: true }; draw(); }, 60);
    return;
  }
  const typed = input;
  input = "";
  if (typed === "\x1b[Z") { mode = (mode + 1) % modes.length; log({ type: "mode", mode: modes[mode] }); draw(); }
  else if (typed === "\x1b") { log({ type: "interrupt" }); working = false; editor = ""; marker = ""; draw(); }
  else if (typed === "\x0c") { transcript = []; draw(); }
  else if (typed === "\r" && editor) {
    log({ type: "prompt", prompt: editor, mode: modes[mode] });
    transcript = [...transcript, ...editor.split("\n").map((line, index) => `${index ? "  " : "❯ "}${line}`), "", "● Done. Would you like me to add a sign in page next?", ""];
    editor = ""; marker = ""; working = true;
    draw();
    setTimeout(() => { working = false; draw(); }, 300);
  }
});
