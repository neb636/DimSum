import type { FileOperation, FileOperationResult, FileOperationProgress } from "./file-operations";
import type { PromptOptionDefinition, PromptSelections } from "./prompt-options";
import type { AiUsageApi } from "./ai-usage";
import type { QuickCommandsApi } from "./quick-commands";
import type { SecretsApi, ServicesApi, TasksApi } from "./tasks";
import type { AgentCommandsApi } from "./agent-commands";
import type { PreviewsApi } from "./local-preview";
import type { DimsumApi } from "./dimsum";

export type ViewType = string;

export interface WorkbenchView {
  id: string;
  type: ViewType;
  workspaceId: string;
  title: string;
  state?: unknown;
  /**
   * A child view, drawn inside this view (an extension's view embedding an agent session) instead of as a tab of its
   * own. It closes with its parent. Opening it in a tab clears this, and it stays open from then on.
   */
  parentViewId?: string;
}

export interface Workspace {
  id: string;
  name: string;
  /** The folder; empty for the Files workspace, which has none. */
  path: string;
  /**
   * "files": the built-in Files workspace, holding single files opened from outside every workspace (Finder, ⌘O).
   * It has no folder, so only file views live in it. Missing means an ordinary folder workspace.
   */
  kind?: "folder" | "files";
  /**
   * A worktree: another checkout of the repository whose workspace this names. It has its own folder (`path`) and tabs,
   * and is listed under that workspace in the sidebar, beside its local checkout.
   */
  parentId?: string;
  /**
   * A worktree made here (New worktree) that no agent session has worked in yet. Closing it while it is still unused
   * deletes its checkout and branch, when its source control also shows nothing done there.
   */
  unused?: boolean;
  /** A PNG data URL shown instead of the folder icon. */
  icon?: string;
  /** Global or shared instructions the person turned off in this workspace. */
  disabledInstructionIds?: string[];
  /** The person said yes to opening a web link from this workspace's terminals, so later links open without asking. */
  opensWebLinks?: boolean;
  /** The harness last chosen for an agent session here; new sessions start with it. Kept on the repository, not its worktrees. */
  agentProviderId?: string;
  /**
   * The pull request (or other code review) last found for this checkout's branch, kept so the sidebar can name the
   * checkout after it at once, offline, or while the host can't be asked. Missing when none was found.
   */
  review?: CodeReview;
  views: WorkbenchView[];
  activeViewId?: string;
}

/** A pull request, or a code host's equivalent, opened from a checkout's branch. */
export interface CodeReview {
  /** The host's review provider, such as "github". */
  provider: string;
  number: number;
  title: string;
  state: "open" | "draft" | "merged" | "closed";
  url: string;
}

/**
 * What asking a checkout's code host learned. `known` is false when it couldn't be asked (no CLI, signed out, offline,
 * rate-limited, not a host DimSum knows): whatever was shown before still stands. Known with no `review` means none.
 */
export interface CodeReviewLookup {
  known: boolean;
  review?: CodeReview;
}

export interface Persona {
  id: string;
  name: string;
  description: string;
  instructions: string;
  scope: "global" | "workspace";
  workspaceId?: string;
}

export interface PromptContribution {
  id: string;
  source: string;
  kind: "persona" | "instruction" | "context" | "attachment";
  content: string;
  enabled: boolean;
  /** Defaults to "prepend": before the user's prompt. */
  placement?: "prepend" | "append";
}

/** A user-managed Instructions option. */
export interface StoredPromptOption {
  scope: "global" | "workspace";
  workspaceId?: string;
  option: PromptOptionDefinition;
}

export interface LayoutState {
  leftSize?: number;
  rightSize?: number;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  rightPanel?: string;
}

/** The app's appearance: "system" follows macOS. */
export type ThemePreference = "light" | "dark" | "system";

/** Ordered toolbar items and their children. Keys distinguish registered menus, custom groups and instructions. */
export interface ComposerItem {
  key: string;
  parent?: string;
  hidden?: boolean;
  label?: string;
  icon?: "list" | "spark" | "check" | "layers";
  defaultOn?: boolean;
}
export type ComposerLayout = ComposerItem[];

/** An agent session's main area: DimSum's digest of the session, or the CLI's own terminal. */
export type SessionDisplayMode = "overview" | "terminal";

