import type { AgentModelListing, AgentProviderAdapter, AgentSubmission, ModeSwitch } from "../agent-provider";
import type { AgentDetection, ScreenObservation } from "../../shared/agent-screen";
import type { AgentModelChoice, AgentModelSettings, AgentPromptRequest, AgentResume } from "../../shared/models";
import { isInputHint, pasteChunks } from "./cli-screen";
import { openCodeConversations, openCodeSessionId as sessionId } from "./opencode-conversations";
import { openCodeFeed } from "./opencode-feed";

// OpenCode's full-screen interface takes no model at launch; its minimal one (`opencode mini`) takes
// `--model provider/model#variant`, where the variant is the model's reasoning effort.
const MINI = "mini";
const editorRow = /^┃(?: (.*))?$/;
const placeholder = "Ask anything, / for commands, @ for context…";
const idleFooter = /·\s*ctrl\+p menu\s*$/;
// After one Esc the footer reads "Press esc again to interrupt" until the second or a timeout.
const workingFooter = /\besc (?:again to )?interrupt\b/;
// "Build · GPT-6 Luna [low] · … · ctrl+p menu", after "🯧 esc interrupt · " while a turn runs: the agent comes first.
const agentFooter = /^(?:\S+ esc interrupt · )?([^·]+?) · .*·\s*ctrl\+p menu\s*$/;
const decision = /Permission required|Allow once|Always allow|\bReject\b|Press ctrl\+c again to exit/i;

// Launching without a model keeps whatever OpenCode's own configuration chooses, so effort is left to it too.
const DEFAULT: AgentModelChoice = { id: "default", label: "OpenCode default", efforts: [] };

interface OpenCodeModel {
  id?: unknown;
  providerID?: unknown;
  name?: unknown;
  type?: unknown;
  enabled?: unknown;
  variants?: { id?: unknown }[];
}

/**
 * `opencode api GET /api/model` asks OpenCode's background service which models the person's providers offer, with
 * each model's variants. It starts no session and sends nothing to a model.
 */
function parseOpenCodeModels(stdout: string): AgentModelChoice[] {
  const data = (JSON.parse(stdout) as { data?: OpenCodeModel[] }).data;
  if (!Array.isArray(data)) return [];
  const models = data.flatMap((model): AgentModelChoice[] => {
    if (model.type !== "chat" || model.enabled === false || typeof model.id !== "string" || typeof model.providerID !== "string") return [];
    const efforts = (model.variants ?? []).map((variant) => variant.id).filter((id): id is string => typeof id === "string");
    return [{ id: `${model.providerID}/${model.id}`, label: typeof model.name === "string" ? model.name : model.id, efforts }];
  });
  return models.length ? [DEFAULT, ...models.sort((a, b) => a.label.localeCompare(b.label))] : [];
}

const lastLine = (screen: ScreenObservation) => [...screen.lines].reverse().find((line) => line.trim()) ?? "";

/** The footer's agent ("build", "plan" or one of the person's own), lower-cased; "default" while a notice stands in for it. */
function openCodeAgent(screen: ScreenObservation): string {
  return agentFooter.exec(lastLine(screen).trim())?.[1].trim().toLowerCase() ?? "default";
}

/**
 * The minimal interface has no key that cycles agents: its command menu (ctrl+p) has "Switch agent", whose picker is
 * filtered by typing. Each step is checked on screen, so nothing typed can land in the editor instead.
 */
function switchAgent(agent: string): ModeSwitch {
  const shown = (screen: ScreenObservation, pattern: RegExp) => screen.lines.some((line) => pattern.test(line));
  const commands = /^\s*Commands(?:\s{2,}esc)?\s*$/, picker = /^\s*Select agent\b/;
  // The picker selects its first entry: the row under the filter must be this agent, not one whose name starts the same.
  const first = (screen: ScreenObservation) => screen.lines.slice(screen.cursorY + 1).find((line) => line.trim()) ?? "";
  const named = new RegExp(`^\\s*${agent.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\s{2}|\\s*$)`);
  return { close: "\x1b", menu: [
    { keys: "\x10", shows: (screen) => shown(screen, commands) },
    { keys: "Switch agent", shows: (screen) => shown(screen, commands) && screen.cursorLine.trim() === "Switch agent" },
    { keys: "\r", shows: (screen) => shown(screen, picker) },
    { keys: agent, shows: (screen) => shown(screen, picker) && screen.cursorLine.trim() === agent && named.test(first(screen)) },
    { keys: "\r" },
  ] };
}

