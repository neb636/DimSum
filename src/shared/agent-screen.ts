import type { AgentSessionStatus } from "./models";

/** What an agent CLI's terminal shows, as its adapter's rules read it. */
export interface ScreenObservation {
  lines: string[];
  cursorLine: string;
  cursorX: number;
  cursorY: number;
  cursorCellDim: boolean;
  inputWasEdited: boolean;
  bracketedPaste: boolean;
  /** What the CLI last reported about itself through its own escape sequence, if its adapter reads one. */
  reportedState?: "idle" | "working";
  /** The prompt just pasted, until Enter goes: lets an adapter recognize a draft taller than the terminal. */
  pasted?: string;
}

/** What those rules conclude: what the CLI is doing, and whether its input can take a prompt. */
export type AgentDetection = Pick<AgentSessionStatus, "activity" | "canSubmit" | "inputState" | "reason" | "rule" | "queuedPrompt">;