/** App-wide preferences set in Settings. Every field has a default, so a profile may store none of them. */
export interface Preferences {
  theme: ThemePreference;
  /** Font ids name an entry of the renderer's monospace font list; an unknown id falls back to the system font. */
  terminal: { fontFamily: string; fontSize: number };
  editor: { fontFamily: string; fontSize: number; syntaxTheme: string };
  /** Older profiles only have hiddenMenus. Repository overrides belong to the person. */
  composer: { hiddenMenus: string[]; layout?: ComposerLayout; repositories?: Record<string, ComposerLayout> };
  automaticallyNameSessions: boolean;
  /** Look up each checkout's pull request and name worktrees after it. */
  showPullRequests: boolean;
  /** What an agent session's main area shows until the person switches that session. */
  sessionDisplay: SessionDisplayMode;
  /** Agent harnesses (by provider id) turned off in Settings: left out of the session launcher and the Default CLI. */
  disabledAgentProviders: string[];
  fallbackAgentProviderId?: string;
}

export interface PersistedState {
  workspaces: Workspace[];
  activeWorkspaceId?: string;
  personas: Persona[];
  instructionOptions: StoredPromptOption[];
  /** Default instructions already added once, so a deleted default stays deleted. */
  seededInstructionIds?: string[];
  layout: LayoutState;
  /** The CLI that runs built-in AI actions. Unset: the first one installed. */
  defaultAgentProviderId?: string;
  /** Each self-contained feature's own settings, by feature id. The feature validates its entry. */
  featureSettings?: Record<string, unknown>;
  preferences?: Preferences;
}

export interface PtyCreateOptions {
  cwd: string;
  cols: number;
  rows: number;
  /** The view the terminal belongs to, so the resource manager can show where it is. */
  viewId?: string;
}

/** `sequence` orders output against an attach snapshot: a window skips what the snapshot already shows. */
export interface PtyDataEvent {
  sessionId: string;
  sequence: number;
  data: string;
}

export interface PtyExitEvent {
  sessionId: string;
  sequence: number;
  exitCode: number;
}

/** What the program in a terminal last said it is doing (OSC 7501); null once it cleared it or it no longer applies. */
export interface PtyStatusEvent {
  sessionId: string;
  status: import("./program-status").ProgramStatus | null;
}

export interface PtySnapshot {
  sessionId: string;
  sequence: number;
  screen: string;
  cols: number;
  rows: number;
  /** Set once the shell has exited. */
  exitCode?: number;
}

export interface AgentSessionStatus {
  lifecycle: "starting" | "alive" | "exited" | "failed";
  activity: "ready" | "working" | "waiting-for-input" | "unknown";
  canSubmit: boolean;
  inputState: "empty" | "draft" | "unavailable";
  reason: string;
  rule: string;
  observedAt: number;
  completed: number;
  /** Turns started since the CLI settled, from the composer or typed in the terminal, interrupted or not. */
  started: number;
  /** The CLI is holding a submitted prompt in its own queue until it can take it. */
  queuedPrompt?: boolean;
  /** Prompts whose Enter could not be confirmed in time, seen taken by the CLI afterwards (its input editor emptied). */
  confirmedDeliveries: number;
  exitCode?: number;
}

/** A model the CLI can be launched with, and the reasoning efforts it accepts. */
export interface AgentModelChoice {
  id: string;
  label: string;
  efforts: string[];
}

/** Model and effort for a new conversation. `effort` is absent for a model with no effort levels. */
export interface AgentModelSettings {
  model: string;
  effort?: string;
}

/** Where a provider comes from: DimSum itself, or an extension, which can be turned off or removed at any time. */
export type AgentProviderSource = "builtin" | "extension";

/** A provider's mark as data: DimSum draws the shapes itself, so no image or SVG document is ever loaded for one. */
export interface AgentProviderIcon {
  viewBox: string;
  paths: { d: string; fill: string }[];
}

export interface AgentProviderInfo {
  id: string;
  label: string;
  source: AgentProviderSource;
  /** Who makes the CLI. */
  vendor: string;
  /** Absent for the built-in providers, whose marks the window draws itself. */
  icon?: AgentProviderIcon;
  available: boolean;
  reason?: string;
  /** Whether the CLI can show its conversations to pick one from. One saved with its id resumes without that. */
  resume: boolean;
  /** What the person should know before starting a session, such as a CLI version the extension wasn't tested with. */
  note?: string;
  /** The note goes once the program is recorded again: the folder of the extension package to record. */
  recordAgain?: string;
  /** Whether the CLI can run built-in AI actions through InternalAiService. */
  supportsInternalAi: boolean;
  /** Its adapter reads the CLI's own record of a conversation, so a session's feed has the agent's replies and steps too. */
  feed: boolean;
  capabilities?: { planning: boolean };
  /** Models offered for new conversations; absent when the adapter takes no model setting. */
  models?: AgentModelChoice[];
}

export interface AgentPromptRequest {
  prompt: string;
  intent: "default" | "plan";
  /**
   * What the person wrote and attached, for the session's feed: `prompt` is that plus what the composer added (a
   * persona, instructions, context). Shown only; nothing is read from the paths it names.
   */
  written?: { text: string; attachments?: PromptAttachment[] };
  /** The person chose to send although the CLI's input seems to hold a draft. What it holds goes along. */
  overDraft?: boolean;
}

