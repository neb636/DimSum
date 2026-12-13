import { defineProviderLogic, editorAt, lastLine, type ProviderModel, type Screen, type ScreenAnswer } from "@dimsum/sdk/agent-provider";

const footer = /^ {2}[▶⏸⏵] (code|plan|auto) mode · shift\+tab to switch$/;
const spinner = /^[⠋⠙⠹⠸] Drifting… \(esc to interrupt\)$/;
const choice = /^ ❯ \d+\. /;

function detect(screen: Screen): ScreenAnswer {
  const editor = editorAt(screen, { prompt: "❯", border: "─" });
  const last = lastLine(screen);
  if (!editor || screen.lines[editor.bottom + 1] !== last || !footer.test(last)) {
    return !editor && screen.lines.some((line) => choice.test(line))
      ? { activity: "waiting-for-input", input: "unavailable", rule: "question", reason: "Answer Tidepool in the terminal." }
      : { activity: "unknown", input: "unavailable", rule: "unmatched", reason: "Use the terminal until Tidepool's prompt is recognized." };
  }
  // The placeholder is dim, and only there while nothing was typed.
  const input = screen.cursorCellDim && !screen.inputWasEdited ? "empty" : "draft";
  if (spinner.test(screen.lines[editor.top - 2] ?? "")) return { activity: "working", input, hold: true, rule: "working", reason: "Wait until Tidepool finishes." };
  return { activity: "ready", input, rule: input === "empty" ? "prompt" : "draft", reason: input === "empty" ? "Ready for a prompt." : "Send or clear the draft in the terminal first." };
}

const mode = (screen: Screen): string => footer.exec(lastLine(screen))?.[1] ?? "unknown";

const parseModels = (stdout: string): ProviderModel[] => stdout.split("\n").map((line) => line.split("\t")).filter((parts) => parts.length === 2)
  .map(([id, label]) => ({ id: id!, label: label!, efforts: [] }));

export default defineProviderLogic({ detect, mode, parseModels });
