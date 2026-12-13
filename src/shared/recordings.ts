// A recording of an extension package's program, as the window shows it. The main process makes it and decides everything
// about it (src/main/extension-packages/recorder.ts): the window shows the terminal, and passes on what the person types
// and which of the offered answers they choose.

/** One answer the person can give about a frozen screen. */
export interface RecordingChoice { id: string; label: string }

export type RecordingStep =
  /** DimSum drives the terminal, or waits for the program. */
  | { kind: "working"; text: string }
  /** The person's turn: what they type reaches the program until they press Continue. */
  | { kind: "answer"; text: string }
  /** The screen as it was at one moment, and what it may show. `ask` names the question, so a late click answers nothing. */
  | { kind: "ask"; ask: number; text: string; choices: RecordingChoice[]; screen: { data: string; cols: number; rows: number } }
  | { kind: "ended"; text: string; failed?: true };

export interface RecordingScene {
  id: string;
  label: string;
  state: "waiting" | "recording" | "recorded" | "failed";
  problem?: string;
}

/** A recording that is going on, or has just ended. */
export interface RecordingState {
  id: string;
  /** The package's folder. */
  folder: string;
  title: string;
  /** What runs now, as a command line. */
  command?: string;
  scenes: RecordingScene[];
  step: RecordingStep;
  /** Goes up with every program started: each has a terminal of its own. 0 before the first. */
  terminal: number;
}

export interface RecordingSnapshot { terminal: number; sequence: number; screen: string; cols: number; rows: number }

export type RecordingEvent =
  | { kind: "state"; state: RecordingState }
  | { kind: "data"; id: string; terminal: number; sequence: number; data: string };

/** A recorded screen, after names, paths and secrets were replaced. */
export interface RecordedScreen {
  /** What `dimsum extension screens` calls it, such as "typed" or "permission.question". */
  id: string;
  /** What it shows, in words. */
  shows: string;
  /** Who said so: the person, or DimSum, which had just typed it. */
  by: "person" | "dimsum";
  lines: string[];
}

/** One scene of a package as it stands: recorded for the program as it is now, or not. */
export interface RecordedScene {
  id: string;
  label: string;
  required: boolean;
  state: "recorded" | "missing" | "outdated" | "failed";
  problem?: string;
  recordedAt?: string;
  /** What a command printed, for a scene without a terminal. */
  text?: string;
  screens: RecordedScreen[];
}