export interface AgentDeliveryResult {
  outcome: "submitted" | "not-sent" | "uncertain";
  stage: "none" | "mode" | "paste" | "enter" | "unknown";
  message: string;
}

/** A file added to a prompt: stored by the app, and read by the CLI from `path`. */
export interface PromptAttachment {
  id: string;
  name: string;
  path: string;
  size: number;
  image: boolean;
}

/** Which earlier conversation a CLI reopens: one by id, the newest in its folder, or whichever the person picks in the CLI. */
export type AgentResume = { kind: "id"; id: string } | { kind: "latest" } | { kind: "pick" };

export interface AgentViewState {
  providerId?: string;
  draft?: string;
  split?: number;
  attachments?: PromptAttachment[];
  intent?: AgentPromptRequest["intent"];
  composerRevision?: number;
  promptSelections?: PromptSelections;
  /** A worktree without a `base` starts from the repository's default branch, resolved when it is created. */
  runIn?: { kind: "checkout" } | { kind: "worktree"; branch: string; base?: Pick<BaseBranch, "ref" | "name"> };
  /** Where the CLI runs once launched; the workspace path unless a worktree was created. */
  cwd?: string;
  /** The title is replaced by the first sent prompt. */
  autoTitle?: boolean;
  composerCollapsed?: boolean;
  /** Set once the person switches this session between its overview and its terminal; absent means their preference. */
  display?: SessionDisplayMode;
  /**
   * Context that rides along with every prompt until removed, shown as chips in the composer: set by an extension
   * (`agent.composer.setContext`), such as the tab a lab shows. By key; insertion order is the prompt's order.
   */
  context?: Record<string, { label: string; text: string }>;
  /** It runs in its workspace's own folder, whatever the run location menu would choose (an extension's agent). */
  pinned?: boolean;
  /** The conversation to reopen after the app restarts, once something has happened in it (`id` when the CLI lets us name it). Null: none, even if older state suggests one. */
  conversation?: { providerId: string; id?: string } | null;
  /** The composer's model and effort per provider, for new conversations; absent means the CLI's defaults. */
  modelSettings?: Record<string, AgentModelSettings>;
}

export interface FileViewState {
  root: string;
  path: string;
  /** A preview tab (one click in the tree): the next one click replaces it; a double click or an edit keeps it. */
  preview?: boolean;
  /** Showing the changes against `diffBase` instead of plain editing. */
  diff?: boolean;
  diffBase?: DiffBase;
  /**
   * What the tab shows: the code (the default), the rendered page (`preview`, for HTML and Markdown files), or a viewer
   * an extension registered for this kind of file, by its id.
   */
  display?: string;
  /** Open at this line (from a path in an agent's output); a new nonce jumps again. */
  line?: number;
  lineNonce?: number;
}

/** A file as one past commit changed it, read-only. */
export interface CommitFileViewState {
  root: string;
  commitId: string;
  shortId: string;
  subject: string;
  path: string;
  originalPath?: string;
  /** Set when a view of the staged contents is opened again, so it reads the index afresh. */
  reloaded?: number;
}

/** What a diff compares with: the last commit, or where this branch left the default branch (what a PR would show). */
export type DiffBase = "head" | "default";

export interface FileEntry {
  name: string;
  path: string;
  kind: "file" | "directory";
  size: number;
}

export interface FileContent {
  path: string;
  content: string;
  size: number;
  truncated: boolean;
  binary: boolean;
  /** sha1 of the bytes on disk, for saving only over the version that was opened. */
  hash: string;
}

/** A whole file as bytes, with the hash a later write checks against. */
export interface FileBytes {
  path: string;
  bytes: Uint8Array;
  hash: string;
}

/** What is at a path: `hash` (sha1 of the bytes) only for files up to 25 MB. `modified` is in ms since the epoch. */
export interface FileStat {
  path: string;
  kind: "file" | "directory";
  size: number;
  modified: number;
  hash?: string;
}

/** A message from the app shown by the system, for when the window isn't in front. */
export interface SystemNotification {
  title: string;
  body?: string;
}

export type FileWriteResult =
  | { ok: true; hash: string }
  /** The file changed on disk since it was opened: nothing was written; here is what's there now. */
  | { ok: false; disk: FileContent | null };

export interface TerminalViewState { cwd?: string }

export interface SearchOptions {
  directory?: string;
  caseSensitive?: boolean;
  regex?: boolean;
}

export interface SearchMatch {
  path: string;
  line: number;
  text: string;
}

export interface SearchResult {
  matches: SearchMatch[];
  /** Stopped at the match or time limit. */
  limited: boolean;
}

