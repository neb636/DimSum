// @dimsum/sdk/agent-provider: what the logic of an agent CLI package is written against. A package's logic only answers
// questions about text it is handed; DimSum starts the CLI, types into it and decides what may be sent.
//
// This file's source is bundled into every package that imports it, and runs in the package's sandbox: it imports types
// only. A change to what a helper answers changes every approved package, so it comes with a higher `rules` in
// src/main/extension-packages/kinds/agent-provider/index.ts.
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

/** The input editor the cursor is in. */
export interface Editor {
  /** What it holds, without the prompt mark and the indentation: "" only when it is one row with nothing in it. */
  text: string;
  /** The row with the prompt mark. 0 when the draft is taller than the terminal and the mark has scrolled away. */
  top: number;
  /** The row of the border below it, or the first row that is no longer part of it. */
  bottom: number;
}

/**
 * The editor around the cursor: a row that starts with `prompt`, more rows indented by two spaces, and a line of
 * `border` right above and below it when the CLI draws one. Looks only from the cursor outwards, so a prompt mark in the
 * transcript is never taken for it. Undefined when the cursor isn't in such an editor.
 */
export function editorAt(screen: Screen, { prompt, border }: { prompt: string; border?: string }): Editor | undefined {
  const { lines, cursorY } = screen;
  const ruled = (row: number) => {
    const line = (lines[row] ?? "").trimEnd();
    return border !== undefined && line.length >= border.length * 3 && line === border.repeat(Math.floor(line.length / border.length));
  };
  const inside = (row: number) => !(lines[row] ?? "").trim() || (lines[row] ?? "").startsWith("  ");
  let top = cursorY;
  while (top >= 0 && !(lines[top] ?? "").startsWith(prompt) && inside(top)) top--;
  let bottom = cursorY + 1;
  if (border === undefined) while (bottom < lines.length && (lines[bottom] ?? "").trim() && inside(bottom)) bottom++;
  else {
    while (bottom < lines.length && !ruled(bottom) && inside(bottom)) bottom++;
    if (!ruled(bottom)) return undefined;
  }
  if (top < 0) {
    // A draft taller than the terminal: every row above the cursor is part of it, and the cursor is at the paste's end.
    const end = (screen.pasted ?? "").trimEnd().split("\n").at(-1)?.trim() ?? "";
    const line = (lines[cursorY] ?? "").trim();
    return line && end.endsWith(line) ? { text: lines.slice(0, bottom).map((row) => row.trim()).join("\n"), top: 0, bottom } : undefined;
  }
  if (!(lines[top] ?? "").startsWith(prompt) || (border !== undefined && !ruled(top - 1))) return undefined;
  const first = (lines[top] ?? "").slice(prompt.length).trim();
  return { text: [first, ...lines.slice(top + 1, bottom).map((row) => row.trim())].join("\n"), top, bottom };
}

/** The last row that isn't blank, where most CLIs draw their footer; "" on a blank screen. */
export function lastLine(screen: Screen): string {
  return [...screen.lines].reverse().find((line) => line.trim()) ?? "";
}
