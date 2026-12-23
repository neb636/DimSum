// What features and extensions contribute to the workbench. These are contracts only: the app's registries implement
// them, and first-party features use exactly the same shapes as extensions loaded from a workspace.
import type { ComponentType, CSSProperties, ReactNode } from "react";
import type { FileLocation } from "../shared/file-operations";
import type { FileBytes, FileContent, FileWriteResult, PromptContribution, WorkbenchView, Workspace } from "../shared/models";
import type { StandardSchemaV1 } from "./schema";
import type { PromptOptionDefinition } from "../shared/prompt-options";
import type { ConsoleEntry, FramePermission } from "../shared/local-preview";

export type { ConsoleEntry, FramePermission };

export type { FileLocation, PromptContribution, WorkbenchView, Workspace };

// Views ------------------------------------------------------------------------------------------------------------

export interface ViewComponentProps {
  view: WorkbenchView;
  workspace: Workspace;
  /**
   * Merges `patch` into this view's saved state (`view.state`, an object), which is kept with the workspace and comes
   * back after a restart; the view draws again with it. Keep it small and JSON: tab, scroll, sizes, a URL.
   */
  setState(patch: Record<string, unknown>): void;
  /** Renames this view's tab. */
  setTitle(title: string): void;
  /**
   * The live status on this view's tab and sidebar row (working, done, needs you). Undefined clears it, so the
   * definition's `idleStatus` shows again. It outlives the component, so publish undefined when the work is over.
   */
  setStatus(status: ViewStatus | undefined): void;
  /**
   * Set when the view is drawn inside another view (`ui.EmbeddedView`) rather than as its own tab: "compact" asks
   * for the smallest useful form (an agent session: its terminal, composer and status, without the launcher's extras).
   */
  embedded?: "compact" | "full";
}

export interface ViewStatus {
  label: string;
  tone: "idle" | "ready" | "working" | "attention" | "error";
  /** Secondary text, such as the session's provider. */
  detail?: string;
  /** Something finished that the user has not looked at yet. */
  unseen?: boolean;
  description?: string;
}

export interface DestructiveConfirmation {
  title: string;
  message: string;
  /** What is lost, shown in the warning callout. */
  warning: ReactNode;
  /** The thing being removed. */
  subject: { icon: ReactNode; name: string; detail?: string; meta?: string };
  confirmLabel: string;
  /** "caution": going ahead loses nothing, it only deserves a second look (a prompt a send guard warned about). */
  tone?: "destructive" | "caution";
}

export interface ViewDefinition {
  id: string;
  label: string;
  description: string;
  /** Given a view when drawn for that open view, so the icon can reflect it; without one it stands for the view type. */
  icon: ComponentType<{ size?: number; view?: WorkbenchView }>;
  component: ComponentType<ViewComponentProps>;
  createState?: () => unknown;
  /** Whether the new-view menus offer this type; views opened by commands set it false. */
  creatable?: boolean;
  /** Title for new views; defaults to the label. */
  defaultTitle?: string;
  /** Views of this type are listed under their workspace in the left sidebar. */
  listInSidebar?: boolean;
  /** The tab's title is in italics (a preview tab, replaced by the next one). */
  isPreview?: (view: WorkbenchView) => boolean;
  /** Extra view actions shared by tabs and sidebar rows, after the close group. */
  tabMenu?: (view: WorkbenchView) => { id: string; label: string; run: () => void }[];
  /** The person clicked this view's tab or list row, or the app reopened on it; showing it some other way doesn't count. */
  onActivate?: (view: WorkbenchView) => void;
  /** Status shown when no live status has been published for the view. */
  idleStatus?: (view: WorkbenchView) => ViewStatus | undefined;
  /** Closing this view loses something worth asking about (a running agent, a conversation); undefined closes it without asking. */
  confirmClose?: (view: WorkbenchView) => DestructiveConfirmation | undefined;
}

// Panels and widgets -----------------------------------------------------------------------------------------------

export interface PanelProps {
  workspace: Workspace;
}

