import type { AgentDetection, ScreenObservation } from "../shared/agent-screen";
import type { AgentModelChoice, AgentModelSettings, AgentPlanStep, AgentPromptRequest, AgentProviderIcon, AgentResume, AgentSessionUsage, AgentStep } from "../shared/models";

export interface AgentSubmission {
  /** The bracketed paste as separate writes (markers and small pieces of the body). */
  paste: string[];
}

/**
 * How a CLI changes mode. `command`: type it, let the slash picker settle, press Enter. `cycle`: press the key and
 * look at the footer after each press, a few times at most. `menu`: press each step's keys in turn; a step with `shows`
 * goes on only once the screen shows it, and `close` backs out of the menu when it doesn't.
 */
export type ModeSwitch = { command: string } | { cycle: string } | { menu: MenuStep[]; close: string };
export interface MenuStep {
  keys: string;
  shows?: (screen: ScreenObservation) => boolean;
}

/** How to ask a CLI which models it offers, without starting a conversation. */
export interface AgentModelListing {
  args: string[];
  /** Written to the CLI's stdin, which then stays open. */
  input?: string;
  /** For a CLI that keeps running after it answers: true once the output is complete, and the CLI is stopped. */
  ready?: (stdout: string) => boolean;
  parse: (stdout: string) => AgentModelChoice[];
}

/** What a CLI called one of its conversations, and when it last changed (Unix ms). */
export interface ConversationTitle {
  title: string;
  at: number;
}

/** One of a CLI's saved conversations: the id its resume takes, what it was called, and when it last changed (Unix ms). */
export interface FolderConversation {
  id: string;
  title?: string;
  at: number;
}

/**
 * What a CLI reported about itself through a structured channel (such as Claude Code's hooks). `activity` is absent
 * for a message that says nothing about it; `submitted` means the CLI took a prompt.
 */
export interface LifecycleReport {
  activity?: "ready" | "working" | "waiting-for-input";
  submitted?: boolean;
  /** A few words for the status reason, such as the tool it runs. */
  detail?: string;
  /** A tool the CLI is about to run in its current turn, and the files it names (as the CLI gave them). */
  tool?: { name: string; paths?: string[] };
  /** With `activity` "waiting-for-input": what the person is asked. */
  waiting?: "question" | "permission";
  /**
   * Another part of the CLI can still overrule it (another hook blocking the prompt or the stop): the screen decides
   * until it has shown this activity once.
   */
  tentative?: boolean;
}

/**
 * A CLI that can report its own lifecycle. `args` gets a shell command that forwards the JSON on its stdin to this
 * session's channel and returns the launch arguments that make the CLI run it; `parse` reads one forwarded message.
 * The screen is still read for the input editor, and stands in when no message ever arrives.
 */
export interface AgentLifecycle {
  args: (forward: string) => string[];
  parse: (message: unknown) => LifecycleReport | undefined;
}

/** Reads one session's usage until `close`. */
export interface AgentUsageReader {
  /** The session's status changed: look again, and keep looking while its usage may still grow. */
  check: (working: boolean) => void;
  /** The CLI has exited: report what it wrote last, then close. */
  finish: () => void;
  close: () => void;
}

/**
 * How a session's usage is learned: a CLI that reports it does so through the session's channel (`launchArgs`, `parse`);
 * for one that only keeps it in its own files, `watch` reads those. Either way no prompt is sent.
 */
export interface AgentUsage {
  /** The launch arguments so far, changed so that the CLI also pipes what it reports, as JSON, into the `forward` shell command. */
  launchArgs?: (args: string[], forward: string, cwd: string) => string[];
  /** Reads one forwarded message; undefined when it isn't about usage. */
  parse?: (message: unknown) => AgentSessionUsage | undefined;
  /** `pid`: the process DimSum started. Reports null once the CLI runs a conversation nothing is known about yet. */
  watch?: (pid: number, report: (usage: AgentSessionUsage | null) => void) => AgentUsageReader;
}

/**
 * One thing an adapter read in its CLI's own record of the conversation, for the session's feed. `id` is the record's
 * own, so an entry read again (a step that has since finished) takes the place of the one before. `at`: Unix ms.
 */
export type FeedEntry = { id: string; at: number } & (
  /** What the person sent, however it got there: from the composer or typed in the terminal. `images`: pictures pasted with it. */
  | { kind: "prompt"; text: string; images?: number }
  | { kind: "reply"; text: string }
  | { kind: "step"; step: AgentStep }
  | { kind: "plan"; steps: AgentPlanStep[] }
  | { kind: "note"; text: string }
);

/** The session a feed is read for. */
export interface FeedSession {
  /** The process DimSum started. */
  pid: number;
  cwd: string;
  /** The conversation the CLI was launched with, when DimSum could name it or resumed one by id. */
  conversationId?: string;
}

/** Reads one session's record until `close`. */
export interface AgentFeedReader {
  /** The session's status changed, or its CLI reported something: look again, and keep looking while it works. */
  check: (working: boolean) => void;
  /** A message from the session's channel, for a CLI that says there where its record is (Claude Code's hooks). */
  message?: (payload: unknown) => void;
  /** The CLI has exited: report what it wrote last, then close. */
  finish: () => void;
  close: () => void;
}

/**
 * How a session's feed gets more than the prompts sent from the composer: the adapter reads what its CLI keeps about
 * the conversation on this computer (a transcript, a rollout, a session file) and reports what the person sent and what
 * the agent said and did. It sends no prompt and spends nothing. A CLI without one still has a feed: its prompts, turns
 * and the files they changed.
 */