/** An application-menu shortcut that works wherever focus is (a terminal included). */
export const MENU_COMMANDS = ["command-palette", "quick-open", "find-in-files"] as const;
/** The application menu's own items: each runs a command in the window, and shows the key that command has there. */
export type MenuCommand = (typeof MENU_COMMANDS)[number];

export interface FilesChangedEvent {
  root: string;
  paths: string[];
}

export interface SourceControlChange {
  path: string;
  originalPath?: string;
  kind: "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflicted";
  staged: boolean;
  /** Has working changes not yet staged. A file can be both. */
  unstaged: boolean;
}

/** Whole-repository operations. A provider lists the ones it supports and the panel offers only those. `push` publishes a branch with no upstream. */
export type SourceControlAction =
  | "sync" | "pull" | "pullRebase" | "push" | "fetch" | "fetchPrune"
  | "stageAll" | "unstageAll" | "discardAll" | "undoLastCommit"
  | "stash" | "stashIncludeUntracked" | "continueOperation" | "abortOperation";
/** Optional areas of the panel, present when the provider implements them. */
export type SourceControlFeature = "staging" | "amend" | "branches" | "stashes" | "history" | "revert";
/** A multi-step operation left waiting on the person, usually for conflicts. */
export type SourceControlOperation = "merge" | "rebase" | "cherry-pick" | "revert";
export type SourceControlBranchAction = "create" | "delete" | "merge" | "rebase";
export type SourceControlStashAction = "apply" | "pop" | "drop";

export interface SourceControlCommitOptions {
  /** Record only what is staged; otherwise every working change. */
  stagedOnly?: boolean;
  /** Replace the last commit instead of adding one. */
  amend?: boolean;
}

export interface SourceControlCommit {
  id: string;
  shortId: string;
  subject: string;
  body: string;
  author: string;
  /** Unix seconds. */
  date: number;
  parents: string[];
  /** Branch and tag names pointing here, for display. */
  refs: string[];
}

export interface SourceControlHistory {
  commits: SourceControlCommit[];
  hasMore: boolean;
}

export type SourceControlCommitFile = Pick<SourceControlChange, "path" | "originalPath" | "kind">;

/** One file before and after a commit; null where it didn't exist. */
export interface SourceControlCommitFileContents {
  before: string | null;
  after: string | null;
  binary: boolean;
  truncated: boolean;
}

export interface SourceControlStash {
  id: string;
  message: string;
  /** Unix seconds. */
  date: number;
}

export interface SourceControlStatus {
  providerId: string;
  providerLabel: string;
  root: string;
  branch?: string;
  upstream?: string;
  ahead: number;
  behind: number;
  changes: SourceControlChange[];
  truncated: boolean;
  /** The current commit; absent before the first one. */
  head?: string;
  /** Somewhere to push and pull from exists. */
  hasRemote: boolean;
  operation?: SourceControlOperation;
  actions: SourceControlAction[];
  features: SourceControlFeature[];
}

/** A branch a new worktree can start from. `ref` is opaque to the renderer; `name` is for display. */
export interface BaseBranch {
  ref: string;
  name: string;
  kind: "remote" | "local";
  /** Unix seconds of the branch's latest commit. */
  updatedAt: number;
  /** Checked out in the workspace itself. */
  current: boolean;
}

export interface BaseBranches {
  /** Most recently updated first. */
  branches: BaseBranch[];
  /** Absent when the repository has no usable default (for example, no commits yet). */
  defaultRef?: string;
}

export interface WorktreeResult {
  path: string;
  branch: string;
}

/** A checkout of a repository other than the folder asked about. `branch` is missing when it is detached. */
export interface ExistingWorktree {
  path: string;
  branch?: string;
  /** Unix ms the checkout was created, when it can be told. */
  createdAt?: number;
  /** What agent conversations there were called, newest first: says what the worktree was for when its branch doesn't. */
  conversations?: string[];
}

/** An agent conversation saved in a folder, which a view can resume by `id`. */
export interface SavedConversation {
  providerId: string;
  id: string;
  title?: string;
  /** Unix ms it last changed. */
  at: number;
}

/** An existing worktree with what it takes to decide whether it can go. */
export interface WorktreeDetails extends ExistingWorktree {
  /** Files with uncommitted changes, untracked ones included; lost if the worktree is removed. */
  changes: number;
  /** Unix ms of the latest commit, checkout, or edit to a changed file there. */
  lastActivityAt: number;
  /** Locked against removal (`git worktree lock`). */
  locked: boolean;
}

/** `cpu` is percent of one core; memory is resident bytes. */
export interface ResourceUsage {
  cpu: number;
  memoryBytes: number;
}