/** A side panel shown in the right sidebar and switched from its activity bar. */
export interface PanelDefinition {
  id: string;
  label: string;
  icon: ComponentType<{ size?: number }>;
  order?: number;
  component: ComponentType<PanelProps>;
  /** A small count or mark on the panel's activity button (such as how many files changed); renders nothing when empty. */
  badge?: ComponentType<PanelProps>;
}

/** Slots pass whatever context they have; a workspace row passes only its workspace. */
export interface WidgetProps {
  workspaceId?: string;
  viewId?: string;
}

/**
 * A component placed in a named slot. Slots today: `sidebar.footer`, `sidebar.workspace.meta`, `statusbar.start`,
 * `statusbar.end`, `settings.general`, `agent.composer.toolbar`, and `agent.session.strip`, beside a running agent's status.
 */
export interface WidgetDefinition {
  id: string;
  slot: string;
  order?: number;
  component: ComponentType<WidgetProps>;
}

// Settings ---------------------------------------------------------------------------------------------------------

/**
 * A section of Settings, with its own entry in the Settings sidebar. Open one with the `settings.open` command
 * (`{ section: id }`). The app's own sections are ordered General 10, Appearance 20, Prompt composer 40, Personas 50
 * and Instructions 60.
 */
export interface SettingsSectionDefinition {
  id: string;
  label: string;
  /** One line under the section's heading. */
  description: string;
  icon: ComponentType<{ size?: number }>;
  order?: number;
  /** `workspaceId`: the active workspace, for settings that depend on it. */
  component: ComponentType<{ workspaceId: string }>;
}

// Composer ---------------------------------------------------------------------------------------------------------

export interface PromptMenuContext {
  workspaceId: string;
  viewId: string;
  /** The agent harness the composer sends to, such as `claude.cli`; unknown before one is chosen. */
  providerId?: string;
}

export interface PromptOptionTag {
  label: string;
  icon: ComponentType<{ size?: number }>;
}

/** Settings displayed below a selected toggle. The value belongs to this draft, including in layout previews. */
export interface PromptToggleDetails {
  component: ComponentType<{ value?: string; onChange: (value: string) => void }>;
  /** Supply a short chip summary and/or replace the active toggle's prompt text. */
  describe?: (value?: string) => { summary?: string; text?: string };
}

/** A composer menu whose options add text before or after the user's prompt. */
export interface PromptMenuDefinition {
  id: string;
  label: string;
  description: string;
  icon: ComponentType<{ size?: number }>;
  order?: number;
  kind: PromptContribution["kind"];
  placement: "prepend" | "append";
  /** Whether options return to their defaults after a successful send; options may override it. */
  resetAfterSend: boolean;
  options: (context: PromptMenuContext) => PromptOptionDefinition[];
  /** Calls `listener` whenever `options` may return something different; returns an unsubscribe. */
  subscribe?: (listener: () => void) => () => void;
  /** A small marker shown beside an option, such as where it comes from. */
  optionTag?: (optionId: string, context: PromptMenuContext) => PromptOptionTag | undefined;
  /** By toggle id. Each control uses the same reset policy as its toggle. */
  toggleDetails?: Record<string, PromptToggleDetails>;
  manage?: { title: string; description: string; component: ComponentType<{ workspaceId: string; close: () => void }> };
}

export interface PromptContributor {
  id: string;
  contributions: (context: { workspaceId: string; viewId: string }) => PromptContribution[];
}

// Context menus ----------------------------------------------------------------------------------------------------

export interface ContextAction {
  id: string; label: string; run: () => void | Promise<unknown>; disabled?: boolean; destructive?: boolean; section?: string; shortcut?: string;
  /** Shown before the label; menus without room for it ignore it. */
  icon?: ReactNode;
  /** A second line under the label. */
  detail?: string;
}

/** Text selected in a file: `fromLine`–`toLine` are 1-based and inclusive. */
export interface TextSelection { location: FileLocation; text: string; fromLine: number; toLine: number }