export interface AgentFeedSource {
  watch: (session: FeedSession, report: (entries: FeedEntry[]) => void) => AgentFeedReader;
}

/** Executable, native UI and key protocol knowledge belongs to an adapter. */
export interface AgentProviderAdapter {
  id: string;
  label: string;
  /** Who makes the CLI, as Settings names them. */
  vendor: string;
  /** The mark of a provider the window has none of its own for. */
  icon?: AgentProviderIcon;
  executable: string;
  /**
   * Finds the program to run, for an adapter with rules of its own about that: undefined when it isn't installed. Throws,
   * saying why, when the one that is there must not run. Without it, `executable` is looked up.
   */
  locate?: () => string | undefined;
  /** What the person should know before they start a session, such as a CLI version nobody has tested. */
  note?: () => string | undefined;
  /** The extension package whose program can be recorded again to settle the note. */
  recordAgain?: () => string | undefined;
  /** False when the CLI has no list of conversations to pick one from. One saved with its id can still be resumed. */
  resumePicker?: boolean;
  /**
   * For an adapter that keeps something for each session: the adapter one session uses, from its launch until `close`,
   * which runs once the CLI has exited or the session was closed.
   */
  openSession?: () => { adapter: AgentProviderAdapter; close: () => void };
  args: (resume?: AgentResume) => string[];
  /** Launch arguments naming a new conversation, for CLIs that accept an id: it can then be resumed exactly. */
  conversationArgs?: (id: string) => string[];
  /** Launch arguments that let a CLI which asks before reading outside where it runs read this folder (prompt attachments). */
  readFolderArgs?: (folder: string) => string[];
  /**
   * Prepares a launch in a folder the person trusts in DimSum, so the CLI doesn't ask whether to trust it again.
   * Returns launch arguments. Best effort: when it can't, the CLI asks in the terminal as usual.
   */
  trustFolder?: (folder: string) => string[];
  /**
   * Launch arguments that add `note` to the session's system (or developer) instructions for this launch only, without
   * writing the CLI's own configuration. Sessions started outside DimSum never see it.
   */
  systemNoteArgs?: (note: string) => string[];
  /** Models offered for new conversations until the CLI's own list has been read, or when it can't be. */
  models?: AgentModelChoice[];
  listModels?: AgentModelListing;
  /** Model and effort as launch arguments; only called with a model the catalogue offers. */
  modelArgs?: (settings: AgentModelSettings) => string[];
  /**
   * Titles the CLI gave its conversations in `folder`, newest first, read from its own files. Sends nothing and spends
   * nothing; best effort, so an empty list when it can't tell.
   */
  conversationTitles?: (folder: string) => Promise<ConversationTitle[]>;
  /** Every conversation the CLI saved that ran in `folder`, read from its own files. Sends nothing; best effort. */
  conversations?: (folder: string) => Promise<FolderConversation[]>;
  /** Whether the CLI has any conversation in `folder`, titled or not, read from its own files. Sends nothing. */
  hasConversations?: (folder: string) => Promise<boolean>;
  /**
   * Run once without a terminal: prompt on stdin, answer as plain text on stdout. Used only by InternalAiService.
   * `review`: a strong model, for judging what somebody else made, and the arguments that take away what `args` leaves
   * of the CLI's tools and of the person's and the folder's instructions.
   */
  oneShot?: { args: () => string[]; quickTaskModel: AgentModelSettings; review: { model: AgentModelSettings; args?: () => string[] } };
  /**
   * Combines launch arguments the CLI takes only once (Claude Code applies only the last `--settings`), after every
   * feature has added its own.
   */
  mergeArgs?: (args: string[]) => string[];
  lifecycle?: AgentLifecycle;
  usage?: AgentUsage;
  feed?: AgentFeedSource;
  detect: (screen: ScreenObservation) => AgentDetection;
  capabilities?: { planning: boolean };
  /** Quiet time a first input prompt must hold before it accepts a submission; some CLIs draw it before startup dialogs. */
  startupSettleMs?: number;
  /** A private OSC sequence through which the CLI reports whether it is working. */
  reportedState?: { osc: number; parse: (data: string) => "idle" | "working" | undefined };
  /** True while the CLI's window title says it is still starting up. */
  startupBusy?: (title: string) => boolean;
  submit: (request: AgentPromptRequest) => AgentSubmission;
  /** What the CLI shows in place of a long paste, with "${number}" for digits. Read for extensions' providers only. */
  pasteMarker?: string;
  /** The mode the footer shows: "plan" or the CLI's own name for another mode ("default" when it shows none). */
  mode?: (screen: ScreenObservation) => string;
  enterPlan?: ModeSwitch;
  /** Given the mode the session started in, when it was one other than Plan. */
  leavePlan?: ModeSwitch | ((home: string | undefined) => ModeSwitch);
  /** Recognizes the typed mode command in the editor before Enter selects it. */
  commandTyped?: (screen: ScreenObservation, command: string) => boolean;
  /** Modes that leaving Plan must never land in by accident (such as skipping permission prompts). */
  isUnsafeMode?: (mode: string) => boolean;
  interrupt: string;
  /**
   * How many presses of `interrupt` stop a running turn (OpenCode asks for Esc twice). Each further press goes
   * separately, and only while the screen still shows the turn running.
   */
  interruptPresses?: number;
}