export interface SessionResource extends ResourceUsage {
  sessionId: string;
  kind: "terminal" | "agent";
  /** The view that owns it; absent, or not among the open views, for a session nothing shows. */
  viewId?: string;
  /** What runs in it, such as the agent provider's label. */
  label: string;
  pid: number;
  cwd: string;
  exited: boolean;
  /** Recent memory samples, oldest first. */
  history: number[];
}

export interface ResourceSnapshot {
  app: ResourceUsage & { main: ResourceUsage; renderer: ResourceUsage; other: ResourceUsage; history: number[] };
  sessions: SessionResource[];
  total: ResourceUsage;
  collectedAt: number;
}

/** What the status bar shows without opening the resource manager. */
export interface ResourceSummary {
  memoryBytes: number;
  sessions: number;
}

export interface AgentSessionCreateOptions {
  providerId: string;
  workspacePath: string;
  viewId: string;
  cols: number;
  rows: number;
  resume?: AgentResume;
  /** Model and effort for a new conversation; a resumed one keeps what it was saved with. */
  settings?: AgentModelSettings;
}

export type AgentSessionEvent = { sessionId: string; sequence: number } & (
  | { type: "status"; status: AgentSessionStatus }
  | { type: "data"; data: string }
  | { type: "turn"; turn: AgentTurn }
  /** Entries of the session's feed that are new or changed (by id), and the ids of those let go to keep it bounded. */
  | { type: "feed"; items: AgentFeedItem[]; dropped?: string[] }
  /** Null: the CLI moved to a conversation nothing is known about yet. */
  | { type: "usage"; usage: AgentSessionUsage | null }
);

/** What an agent session's conversation has used so far, read from what its CLI reports or keeps on this computer. */
export interface AgentSessionUsage {
  /**
   * US dollars at API prices, whatever the person really pays. "reported": the CLI's own figure. "estimated": worked out
   * from the tokens and the published prices of `pricesAt` (Unix ms). Unset when it can't be told.
   */
  cost?: { usd: number; basis: "reported" } | { usd: number; basis: "estimated"; pricesAt: number };
  /** Input that was neither read from nor written to the provider's cache, those two, and output (reasoning included). */
  tokens?: { input: number; cachedInput: number; cacheWrite: number; output: number };
  /** The CLI said it runs on a subscription plan. Unset when it didn't say. */
  subscription?: boolean;
  /** What the figures leave out, and why a cost is missing: sentences shown as they are. */
  notes?: string[];
}

/** A file that differs between two snapshots of a folder (checkpoints), such as an agent turn's start and end. */
export interface CheckpointChange {
  /** Relative to the folder. */
  path: string;
  kind: "added" | "modified" | "deleted";
  /** Lines added and removed between the two snapshots; unset for a file that isn't text. */
  additions?: number;
  deletions?: number;
}

/**
 * One turn of an agent session: from the CLI starting to work on a prompt (sent from the composer or typed in its
 * terminal) until it is ready again. Every harness has turns; what they report inside one differs (Claude Code's hooks
 * name the tools it ran and the files they touched, the others say only when it worked and when it asked something).
 */
export interface AgentTurn {
  id: string;
  viewId: string;
  sessionId: string;
  /** The folder the session runs in. */
  root: string;
  /** 1 for the session's first turn. */
  index: number;
  startedAt: number;
  endedAt?: number;
  /** Unset while the turn runs. "failed": the CLI stopped during it. */
  outcome?: "completed" | "interrupted" | "failed";
  /** Set while the CLI waits for the person (a question, or permission for a tool) in its terminal. */
  waiting?: { kind: "question" | "permission"; detail?: string };
  /** The tools the CLI ran, in order, when its harness reports them (at most 200). */
  tools: { name: string; paths?: string[] }[];
  /**
   * What the turn changed, once it has ended, when the folder is under source control (Git): files with other
   * contents (or gone, or new) at its end than at its start, whoever changed them meanwhile. Unset when it couldn't
   * be told.
   */
  changedFiles?: CheckpointChange[];
  /** Its changes were put back (Undo). */
  reverted?: boolean;
}

/** What a step of an agent's work was, as its harness's adapter reads it. How the step is worded and grouped follows from it. */
export type AgentStepAction = "command" | "read" | "edit" | "create" | "delete" | "search" | "web" | "agent" | "skill" | "tool";

/** One step of an agent's work: a tool it ran, as the CLI's own record of the conversation tells it. */
export interface AgentStep {
  action: AgentStepAction;
  /** The tool's name, as the CLI calls it. */
  tool: string;
  /** What it acted on, in a line: the command, the file, the query, the address. */
  target?: string;
  /** What the agent said the step is for, when it did. */
  note?: string;
  status: "running" | "done" | "failed";
  /** Lines added and removed, for an edit whose CLI tells. */
  added?: number;
  removed?: number;
  /** `target` is a picture the agent looked at or made, which the feed can show small. */
  image?: boolean;
}