export type MenuContext =
  | {
    kind: "workspace"; workspace: Workspace;
    /**
     * The menu is for the repository's own checkout, listed as Local beside its worktrees, not for the workspace with
     * its worktrees: leave out what acts on the whole workspace, such as removing it.
     */
    local?: boolean;
  }
  | { kind: "view"; workspace: Workspace; view: WorkbenchView }
  | { kind: "file"; workspace: Workspace; location: FileLocation; directory: boolean; available?: boolean; line?: number }
  | { kind: "selection"; workspace: Workspace; selection: TextSelection };

export interface MenuContribution { id: string; kind: MenuContext["kind"]; items: (context: MenuContext) => ContextAction[] }

// Local previews ---------------------------------------------------------------------------------------------------

/**
 * The app's end of a local preview's connection. Once the page reconnects (a reload or a navigation), it does nothing.
 *
 * - `protocol: 0`: the page said hello without a protocol. Messages are plain values: `post` sends one, `onMessage`
 *   gets the page's.
 * - `protocol: 1`: the page bridge (JSON-RPC 2.0, see the guide). `call` and `notify` reach the page's handlers; what
 *   the page asks for goes to the bridge's methods. Calls made before the page's `initialize` wait for it.
 */
export interface LocalPreviewConnection {
  readonly protocol: 0 | 1;
  /** Sends a structured-cloneable value to the page (protocol 0). */
  post(data: unknown): void;
  /** Calls a method the page handles and resolves with its result (protocol 1). Rejects after 30 s without an answer. */
  call<TResult = unknown>(method: string, params?: unknown): Promise<TResult>;
  /** Sends a notification the page may handle; nothing comes back (protocol 1). */
  notify(method: string, params?: unknown): void;
}

/** The frame itself, whether or not its page talks to the app. */
export interface LocalPreviewFrame {
  /** A PNG of the frame as it is drawn now. Fails while the frame isn't showing. */
  capture(): Promise<Uint8Array>;
  /** The page's recent console errors (uncaught exceptions included), oldest first; at most 100. */
  consoleErrors(): Promise<ConsoleEntry[]>;
  /** Loads the page again. */
  reload(): void;
}

/** One method an extension offers its page. `params` is checked before `handler` runs; a failure answers the page with an error. */
export interface BridgeMethod<TParams = unknown, TResult = unknown> {
  /** Any Standard Schema (zod, valibot, ...) for the page's params. Without one, `handler` gets the page's unchecked data. */
  params?: StandardSchemaV1<unknown, TParams>;
  handler(params: TParams): TResult | Promise<TResult>;
}

/**
 * A bridge method whose handler gets the params its schema produces:
 * `methods: { "lab.saveKnobs": bridgeMethod(KnobEdits, (edits) => save(edits)) }`.
 */
export const bridgeMethod = <TParams, TResult>(params: StandardSchemaV1<unknown, TParams>, handler: (params: TParams) => TResult | Promise<TResult>): BridgeMethod<TParams, TResult> =>
  ({ params, handler });

/**
 * What the page may ask for and hear: the policy of one preview, set by the extension that shows it. Everything the
 * page sends is untrusted; nothing outside these lists reaches the app.
 */
export interface LocalPreviewBridge {
  /** The extension's own methods, by name (`lab.saveKnobs`). */
  methods?: Record<string, BridgeMethod>;
  /**
   * The app's methods the page may call: `tasks.run`, `tasks.get`, `tasks.cancel`, `clipboard.writeText`,
   * `files.saveAs`, `notify`, `preview.capture`, and `composer.setDraft`, `composer.setContext`, `composer.attach` and
   * `composer.focus` (on the `agent` session's composer; the page can fill it in, never send it).
   * `tasks.run:<glob>` and `tasks.cancel:<glob>` limit which task ids (`tasks.run:voice.*`). Each call still passes
   * every check the app makes: a task the person must confirm still asks.
   */
  host?: string[];
  /**
   * Events the page may subscribe to: `task.started`, `task.progress`, `task.output`, `task.finished`,
   * `service.state`, `files.changed:<glob>`, and the `agent` session's `agent.turn.started`, `agent.turn.waiting` and
   * `agent.turn.finished`; `task.*` names several. Only this workspace's are sent.
   */
  events?: string[];
  /** Anything else the page should know when it connects (the tab it should open, saved knobs): `context.extension`. */
  context?: () => unknown;
  /**
   * The agent session (an agent view of this workspace, usually the extension's own child view) that the page's
   * `composer.*` methods fill in and whose `agent.turn.*` events it hears. Without one, those are refused.
   */
  agent?: string;
}

