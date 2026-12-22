import type { AgentDetection, ScreenObservation } from "../../shared/agent-screen";

/** Bracketed paste is sent in pieces of at most this many UTF-8 bytes, so a large prompt never floods the CLI's reader. */
export const PASTE_CHUNK_BYTES = 2048;

function validatePrompt(prompt: string): string {
  if (/^\s*[/!]/.test(prompt)) throw new Error("Use native commands directly in the terminal.");
  const text = prompt.replace(/\r\n/g, "\n");
  // Terminal controls must never escape bracketed paste into native commands.
  // eslint-disable-next-line no-control-regex
  if (!text.trim() || /[\x00-\x08\x0b-\x1f\x7f]/.test(text)) throw new Error("Prompt contains unsupported terminal control characters.");
  return text;
}

/** The paste as separate writes: the opening marker, the body in ≤2 KiB pieces split on whole characters, the closing marker. */
export function pasteChunks(prompt: string): string[] {
  const text = validatePrompt(prompt);
  const chunks: string[] = [];
  let current = "", bytes = 0;
  for (const char of text) {
    const size = Buffer.byteLength(char);
    if (bytes + size > PASTE_CHUNK_BYTES && current) { chunks.push(current); current = ""; bytes = 0; }
    current += char; bytes += size;
  }
  if (current) chunks.push(current);
  return ["\x1b[200~", ...chunks, "\x1b[201~"];
}

export function pastePrompt(prompt: string): string { return pasteChunks(prompt).join(""); }

/**
 * Input that is the terminal talking, not the person typing: mouse reports (Codex tracks every pointer move),
 * focus changes, and replies to the CLI's own queries (cursor position, device attributes, colours).
 */
