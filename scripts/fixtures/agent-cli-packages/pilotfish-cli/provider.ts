import { defineProviderLogic, editorAt, lastLine, type ProviderModel, type Screen, type ScreenAnswer } from "@dimsum/sdk/agent-provider";

const idleFooter = /(?:^|·)\s*(?:Interactive|Plan|Autopilot)\s*·/;
const workingFooter = /\bctrl\+c interrupt\b/i;
const question = /Confirm folder trust|Do you trust the files|enter to select|allow (?:once|always)|(?:use|run) \/login|sign in to/i;
const signIn = /Please use \/login to sign in/i;

/** The CLI doesn't list efforts per model, and drops one that a model doesn't support. */
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

function detect(screen: Screen): ScreenAnswer {
  const footer = lastLine(screen);
  const editor = editorAt(screen, { prompt: "❯", border: "─" });
  // The editor is the CLI's own only with its status bar right below it.
  const framed = editor && screen.lines[editor.bottom + 1] === footer && (idleFooter.test(footer) || workingFooter.test(footer));
  if (!framed) {
    const end = screen.lines.lastIndexOf(footer);
    return question.test(screen.lines.slice(Math.max(0, end - 18), end + 1).join("\n"))
      ? { activity: "waiting-for-input", input: "unavailable", rule: "question", reason: "Continue in the Pilotfish terminal." }
      : { activity: "unknown", input: "unavailable", rule: "unmatched", reason: "Use the terminal until Pilotfish's prompt is recognized." };
  }
  // Signed out, the CLI still shows its editor. The notice above it can wrap in a narrow terminal.
  const notice = screen.lines.slice(Math.max(0, editor.top - 8), editor.top - 1).map((line) => line.trim()).join(" ");
  if (signIn.test(notice)) return { activity: "waiting-for-input", input: "unavailable", rule: "sign-in", reason: "Sign in with /login in the Pilotfish terminal." };
  const input = editor.text === "" ? "empty" : "draft";
  if (screen.reportedState === "working" || workingFooter.test(footer)) {
    return { activity: "working", input, hold: true, rule: "working", reason: "Wait until Pilotfish finishes, or queue a prompt in the terminal." };
  }
  return { activity: "ready", input, rule: input === "empty" ? "prompt" : "native-draft",
    reason: input === "empty" ? "Ready for a prompt." : "A draft is already in the terminal. Send or clear it there first." };
}

/** `pilotfish help config` lists the models under its `model` setting, one quoted id per line. */
function parseModels(stdout: string): ProviderModel[] {
  const lines = stdout.split("\n");
  const start = lines.findIndex((line) => /^\s*`model`:/.test(line));
  const ids: string[] = [];
  for (const line of start === -1 ? [] : lines.slice(start + 1)) {
    const id = /^\s*-\s*"([^"]+)"\s*$/.exec(line)?.[1];
    if (id === undefined) break;
    ids.push(id);
  }
  // Auto leaves the choice to the service, which ignores an effort with it.
  return ids.length ? [{ id: "auto", label: "Auto", efforts: [] }, ...ids.filter((id) => id !== "auto").map((id) => ({ id, label: id, efforts: EFFORTS }))] : [];
}

function reportedState(data: string): "idle" | "working" | undefined {
  const state = /^state=(idle|working|done):app=copilot$/.exec(data)?.[1];
  return state === undefined ? undefined : state === "working" ? "working" : "idle";
}

export default defineProviderLogic({ detect, parseModels, reportedState });