/**
 * A web page served on this machine, shown inside an extension's view: `ctx.ui.LocalPreview`. The page runs in a
 * sandboxed frame with its own origin and none of the app's access. Give it a `url`, or the id of a `service` the
 * workspace declares (the app starts it, picks its port and shows its state until it is ready).
 */
export interface LocalPreviewProps {
  /** http(s) on 127.0.0.1 or localhost, such as a game's development server. Anything else is refused. */
  url?: string;
  /** A service of this workspace's tasks.json (workspace extensions only): held while the preview is shown. */
  service?: string;
  /** With `service`: the path (and query and fragment) to open on it, such as `/#/world/feel`. */
  path?: string;
  /** The frame's accessible name. */
  title: string;
  /** What the page may use besides scripts and its own storage: sound without a click, fullscreen, writing to the clipboard. */
  allow?: FramePermission[];
  /** The page bridge: what a page that says hello with `protocol: 1` may call and hear. */
  bridge?: LocalPreviewBridge;
  /** The page asked to connect (see the guide); called again with a new connection after each reload or navigation. */
  onConnect?: (connection: LocalPreviewConnection) => void;
  /** Whatever a page without the bridge sent. It is the page's data, unchecked: validate it before acting on it. */
  onMessage?: (data: unknown) => void;
  /** The frame, once it is shown; undefined when it goes (the service stopped, the URL was refused). */
  onFrame?: (frame: LocalPreviewFrame | undefined) => void;
  className?: string;
  style?: CSSProperties;
}

// Layout -----------------------------------------------------------------------------------------------------------

/** Another view drawn inside an extension's view: `ctx.ui.EmbeddedView`. */
export interface EmbeddedViewProps {
  /** A view of the same workspace; usually a child view the extension made with `views.create({ parentViewId })`. */
  viewId: string;
  /** "compact" (the default): the view's smallest useful form, with a header to open it in its own tab. */
  variant?: "compact" | "full";
  className?: string;
  style?: CSSProperties;
}

/** Two panes with a handle between them that the person drags: `ctx.ui.Split`. */
export interface SplitProps {
  /** "horizontal" (the default) puts the panes side by side; "vertical" one above the other. */
  orientation?: "horizontal" | "vertical";
  /** The first pane's share, in percent (default 50). Keep it in view state to have it come back. */
  size?: number;
  /** The smallest share either pane can have, in percent (default 15). */
  minSize?: number;
  /** The person finished resizing: the first pane's new share, in percent. */
  onResize?: (size: number) => void;
  /** Exactly two panes. */
  children: [ReactNode, ReactNode];
  /** Its accessible name: what the handle resizes. */
  label?: string;
  className?: string;
  style?: CSSProperties;
}

// Commands ---------------------------------------------------------------------------------------------------------

export type CommandHandler<TArgs = unknown, TResult = unknown> = (args: TArgs) => TResult | Promise<TResult>;

/** What a command says about itself. Its arguments are checked against `args` before the handler runs. */
export interface CommandOptions<TArgs = unknown> {
  /**
   * A short name for people, such as "Record voice lines". A command with a title is one a person can run: it is listed
   * in the command palette and can be given a key. It is then called with `{ workspaceId }` (the workspace on screen)
   * and whatever its key binding adds, so ask for anything else it needs with `ctx.prompts`.
   */
  title?: string;
  description?: string;
  /** Groups it in the command palette, shown before the title: "Unity", "Notebook". Defaults to the extension's name. */
  category?: string;
  /** More words the palette's search finds it by. */
  keywords?: string[];
  /** `false` keeps a titled command out of the palette's list; it can still be given a key. */
  palette?: boolean;
  /** A Standard Schema (zod, valibot, arktype, ...) for the arguments; a call whose arguments fail it is refused. */
  args?: StandardSchemaV1<unknown, TArgs>;
  /**
   * Agent sessions in this workspace may run it with `dimsum command call <id> '<json>'`. Give it `args`: agents
   * are told the arguments as JSON Schema when the schema can say (zod 4 can), and whatever they send is checked. The
   * handler's result is sent back as JSON. Treat what an agent sends as untrusted, and ask the person before anything
   * that costs money or can't be undone.
   */
  agents?: boolean;
}

