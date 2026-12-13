// @dimsum/sdk/agent-provider: what the logic of an agent CLI package is written against. A package's logic only answers
// questions about text it is handed; DimSum starts the CLI, types into it and decides what may be sent.
//
// Built into one file (scripts/build-sdk.mjs) that is bundled into every package that imports it and runs in the
// package's sandbox, so nothing here or in what it imports may need more than the language itself.
import type { ScreenObservation } from "../shared/agent-screen";

/** What the CLI's terminal shows now: the visible lines, the cursor, and what was typed or pasted. */
export type Screen = ScreenObservation;

/** What a screen says about the CLI. DimSum works out from it whether a prompt may be sent. */
export interface ScreenAnswer {
  /** `ready`: idle. `working`: a turn runs. `waiting-for-input`: it asks the person something. When in doubt, `unknown`. */
  activity: "ready" | "working" | "waiting-for-input" | "unknown";
  /** The CLI's own input editor: `unavailable` unless the cursor is in it for certain. */
  input: "empty" | "draft" | "unavailable";
  /** A short name for the rule that matched, such as "prompt". Shown with the status, for finding a wrong answer. */
  rule: string;
  /** What the person reads about it: one sentence. */
  reason: string;
  /** The CLI took a prompt sent mid-turn and holds it until it can start on it. */
  queuedPrompt?: boolean;
  /** The editor is empty, but the CLI can't take a prompt now, such as during a turn. It can only hold prompts back. */
  hold?: boolean;
}

/** A model the CLI offers, and the reasoning efforts it accepts with it. */
export interface ProviderModel {
  id: string;
  label: string;
  efforts: string[];
}

/** A package's logic. Each function gets one value and returns its answer at once, from that value alone. */
export interface ProviderLogic {
  detect(screen: Screen): ScreenAnswer;
  /** With `planning`: "plan", the CLI's own name for another mode, or "unknown" when the screen doesn't show it. */
  mode?(screen: Screen): string;
  /** With a `planning` command: whether the editor holds exactly that command, and nothing else. */
  commandTyped?(typed: { screen: Screen; command: string }): boolean;
  /** With `models.list`: the models in what that command printed. */
  parseModels?(stdout: string): ProviderModel[];
  /** Whether the window title says the CLI is still starting. */
  startupBusy?(title: string): boolean;
  /** What the CLI reports about itself in OSC 7501, the one escape sequence a package may read. */
  reportedState?(data: string): "idle" | "working" | undefined;
}

/** The default export of a package's logic. */
export const defineProviderLogic = (logic: ProviderLogic): ProviderLogic => logic;

export { editorAt, lastLine, type Editor } from "../shared/agent-editor";
