import type { AgentDetection, AgentModelListing, AgentProviderAdapter, AgentSubmission, ScreenObservation } from "../agent-provider";
import type { AgentModelChoice, AgentModelSettings, AgentPromptRequest, AgentResume } from "../../shared/models";
import { pasteChunks } from "./cli-screen";

// OpenCode's full-screen interface takes no model at launch; its minimal one (`opencode mini`) takes
// `--model provider/model#variant`, where the variant is the model's reasoning effort.
const MINI = "mini";
const editorRow = /^┃(?: (.*))?$/;
const placeholder = "Ask anything, / for commands, @ for context…";
const idleFooter = /·\s*ctrl\+p menu\s*$/;
const workingFooter = /\besc interrupt\b/;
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

/** OpenCode's session ids start with `ses`; DimSum's conversation ids are UUIDs, so both directions use this one form. */
const sessionId = (id: string) => (id.startsWith("ses") ? id : `ses_${id.replaceAll("-", "")}`);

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
  const empty = top === bottom && (!text || text === placeholder);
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
  readonly executable = process.env.WORKBENCH_OPENCODE_PATH ?? "opencode";
  readonly interrupt = "\x1b";
  // OpenCode draws its editor before its background service has loaded the agent and model.
  readonly startupSettleMs = 1000;
  readonly detect = detectOpenCodeScreen;
  // Which models OpenCode offers depends on the person's providers: this only stands in until `listModels` has answered.
  readonly models: AgentModelChoice[] = [DEFAULT];
  readonly listModels: AgentModelListing = { args: ["api", "GET", "/api/model"], parse: parseOpenCodeModels };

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