// Keys -------------------------------------------------------------------------------------------------------------

/**
 * A default key for a command. Written as modifiers and one key joined by `+` (`mod+shift+u`; `mod` is ⌘ on macOS and
 * Ctrl elsewhere), or as a sequence of keys separated by a space (`mod+k mod+u`). The first key needs Ctrl, Alt or ⌘,
 * or to be a function key. The person's `keybindings.json` can move it or take it away.
 */
export interface KeybindingDefinition {
  key: string;
  /** A command with a title: one of this extension's, or one of the app's. */
  command: string;
  /** Passed to the command beside `{ workspaceId }`. */
  args?: Record<string, unknown>;
}

// Prompts ----------------------------------------------------------------------------------------------------------

/** One line of text to ask the person for, in the app's own box (where the command palette shows). */
export interface PromptInputOptions {
  /** What is being asked: "Scene name". */
  title: string;
  placeholder?: string;
  /** The text the field starts with. */
  value?: string;
  /** A line under the field: what the answer is used for. */
  description?: string;
  /** Says why the text can't be accepted as it is; undefined when it can. */
  validate?: (value: string) => string | undefined;
}

export interface PromptPickItem {
  id: string;
  title: string;
  /** Shown beside the title, dimmer: a path, a kind. */
  subtitle?: string;
  /** A second line. */
  detail?: string;
  icon?: ReactNode;
  /** More words the search finds it by. */
  keywords?: string[];
}

/** A list to choose from, filtered as the person types. */
export interface PromptPickOptions {
  title: string;
  placeholder?: string;
  items: PromptPickItem[];
  /** The person may choose several; the answer is then a list. */
  multiple?: boolean;
  /** Also offer what the person typed, when it is none of the items: it comes back as an item whose id and title are the text. */
  allowOther?: boolean;
}

// File viewers -----------------------------------------------------------------------------------------------------

/** The one file a viewer shows, and all it can reach of the workspace through its props. */
export interface FileViewerFile {
  /** The workspace folder holding it. */
  root: string;
  /** Its path in that folder. */
  path: string;
  /** The file as text: at most 2 MB (`truncated`), and `binary` when it isn't text. */
  read(): Promise<FileContent>;
  /** The file's bytes, up to 25 MB. */
  readBytes(): Promise<FileBytes>;
  /** Saves text over the version last read (`expectedHash`); when the file changed on disk since, nothing is written. */
  write(content: string, expectedHash: string | null): Promise<FileWriteResult>;
  writeBytes(bytes: Uint8Array, expectedHash: string | null): Promise<FileWriteResult>;
  /** Runs when the file changes on disk (an agent edited it, the person saved it as code). Returns unsubscribe. */
  onChange(listener: () => void): () => void;
}

export interface FileViewerProps {
  file: FileViewerFile;
  workspace: Workspace;
}

/**
 * Another way to show files of some kind, inside the file's own tab: a scene's hierarchy, a table for a CSV, a
 * schematic. The tab offers it beside Code, so the text is always one click away.
 */
export interface FileViewerDefinition {
  id: string;
  /** Its name on the tab's switch: "Scene", "Table". */
  label: string;
  /** Globs of the files it shows, matched against the path in the workspace: `["**\/*.unity", "*.csv"]`. */
  patterns: string[];
  component: ComponentType<FileViewerProps>;
  /** Files it matches open in it first, instead of as code. */
  default?: boolean;
}