export function isProtocolInput(data: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /^(?:\x1b\[<\d+;\d+;\d+[Mm]|\x1b\[M[\s\S]{3}|\x1b\[[IO]|\x1b\[\d+;\d+R|\x1b\[\?[\d;]*[cu]|\x1b\[>[\d;]*c|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\))+$/.test(data);
}

/**
 * Whether `text`, in the input editor from column `start`, is the CLI's own hint (a placeholder, a suggested prompt)
 * and not a draft. Its wording and colours change with every CLI update, so they aren't what decides: a hint has the
 * cursor in front of it, and nobody typed it. DimSum passes on every key, so it knows when nobody did.
 * After typing, dim text with the cursor in front of it is a hint too, except a marker for pasted text ("[Pasted …").
 * The caller must have recognized the editor: a menu's selected option isn't typed either. A numbered one never counts.
 */
export function isInputHint(screen: ScreenObservation, text: string, start: number): boolean {
  if (!text.trim() || screen.cursorX > start || /^\s*\d+\.\s/.test(text)) return false;
  return !screen.inputWasEdited || (screen.cursorCellDim && !text.trimStart().startsWith("["));
}

/** Whether the rows around `row` (and the indented ones that wrap from it) are the lines CLIs draw around their input. */
function isFramed(lines: string[], row: number): boolean {
  const rule = (line = "") => /^\s*─{3,}/.test(line);
  let below = row + 1;
  while (/^\s{2}\s*\S/.test(lines[below] ?? "") && !rule(lines[below])) below++;
  return rule(lines[row - 1]) && rule(lines[below]);
}

/** The lines drawn under the prompt: where both CLIs show their mode. */
export function footer(screen: ScreenObservation): string {
  return screen.lines.slice(screen.cursorY + 1).join("\n");
}

// Codex: "Plan mode (⇧tab to cycle)" in the footer. The slash picker's "/plan  switch to Plan mode" is a hint, not the mode.
export function codexPlanMode(screen: ScreenObservation): boolean {
  return footer(screen).split("\n").some((line) => /\bPlan mode\b/.test(line) && !/switch to Plan mode/i.test(line));
}
// Claude Code: "⏸ plan mode on (shift+tab to cycle)"; its other modes read "auto mode on", "accept edits on", ...
export function claudeMode(screen: ScreenObservation): string {
  return footer(screen).match(/[⏵⏸▶►]+\s*([a-z][a-z ]*? on)\b/i)?.[1].toLowerCase() ?? "default";
}

export function detectCliScreen(kind: "codex" | "claude") {
  return (screen: ScreenObservation): AgentDetection => {
    const lines = [...screen.lines];
    while (lines.length && !lines.at(-1)?.trim()) lines.pop();
    const bottom = lines.slice(-12).join("\n");
    let queuedPrompt = false;
    const result = (activity: AgentDetection["activity"], canSubmit: boolean, rule: string, reason: string, inputState: AgentDetection["inputState"] = "unavailable"): AgentDetection =>
      ({ activity, canSubmit, inputState, rule: `${kind}.${rule}`, reason, ...(queuedPrompt ? { queuedPrompt } : {}) });
    const prompt = kind === "codex" ? /^\s*›\s?(.*)$/ : /^\s*[❯>]\s?(.*)$/;
    let match = screen.cursorLine.match(prompt);
    let promptRow = screen.cursorY;
    let multiline = false;
    // A draft's continuation lines are indented under the prompt. Codex shows a paste of up to about 1000 characters
    // in full, and wrapped lines (attachment paths) make it taller still, so the prompt can be far above the cursor.
    if (!match) {
      for (let row = screen.cursorY - 1; row >= 0; row--) {
        const line = screen.lines[row];
        const candidate = line.match(prompt);
        if (candidate) { match = candidate; promptRow = row; multiline = true; break; }
        if (line.trim() && !/^\s{2}/.test(line)) break;
      }
    }
    // A draft taller than the terminal has pushed the prompt off the top. The input was empty before the paste, so the
    // end of the pasted text under the cursor (the last piece of a wrapped line) is the draft, filling the screen.
    const pastedEnd = screen.pasted?.replace(/\r\n/g, "\n").trimEnd().split("\n").at(-1)?.trim() ?? "";
    const overflow = !match && Boolean(screen.cursorLine.trim()) && pastedEnd.endsWith(screen.cursorLine.trim());
    if (overflow) promptRow = 0;
    // What the CLI drew, without the text typed into its input: a draft that says "sign in" or "Thinking..." is not
    // the CLI asking or working. Only after something was typed or pasted (a question drawn after Enter must not hide
    // under an earlier "›" in the transcript), and a numbered line is a menu's selected option, part of a question.
    // The draft is masked inside the same bottom rows, never replaced by older transcript text from further up.
    const typed = overflow || (match && screen.inputWasEdited && !/^\d+\.\s/.test(match[1]));
    const start = Math.max(0, lines.length - 12);
    const drawn = typed ? lines.slice(start).filter((_, index) => start + index < promptRow || start + index > screen.cursorY).join("\n") : bottom;
    // A question replaces the input editor, so with a draft in it only what is drawn under the draft can ask. The rows
    // above it are the transcript, whose words ("a clearer sign in the sidebar") must not read as a login question.
    const asked = typed ? lines.slice(screen.cursorY + 1).join("\n") : bottom;
    // Codex also reports it itself (see its adapter's reportedState), which survives a redesign of its spinner.
    const working = kind === "codex"
      ? screen.reportedState === "working" || /esc to (?:interrupt|cancel)|• (?:Working|Thinking)|(?:Working|Thinking)\s*[.…]|Waiting for startup/i.test(drawn)
      : /esc to (?:interrupt|cancel)|(?:^|\n)\s*[✻✽✶✳✢·] [^\n]+…/i.test(drawn);
    const promptStart = screen.cursorLine.search(/[›❯>]/) + 2;
    // A placeholder or a suggested next prompt, whatever it says. A menu's selected option starts with the same mark and
    // isn't typed either, so the text must also be dim, or in the frame both CLIs draw around their input.
    const placeholder = Boolean(match && !multiline && (screen.cursorCellDim || isFramed(screen.lines, screen.cursorY)))
      && isInputHint(screen, match![1], promptStart);
    // While Claude holds a prompt sent mid-turn, its empty input reads "Press up to edit queued messages" and the held
    // prompt shows "ctrl+enter to send now" until the CLI takes it. (Codex steers the running turn with Enter instead,
    // so it shows no queue.)
    const claudeQueue = placeholder && match?.[1].trim() === "Press up to edit queued messages";
    queuedPrompt = kind === "claude" && (claudeQueue || /(?:^|\n)\s*ctrl\+enter to send now\s*(?:\n|$)/.test(bottom));
    const empty = Boolean(match && !multiline && (!match[1].trim() || placeholder));
    const inputState = !(match || overflow) || !screen.bracketedPaste ? "unavailable" : empty ? "empty" : "draft";
    // Transcript text can mention "sign in" or "select an option"; a decision UI replaces the empty input prompt.
    // Codex's update picker ("1. Update now · 2. Skip · enter continue · esc skip") is a decision too.
    if (!empty && /trust (?:this|the)|allow once|allow always|yes, (?:proceed|allow)|do you want to (?:proceed|allow)|would you like to (?:run|proceed)|enter to confirm|enter continue|esc skip|skip until next version|select an option|sign in|log in|choose.*account/i.test(asked)) {
      return result("waiting-for-input", false, "decision", "Answer the question in the terminal.");
    }
    // A held prompt means a turn is running, even in a frame without a spinner (Claude draws none while streaming text).
    // The queue and how to edit it are Claude's own, so the words for them come from here, not the composer.
    if (queuedPrompt) return result("working", inputState === "empty", "queued", empty ? "Queued in the CLI until it can take it. Press Up in the terminal to edit it."
      : "A prompt is queued in the CLI and a draft is in the terminal. Send or clear the draft there first.", inputState);
    if (working) return result("working", inputState === "empty", "working", empty ? "Submit using the CLI’s native queue or steering." : "Clear the native draft or use the terminal input.", inputState);
    if (match || overflow) return result("ready", inputState === "empty", empty ? "prompt" : "native-draft", !screen.bracketedPaste ? "Use the terminal; paste mode is not available." : empty ? "Ready for a prompt." : "A draft is already in the terminal. Send or clear it there first.", inputState);
    return result("unknown", false, "unmatched", "Use the terminal until its prompt is recognized.");
  };
}