/** One item of the to-do list an agent keeps while it works. */
export interface AgentPlanStep {
  text: string;
  status: "pending" | "active" | "done";
}

/**
 * One entry of an agent session's feed: what the person sent and what the agent said and did, in the order it
 * happened. Every harness has the prompts sent from the composer. The rest (prompts typed in the terminal, replies,
 * steps, the to-do list) comes from the CLI's own record of the conversation, for a harness whose adapter reads it.
 * An entry can change after it first shows (a step finishes), always under the same id.
 */
export type AgentFeedItem = {
  id: string;
  at: number;
  /** From before this session started: the conversation it resumed already held it. */
  earlier?: boolean;
} & (
  /**
   * `text`: what the person wrote. `composed`: the prompt as it went, when the composer added to it. `images`: how
   * many pictures were pasted into the terminal with it. `unconfirmed`: Enter went, but the CLI wasn't seen taking it.
   */
  | { kind: "prompt"; text: string; origin: "composer" | "terminal"; composed?: string; attachments?: PromptAttachment[]; images?: number; plan?: boolean; unconfirmed?: boolean }
  /** Something the agent said to the person. */
  | { kind: "reply"; text: string }
  | { kind: "step"; step: AgentStep }
  /** The agent's to-do list as it stood at this point: with no steps once the agent cleared it. */
  | { kind: "plan"; steps: AgentPlanStep[] }
  /** Something that happened to the conversation itself, such as its context being compacted. */
  | { kind: "note"; text: string }
);

/** A session's feed as it stands, and the sequence of the last event it includes. */
export interface AgentFeedSnapshot {
  sequence: number;
  items: AgentFeedItem[];
}

/** One changed file of a turn, before and after it: null where it didn't exist (or isn't text under 2 MB). */
export interface AgentTurnDiff {
  path: string;
  before: string | null;
  after: string | null;
}

/** Putting a turn's files back: what was restored, and what was edited since the turn and so left alone. */
export interface AgentTurnRevert {
  restored: string[];
  conflicts: string[];
}

export interface AgentSessionSnapshot {
  sessionId: string;
  sequence: number;
  screen: string;
  cols: number;
  rows: number;
  status: AgentSessionStatus;
  /** Set when the CLI runs a conversation with a known id. */
  conversationId?: string;
  /** The session's turns so far, oldest first (the last 50). */
  turns: AgentTurn[];
  usage?: AgentSessionUsage;
}