/**
 * `opencode mini` draws inline: the transcript, then its editor (one `┃` row per line), a blank row and a footer that
 * names the agent and model. While a turn runs the footer starts with a spinner and "esc interrupt".
 */
function detectOpenCodeScreen(screen: ScreenObservation): AgentDetection {
  const result = (activity: AgentDetection["activity"], inputState: AgentDetection["inputState"], rule: string, reason: string): AgentDetection =>
    ({ activity, inputState, canSubmit: activity === "ready" && inputState === "empty", rule: `opencode.${rule}`, reason });
  let last = screen.lines.length - 1;
  while (last >= 0 && !screen.lines[last].trim()) last--;
  const footer = screen.lines[last] ?? "";
  let bottom = last - 1;
  while (bottom >= 0 && !screen.lines[bottom].trim()) bottom--;
  let top = bottom;
  while (top >= 0 && editorRow.test(screen.lines[top])) top--;
  top++;
  const editor = top <= bottom && screen.cursorY >= top && screen.cursorY <= bottom
    && (idleFooter.test(footer) || workingFooter.test(footer));
  if (!editor || !screen.bracketedPaste) {
    if (decision.test(screen.lines.slice(Math.max(0, last - 18), last + 1).join("\n"))) {
      return result("waiting-for-input", "unavailable", "decision", "Continue in the OpenCode terminal.");
    }
    return result("unknown", "unavailable", "unmatched", "Use the terminal until OpenCode’s prompt is recognized.");
  }
  const text = (editorRow.exec(screen.lines[top])?.[1] ?? "").trimEnd();
  // Its hint isn't dim, and its wording may change: the known one counts even after typing.
  const empty = (top === bottom && (!text || text === placeholder)) || (screen.cursorY === top && isInputHint(screen, text, 2));
  const inputState = empty ? "empty" : "draft";
  if (workingFooter.test(footer)) {
    return result("working", inputState, "working", "Wait until OpenCode finishes, or queue a prompt in the terminal.");
  }
  return empty ? result("ready", "empty", "prompt", "Ready for a prompt.")
    : result("ready", "draft", "native-draft", "A draft is already in the terminal. Send or clear it there first.");
}

export class OpenCodeAgentProvider implements AgentProviderAdapter {
  readonly id = "opencode.cli";
  readonly label = "OpenCode";
  readonly vendor = "Open source";
  readonly executable = process.env.WORKBENCH_OPENCODE_PATH ?? "opencode";
  readonly interrupt = "\x1b";
  // "Press esc again to interrupt": one Esc only asks.
  readonly interruptPresses = 2;
  // OpenCode draws its editor before its background service has loaded the agent and model.
  readonly startupSettleMs = 1000;
  readonly detect = detectOpenCodeScreen;
  // Which models OpenCode offers depends on the person's providers: this only stands in until `listModels` has answered.
  readonly models: AgentModelChoice[] = [DEFAULT];
  readonly listModels: AgentModelListing = { args: ["api", "GET", "/api/model"], parse: parseOpenCodeModels };
  private readonly saved = openCodeConversations(() => this.executable);
  readonly feed = openCodeFeed(() => this.executable);
  readonly conversationTitles = this.saved.conversationTitles;
  readonly conversations = this.saved.conversations;
  readonly hasConversations = this.saved.hasConversations;
  // Plan is OpenCode's read-only agent. Leaving it returns to the agent the session started with.
  readonly capabilities = { planning: true };
  readonly mode = openCodeAgent;
  readonly enterPlan = switchAgent("plan");
  readonly leavePlan = (home: string | undefined) => switchAgent(home && home !== "default" ? home : "build");

  args(resume?: AgentResume): string[] {
    if (!resume) return [MINI];
    if (resume.kind === "id") return [MINI, `--session=${sessionId(resume.id)}`];
    // The minimal interface has no session picker, so choosing one resumes this folder's most recent session.
    return [MINI, "--continue"];
  }

  conversationArgs(id: string): string[] { return [`--session=${sessionId(id)}`]; }

  modelArgs(settings: AgentModelSettings): string[] {
    if (settings.model === DEFAULT.id) return [];
    return [`--model=${settings.model}${settings.effort ? `#${settings.effort}` : ""}`];
  }

  submit(request: AgentPromptRequest): AgentSubmission {
    return { paste: pasteChunks(request.prompt) };
  }
}
