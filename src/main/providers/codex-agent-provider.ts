import { realpathSync } from "node:fs";
import type { AgentModelListing, AgentProviderAdapter, AgentSubmission, AgentUsage } from "../agent-provider";
import type { ScreenObservation } from "../../shared/agent-screen";
import { codexConversations, codexConversationTitles, codexHasConversations } from "./codex-conversations";
import { codexFeed } from "./codex-feed";
import { CodexUsageReader } from "./codex-session-usage";
import type { ModelPrices } from "./model-prices";
import { codexPlanMode, detectCliScreen, pasteChunks } from "./cli-screen";
import type { AgentModelChoice, AgentModelSettings, AgentPromptRequest, AgentResume } from "../../shared/models";

const EFFORTS = ["low", "medium", "high", "xhigh", "max", "ultra"];

interface CodexModel { slug: string; display_name?: string; visibility?: string; supported_reasoning_levels?: { effort: string }[] }

function parseCodexModels(stdout: string): AgentModelChoice[] {
  const { models } = JSON.parse(stdout) as { models: CodexModel[] };
  return models.filter((model) => model.visibility === "list")
    .map((model) => ({ id: model.slug, label: model.display_name ?? model.slug, efforts: (model.supported_reasoning_levels ?? []).map((level) => level.effort) }));
}

export class CodexAgentProvider implements AgentProviderAdapter {
  /** `prices`: what its usage is priced with. */
  constructor(prices: ModelPrices) {
    this.usage = { watch: (pid, report) => new CodexUsageReader(pid, prices, report) };
  }
  readonly usage: AgentUsage;
  readonly feed = codexFeed;
  readonly id = "codex.cli";
  readonly label = "Codex";
  readonly vendor = "OpenAI";
  readonly executable = process.env.WORKBENCH_CODEX_PATH ?? "codex";
  readonly interrupt = "\u001b";
  readonly conversationTitles = codexConversationTitles;
  readonly conversations = codexConversations;
  readonly hasConversations = codexHasConversations;
  // Model names change with Codex releases: this list only stands in until `listModels` has answered.
  readonly models: AgentModelChoice[] = ["gpt-6.1-sol", "gpt-6-astra", "gpt-6.1-terra", "gpt-6-sol", "gpt-6-luna"].map((id) => ({
    id, label: id, efforts: id === "gpt-6-luna" ? EFFORTS.slice(0, -1) : EFFORTS,
  }));
  readonly listModels: AgentModelListing = { args: ["debug", "models"], parse: parseCodexModels };
  // Codex can't be given an id for a new conversation; --last looks only at the folder it runs in.
  // Inline mode: in the alternate screen Codex's output never reaches the terminal's scrollback, so it couldn't be scrolled.
  args(resume?: AgentResume) {
    if (resume?.kind === "id") return ["resume", resume.id, "--no-alt-screen"];
    if (resume?.kind === "latest") return ["resume", "--last", "--no-alt-screen"];
    return resume ? ["resume", "--no-alt-screen"] : ["--no-alt-screen"];
  }
  // A config override for this launch only; Codex's config file is not written. The key is an inline table because
  // `-c` splits a dotted key on every dot, including those inside a quoted path. A JSON string is a valid TOML string.
  trustFolder(folder: string) {
    try { return ["-c", `projects={${JSON.stringify(realpathSync(folder))}={trust_level="trusted"}}`]; }
    catch { return []; }
  }
  // Developer instructions for this launch; a JSON string is a valid TOML string. A `developer_instructions` in the
  // person's own config.toml is replaced for the session, as `-c` overrides that key.
  systemNoteArgs(note: string) { return ["-c", `developer_instructions=${JSON.stringify(note)}`]; }
  modelArgs(settings: AgentModelSettings) {
    // Plan mode has its own effort setting; without it, switching to Plan changes the chosen effort.
    if (!settings.effort) return ["--model", settings.model];
    return ["--model", settings.model, "-c", `model_reasoning_effort="${settings.effort}"`, "-c", `plan_mode_reasoning_effort="${settings.effort}"`];
  }
  // No shell, and none of the user's hooks or MCP servers. Codex has no "latest" alias, so the newest Luna is named here.
  readonly oneShot = {
    args: () => ["exec", "--ephemeral", "--sandbox", "read-only", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules", "--disable", "shell_tool", "--disable", "unified_exec"],
    quickTaskModel: { model: "gpt-6-luna", effort: "medium" },
    // What is left is its patch tool, in the read-only sandbox, a clock, and the list of MCP servers, of which there are
    // none without the person's settings (`codex debug prompt-input` shows it without sending anything).
    review: {
      model: { model: "gpt-6.3-astra", effort: "high" },
      args: () => [
        ...["view_image", "apps", "plugins", "hooks", "image_generation", "tool_suggest", "goals", "sleep_tool", "model_catalog_lookup"].flatMap((feature) => ["--disable", feature]),
        ...["agents.enabled=false", "skills.include_instructions=false", 'web_search="disabled"', "project_doc_max_bytes=0"].flatMap((setting) => ["-c", setting]),
      ],
    },
  };
  detect = detectCliScreen("codex");
  // Codex draws its composer before trust and startup checks, which may then replace it.
  readonly startupSettleMs = 1000;
  // Codex reports state=idle, working, or done over OSC 7501; only "working" means busy.
  readonly reportedState = { osc: 7501, parse: (data: string) => {
    const state = /(?:^|;)state=([a-z-]+)/.exec(data)?.[1];
    return state ? (state === "working" ? "working" as const : "idle" as const) : undefined;
  } };
  // A braille spinner leads the window title while Codex starts up.
  startupBusy = (title: string) => /^[⠀-⣿]/.test(title.trim());
  readonly capabilities = { planning: true };
  // `/plan` takes no prompt: it is its own command, confirmed with Enter, then the prompt goes as a normal message.
  readonly enterPlan = { command: "/plan" };
  readonly leavePlan = { cycle: "\x1b[Z" };
  mode = (screen: ScreenObservation) => codexPlanMode(screen) ? "plan" : "default";
  commandTyped = (screen: ScreenObservation, command: string) => new RegExp(`^\\s*›\\s${command.replace("/", "\\/")}\\s*$`).test(screen.cursorLine);
  submit = (request: AgentPromptRequest): AgentSubmission => ({ paste: pasteChunks(request.prompt) });
}