export interface WorkbenchApi {
  platform: NodeJS.Platform;
  aiUsage: AiUsageApi;
  quickCommands: QuickCommandsApi;
  tasks: TasksApi;
  services: ServicesApi;
  agentCommands: AgentCommandsApi;
  previews: PreviewsApi;
  secrets: SecretsApi;
  config: DimsumApi["config"];
  extensions: DimsumApi["extensions"];
  packages: DimsumApi["packages"];
  recording: DimsumApi["recording"];
  persistence: {
    load: () => Promise<PersistedState>;
    save: (state: PersistedState) => Promise<void>;
    /** Blocks until written, for a window that is closing: the app may exit before an asynchronous save finishes. */
    saveNow: (state: PersistedState) => void;
  };
  workspace: {
    /** `startIn`: the folder the dialog opens on. Only the folder the person picks becomes a workspace root. */
    /** The chosen folder, and the repository it is a worktree of when it sits in one's worktree folder. */
    chooseDirectory: (startIn?: string) => Promise<{ path: string; repository?: string } | null>;
    /** Asks for a picture and returns it as a small PNG data URL; null if none was chosen or it couldn't be read. */
    chooseIcon: () => Promise<string | null>;
  };
  app: {
    textMenu: () => void;
    storageMaintenance: (prune: boolean) => Promise<number>;
    revokeExecutionTrust: () => Promise<void>;
    /** Light, dark, or the system's appearance, for the whole window (native controls included). */
    setTheme: (theme: ThemePreference) => Promise<void>;
    /** Returns unsubscribe. */
    onMenuCommand: (listener: (command: MenuCommand) => void) => () => void;
    /** Tells the application menu which key each of its items has now (as an accelerator); one without a key shows none. */
    setMenuShortcuts: (shortcuts: Partial<Record<MenuCommand, string>>) => void;
    /** Files the system asked the app to open (Finder, the dock, File ▸ Open File…), as absolute paths. Returns unsubscribe. */
    onOpenFiles: (listener: (paths: string[]) => void) => () => void;
    /** Shows a system notification; clicking it brings the window to the front. */
    notify: (notification: SystemNotification) => void;
  };
  attachments: {
    /** Stores a file for this view's prompts in a folder the app owns. */
    save: (viewId: string, name: string, bytes: Uint8Array) => Promise<PromptAttachment>;
    /** A small picture of a stored image as a data URL; null when there is nothing to show. */
    thumbnail: (viewId: string, id: string) => Promise<string | null>;
    /** A stored image at full size as a data URL; null when there is nothing to show. */
    image: (viewId: string, id: string) => Promise<string | null>;
    /** Opens a stored image in the system's default app for it. Other files are refused: some kinds run when opened. */
    open: (viewId: string, id: string) => Promise<void>;
    /** Shows a stored file in the system's file manager. */
    reveal: (viewId: string, id: string) => Promise<void>;
    /** Copies a stored file to where the person picks; false when they cancel. */
    saveCopy: (viewId: string, id: string) => Promise<boolean>;
  };
  files: {
    onProgress: (listener: (progress: FileOperationProgress) => void) => () => void;
    operate: (operation: FileOperation) => Promise<FileOperationResult>;
    locate: (root: string, path: string) => Promise<string>;
    openExternal: (root: string, path: string) => Promise<void>;
    list: (root: string, path: string) => Promise<FileEntry[]>;
    read: (root: string, path: string) => Promise<FileContent>;
    find: (root: string, query: string) => Promise<string[]>;
    /** Saves text over the version with `expectedHash` (null: a file that must not exist yet). */
    write: (root: string, path: string, content: string, expectedHash: string | null) => Promise<FileWriteResult>;
    /** A whole file as bytes (up to 25 MB). */
    readBytes: (root: string, path: string) => Promise<FileBytes>;
    /** Saves bytes over the version with `expectedHash`, like `write` (up to 25 MB). */
    writeBytes: (root: string, path: string, bytes: Uint8Array, expectedHash: string | null) => Promise<FileWriteResult>;
    /** What is at the path, or null when nothing is. */
    stat: (root: string, path: string) => Promise<FileStat | null>;
    /** Creates a folder and any missing folders above it. */
    mkdir: (root: string, path: string) => Promise<void>;
    /** Searches inside files (through source control), at most 500 matches or 2 s; a new search cancels the last. */
    search: (root: string, query: string, options: SearchOptions) => Promise<SearchResult>;
    /** A picture as a data URL (up to 8 MB). */
    image: (root: string, path: string) => Promise<string>;
    /** Where a workspace file is served as a page (an HTML preview, a Markdown file's pictures and links resolve against it). */
    previewUrl: (root: string, path: string) => Promise<string>;
    /** Which of these relative paths are files in the root (for clickable paths in terminals). */
    exists: (root: string, paths: string[]) => Promise<string[]>;
    create: (root: string, path: string, kind: "file" | "directory") => Promise<void>;
    rename: (root: string, from: string, to: string) => Promise<void>;
    trash: (root: string, path: string) => Promise<void>;
    reveal: (root: string, path: string) => void;
    watch: (root: string) => void;
    unwatch: (root: string) => void;
    onChanged: (listener: (event: FilesChangedEvent) => void) => () => void;
  };
  review: {
    /**
     * The pull request for the checkout at `root`, from its code host. Answers come from a short cache; `refresh` asks
     * the host again unless it was just asked.
     */
    forCheckout: (root: string, refresh?: boolean) => Promise<CodeReviewLookup>;
  };
  sourceControl: {
    detect: (root: string) => Promise<boolean>;
    status: (root: string) => Promise<SourceControlStatus | null>;
    commit: (root: string, message: string, options?: SourceControlCommitOptions) => Promise<{ commitId: string }>;
    runAction: (root: string, action: SourceControlAction) => Promise<void>;
    stage: (root: string, paths: string[]) => Promise<void>;
    unstage: (root: string, paths: string[]) => Promise<void>;
    /** Throws away working changes to these files. Untracked files are deleted. */
    discard: (root: string, paths: string[]) => Promise<void>;
    /** `target` is a new name for `create`, otherwise a `BaseBranch.ref`. */
    branchAction: (root: string, action: SourceControlBranchAction, target: string) => Promise<void>;
    /** Newest first; includes what the upstream has that this branch doesn't. */
    history: (root: string, skip: number, limit: number) => Promise<SourceControlHistory>;
    commitFiles: (root: string, id: string) => Promise<SourceControlCommitFile[]>;
    commitFile: (root: string, id: string, path: string, originalPath?: string) => Promise<SourceControlCommitFileContents>;
    revert: (root: string, id: string) => Promise<void>;
    stashes: (root: string) => Promise<SourceControlStash[]>;
    stashAction: (root: string, action: SourceControlStashAction, id: string) => Promise<void>;
    /** Starts from `base` (a `BaseBranch.ref`), or the current commit without one. */
    createWorktree: (root: string, branch: string, base?: string) => Promise<WorktreeResult>;
    /** The folder a repository's new worktrees are created in. */
    worktreeContainer: (root: string) => Promise<string>;
    /** The repository's other checkouts; empty where the source control has no such idea. */
    worktrees: (root: string) => Promise<ExistingWorktree[]>;
    /**
     * Lets one of `worktrees(root)` be opened as a worktree workspace of `root`, wherever it is on disk. `adopting`: it
     * was open as a workspace of its own, so its personal files are added to the repository's. Resolves its path and
     * every agent conversation saved there, newest first.
     */
    openWorktree: (root: string, path: string, adopting?: boolean) => Promise<{ path: string; conversations: SavedConversation[] }>;
    /** `worktrees(root)` with each one's uncommitted changes and latest activity. */
    worktreeDetails: (root: string) => Promise<WorktreeDetails[]>;
    /** Deletes one of `worktrees(root)` from disk; its branch is kept. `force`: even with uncommitted changes. */
    removeWorktree: (root: string, path: string, force?: boolean) => Promise<void>;
    /**
     * Deletes one of `worktrees(root)` and its branch only if nothing was ever done there: no changes, no commits or
     * checkouts, and no agent conversation. Resolves whether it did.
     */
    removeUnusedWorktree: (root: string, path: string) => Promise<boolean>;
    branches: (root: string) => Promise<string[]>;
    /** With `refresh`, first updates from the remote (best effort). */
    baseBranches: (root: string, refresh?: boolean) => Promise<BaseBranches>;
    checkout: (root: string, branch: string) => Promise<void>;
    /** A file's text at the last commit or where this branch left the default branch (null when it didn't exist there). */
    fileAt: (root: string, path: string, base: DiffBase) => Promise<string | null>;
    /** Ignored paths, folded to their top folder, to dim in the file tree. */
    ignored: (root: string) => Promise<string[]>;
    /** Describes the pending changes with a CLI (`providerId`, else the first one installed). Spends the user's tokens. */
    generateCommitMessage: (root: string, providerId?: string, stagedOnly?: boolean, fallbackProviderId?: string) => Promise<string>;
  };
  pty: {
    create: (options: PtyCreateOptions) => Promise<string>;
    attach: (sessionId: string) => Promise<PtySnapshot>;
    input: (sessionId: string, data: string) => void;
    resize: (sessionId: string, cols: number, rows: number) => void;
    terminate: (sessionId: string) => void;
    onData: (listener: (event: PtyDataEvent) => void) => () => void;
    onExit: (listener: (event: PtyExitEvent) => void) => () => void;
    onStatus: (listener: (event: PtyStatusEvent) => void) => () => void;
  };
  resources: {
    /** Samples every session's process tree and the app's own processes. Costs a process listing: poll only while shown. */
    snapshot: () => Promise<ResourceSnapshot>;
    summary: () => Promise<ResourceSummary>;
    /** Ends a session this window owns, with every process it started. */
    end: (sessionId: string) => Promise<void>;
  };
  agent: {
    providers: () => Promise<AgentProviderInfo[]>;
    onProvidersChanged: (listener: (providers: AgentProviderInfo[]) => void) => () => void;
    create: (options: AgentSessionCreateOptions) => Promise<string>;
    attach: (sessionId: string) => Promise<AgentSessionSnapshot>;
    input: (sessionId: string, data: string) => void;
    resize: (sessionId: string, cols: number, rows: number) => void;
    sendPrompt: (sessionId: string, request: AgentPromptRequest) => Promise<AgentDeliveryResult>;
    generateTitle: (draft: string, providerId?: string, fallbackProviderId?: string) => Promise<{ title: string | null; providerFailed?: true }>;
    interrupt: (sessionId: string) => void;
    terminate: (sessionId: string) => void;
    onEvent: (listener: (event: AgentSessionEvent) => void) => () => void;
    /** Whether the published model prices behind cost estimates may be downloaded (once a day, when one is needed). */
    setPriceDownloads: (allowed: boolean) => Promise<void>;
    /** The feed of one of this window's sessions as it stands; `onEvent` tells what changes after. */
    feed: (sessionId: string) => Promise<AgentFeedSnapshot>;
    /** A small picture, as a data URL, of the image a step of the feed read or made; null when there is nothing to show. */
    feedImage: (sessionId: string, itemId: string) => Promise<string | null>;
    /** One changed file of a turn of this window's sessions, before and after it. */
    turnDiff: (turnId: string, path: string) => Promise<AgentTurnDiff>;
    /**
     * Puts the files a turn changed back as they were at its start. Files edited since the turn are left alone and
     * listed, unless `force`; then nothing is restored unless every file can be.
     */
    revertTurn: (turnId: string, force: boolean) => Promise<AgentTurnRevert>;
  };
}
