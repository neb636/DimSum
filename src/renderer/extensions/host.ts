import { createElement, useCallback, useMemo, type ComponentType } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type {
  AgentActivity, AgentSessionInfo, AgentTurn, Disposable, EmbeddedViewProps, ExtensionAgents, ExtensionContext, ExtensionDefinition, ExtensionFiles, ExtensionInfo, ExtensionPrompts,
  ExtensionSecrets, ExtensionServices, ExtensionSourceControl, ExtensionTasks, FileChanges, LocalPreviewProps, PromptPickItem, PromptPickOptions, TaskRun, ViewComponentProps, ViewCreateOptions,
} from "@dimsum/sdk";
import type { AgentViewState } from "../../shared/models";
import { parseKey } from "../../shared/keybindings";
import { askInput, askPick, type PendingPrompt } from "../core/prompts";
import { findAgentTurn, useAgentTurns } from "../core/agent-turns";
import { useAgentRuntimes, type AgentRuntime } from "../core/agent-runtimes";
import { useWorkbenchStore } from "../state/workbench-store";
import { isFilesWorkspace } from "../../shared/files-workspace";
import { EmbeddedView } from "../ui/EmbeddedView";
import { Split } from "../ui/Split";
import { revertAgentTurn } from "../features/agent/turn-actions";
import { services } from "../core/services";
import { errorMessage } from "../core/errors";
import { showNotification } from "../core/notifications";
import { publishViewStatus } from "../core/view-status";
import { watchWorkspace } from "../core/workspace-watch";
import { globMatcher } from "../../shared/glob";
import { guarded, guardedIcon, guardedNode } from "./ExtensionBoundary";
import { LocalPreview } from "../ui/LocalPreview";
import type { PreviewScope } from "../ui/local-preview-bridge";
import { QrCode } from "../ui/QrCode";
import { serviceKey, updateService, useHeldService, useServices } from "../features/tasks/service-store";
import { SECRET_NAME_PATTERN } from "../../shared/tasks";
import { rememberTaskRun, useTaskRuns, waitForTaskRun } from "../features/tasks/task-store";
import { openTaskRun } from "../features/tasks/task-views";
import { TaskOutput } from "../features/tasks/TaskOutput";
import { requestSecret } from "../features/secrets/secret-requests";

/** One extension as the host knows it: running, or failed with the reason. */
export interface ExtensionRecord {
  key: string;
  info: ExtensionInfo;
  title: string;
  description?: string;
  status: "active" | "failed";
  error?: string;
  stack?: string;
}

export const useActiveExtensions = create<{ records: Record<string, ExtensionRecord> }>(() => ({ records: {} }));
const running = new Map<string, Disposable[]>();

/** Workspace extensions are known per workspace: two worktrees may each run their own copy. */
export const extensionKey = (info: Pick<ExtensionInfo, "id" | "workspaceId">) => `${info.workspaceId ?? ""}|${info.id}`;

const once = (dispose: () => void): Disposable => { let done = false; return { dispose: () => { if (!done) { done = true; dispose(); } } }; };

function createContext(info: ExtensionInfo, subscriptions: Disposable[], title: string = info.name): ExtensionContext {
  const builtin = info.layer === "builtin";
  const scope = info.layer === "workspace" ? info.workspaceId : undefined;
  const track = (dispose: () => void) => { const disposable = once(dispose); subscriptions.push(disposable); return disposable; };
  const owned = (id: string) => {
    if (!builtin && !id.startsWith(`${info.name}.`)) throw new Error(`${info.id} must prefix the ids it registers with "${info.name}." (got "${id}").`);
    return id;
  };
  // A built-in feature failing is a bug to see; an extension's component failing must not take the workbench down.
  const component = <P extends object>(inner: import("react").ComponentType<P>) => (builtin ? inner : guarded(info.id, inner));
  // Icons and ready-made content are drawn by the shell (tabs, menus, dialogs), outside the extension's own components.
  const icon = <P extends object>(inner: import("react").ComponentType<P>) => (builtin ? inner : guardedIcon(info.id, inner));
  const node = (inner: import("react").ReactNode) => (builtin ? inner : guardedNode(info.id, inner));
  /**
   * An extension's callback that the shell calls while drawing (a menu's options, a view's status) runs outside any of
   * the extension's components: a throw is reported and `fallback` used instead, so the shell keeps working.
   */
  const safe = <A extends unknown[], R>(what: string, callback: ((...args: A) => R) | undefined, fallback: (...args: A) => R): ((...args: A) => R) | undefined =>
    !callback || builtin ? callback : (...args: A) => {
      try { return callback(...args); }
      catch (error) { console.error(`Extension ${info.id}: ${what} failed:`, error); return fallback(...args); }
    };
  const root = info.layer === "workspace" ? info.root : undefined;
  const files = root ? workspaceFiles(info.id, root, track) : undefined;
  const sourceControl: ExtensionSourceControl | undefined = root ? {
    status: () => window.workbench.sourceControl.status(root),
    original: (path, base = "head") => window.workbench.sourceControl.fileAt(root, path, base),
  } : undefined;
  const tasks = root && info.workspaceId ? workspaceTasks(info.id, root, info.workspaceId) : undefined;
  const secrets = root ? workspaceSecrets(root) : undefined;
  const services_ = root ? workspaceServices(info.id, root, track) : undefined;
  const agents = extensionAgents(scope);
  // Live statuses this extension's views published: they outlive the components, so they go with the view or the extension.
  const statuses = new Set<string>();
  if (!builtin) {
    const closed = services.events.on("view.closed", ({ viewId }) => { if (statuses.delete(viewId)) publishViewStatus(viewId, undefined); });
    track(() => { closed.dispose(); for (const viewId of statuses) publishViewStatus(viewId, undefined); statuses.clear(); });
  }
  const tracked = (inner: ComponentType<ViewComponentProps>): ComponentType<ViewComponentProps> => function ExtensionView(props) {
    const { setStatus: publish, view } = props;
    const setStatus = useCallback<ViewComponentProps["setStatus"]>((status) => {
      if (status) statuses.add(view.id); else statuses.delete(view.id);
      publish(status);
    }, [publish, view.id]);
    return createElement(inner, { ...props, setStatus });
  };
  const notifications: ExtensionContext["notifications"] = {
    show: (options) => {
      // Its buttons call into this extension, so it goes when the extension reloads or stops; once it closes by
      // itself (its time ran out, the person dismissed it) there is nothing left to clean up.
      const handle = showNotification(options, () => { const index = subscriptions.indexOf(tracking); if (index >= 0) subscriptions.splice(index, 1); });
      const tracking = track(() => handle.close());
      return { ...handle, close: () => tracking.dispose(), dispose: () => tracking.dispose() };
    },
  };
  // What this extension's previews reach on its behalf (the page bridge): its folder, its file watch, its notifications.
  const previewScope: PreviewScope = {
    extensionId: info.id, root, workspaceId: info.workspaceId,
    watch: files && ((patterns, listener) => files.watch(patterns, listener)),
    notify: (options) => { notifications.show(options); },
  };
  const Preview = (props: LocalPreviewProps) => createElement(LocalPreview, { ...props, scope: previewScope });
  return {
    extension: info,
    subscriptions,
    views: { create: (options) => createView(options, scope), register: (definition) => {
      owned(definition.id);
      const { confirmClose } = definition;
      return track(services.views.register({
        ...definition, component: builtin ? definition.component : component(tracked(definition.component)), icon: icon(definition.icon),
        createState: safe(`${definition.id} createState`, definition.createState, () => undefined),
        isPreview: safe(`${definition.id} isPreview`, definition.isPreview, () => false),
        tabMenu: safe(`${definition.id} tabMenu`, definition.tabMenu, () => []),
        onActivate: safe(`${definition.id} onActivate`, definition.onActivate, () => undefined),
        idleStatus: safe(`${definition.id} idleStatus`, definition.idleStatus, () => undefined),
        // When it can't say what closing loses, ask anyway rather than close without asking.
        confirmClose: safe(`${definition.id} confirmClose`, confirmClose && !builtin ? (view) => {
          const confirmation = confirmClose(view);
          return confirmation && { ...confirmation, warning: node(confirmation.warning), subject: { ...confirmation.subject, icon: node(confirmation.subject.icon) } };
        } : confirmClose, (view) => ({
          title: `Close ${view.title}?`, message: `${definition.label} couldn't say what closing this view loses.`,
          warning: "Anything not yet saved in it may be lost.", subject: { icon: null, name: view.title }, confirmLabel: "Close view",
        })),
      }, scope));
    } },
    panels: { register: (definition) => { owned(definition.id); return track(services.panels.register({ ...definition, icon: icon(definition.icon), component: component(definition.component), badge: definition.badge && component(definition.badge) }, scope)); } },
    widgets: { register: (definition) => { owned(definition.id); return track(services.widgets.register({ ...definition, component: component(definition.component) }, scope)); } },
    settings: { register: (definition) => { owned(definition.id); return track(services.settingsSections.register({ ...definition, icon: icon(definition.icon), component: component(definition.component) }, scope)); } },
    commands: {
      // An extension's commands are grouped under its name in the palette unless it says otherwise.
      register: (id, handler, options) => track(services.commands.register(owned(id), handler, scope,
        options?.title && !builtin && options.category === undefined ? { ...options, category: title } : options, builtin ? "app" : "extension")),
      // The lookup uses the extension's own workspace whatever the arguments look like, so its commands are found.
      execute: (id, args) => {
        // A workspace extension drives only its own workspace's agent sessions: the id it passes, and the view it names.
        if (scope && id.startsWith("agent.composer.")) {
          const target = args as { workspaceId?: unknown; viewId?: unknown } | undefined;
          if (target?.workspaceId !== scope) return Promise.reject(new Error(`${id} takes this workspace's own id (${scope}) as its workspaceId.`));
          const own = useWorkbenchStore.getState().workspaces.find((workspace) => workspace.id === scope)?.views.some((view) => view.id === target.viewId);
          if (!own) return Promise.reject(new Error(`${id} acts only on an agent session of this workspace.`));
        }
        return services.commands.execute(id, scope && args === undefined ? { workspaceId: scope } : args, scope, builtin ? "app" : "extension");
      },
    },
    keybindings: { register: (binding) => {
      const parsed = parseKey(binding.key, window.workbench.platform === "darwin");
      if ("error" in parsed) throw new Error(`${info.id}: ${parsed.error}`);
      return track(services.keybindings.register({ ...binding, owner: info.id }, scope));
    } },
    prompts: extensionPrompts(track, node, safe),
    fileViewers: { register: (definition) => {
      owned(definition.id);
      if (!definition.patterns.length) throw new Error(`${definition.id} needs patterns: the files it shows.`);
      return track(services.fileViewers.register({ ...definition, component: component(definition.component) }, scope));
    } },
    notifications,
    promptMenus: { register: (menu) => {
      owned(menu.id);
      if (builtin) return track(services.promptMenus.register(menu, scope));
      const { optionTag } = menu;
      return track(services.promptMenus.register({
        ...menu, icon: icon(menu.icon),
        options: safe(`${menu.id} options`, menu.options, () => []) ?? menu.options,
        subscribe: safe(`${menu.id} subscribe`, menu.subscribe, () => () => undefined),
        optionTag: safe(`${menu.id} optionTag`, optionTag && ((optionId, context) => { const tag = optionTag(optionId, context); return tag && { ...tag, icon: icon(tag.icon) }; }), () => undefined),
        toggleDetails: menu.toggleDetails && Object.fromEntries(Object.entries(menu.toggleDetails).map(([id, details]) => [id, {
          component: component(details.component),
          describe: safe(`${menu.id} ${id} details`, details.describe, () => ({})),
        }])),
        manage: menu.manage && { ...menu.manage, component: guarded(info.id, menu.manage.component) },
      }, scope));
    } },
    promptContributors: { register: (contributor) => {
      owned(contributor.id);
      const contributions = safe(`${contributor.id} contributions`, contributor.contributions, () => []) ?? contributor.contributions;
      return track(services.promptContributors.register({ ...contributor, contributions }, scope));
    } },
    contextMenus: { register: (contribution) => {
      owned(contribution.id);
      const items = builtin ? contribution.items : safe(`${contribution.id} items`, (context: Parameters<typeof contribution.items>[0]) =>
        contribution.items(context).map((action) => (action.icon === undefined ? action : { ...action, icon: node(action.icon) })), () => []) ?? contribution.items;
      return track(services.contextMenus.register({ ...contribution, items }, scope));
    } },
    beforeSend: (guards) => {
      // Each guard is tracked as soon as it is installed, so one failing registration can't leave the earlier ones behind.
      const added = (Array.isArray(guards) ? guards : [guards]).map((guard) => track(services.sendGuards.register({ ...guard, id: owned(guard.id) }, scope)));
      return once(() => added.forEach((guard) => guard.dispose()));
    },
    events: { on: (name, handler) => {
      // A workspace extension hears about its own folder's task runs and its own workspace's agent turns only.
      const scoped = root && name.startsWith("task.") ? ((event: Parameters<typeof handler>[0]) => {
        const where = "run" in event ? (event.run as TaskRun).root : (event as { root?: string }).root;
        if (where === root) handler(event);
      }) as typeof handler : scope && name.startsWith("agent.turn.") ? ((event: Parameters<typeof handler>[0]) => {
        if ((event as { workspaceId?: string }).workspaceId === scope) handler(event);
      }) as typeof handler : handler;
      const subscription = services.events.on(name, scoped);
      return track(() => subscription.dispose());
    } },
    files,
    sourceControl,
    tasks,
    secrets,
    services: services_,
    agents,
    ui: {
      LocalPreview: Preview, TaskOutput: ({ runId }) => createElement(TaskOutput, { runId, workspaceId: info.workspaceId }), QrCode,
      EmbeddedView: (props: EmbeddedViewProps) => createElement(EmbeddedView, { ...props, workspaceId: scope }),
      Split,
    },
  };
}

/**
 * Opens a view for an extension: in its own workspace (a workspace extension), or the one named or shown. A child view
 * of an agent session runs in the workspace's own folder, so its edits are the ones the extension's page shows.
 */
function createView({ type, title, state, parentViewId, workspaceId }: ViewCreateOptions, scope: string | undefined): string {
  const store = useWorkbenchStore.getState();
  const workspace = store.workspaces.find((item) => item.id === (scope ?? workspaceId ?? store.activeWorkspaceId));
  if (!workspace || isFilesWorkspace(workspace)) throw new Error("There is no such workspace to open the view in.");
  const definition = services.views.get(type, workspace.id);
  if (!definition) throw new Error(`Unknown view type: ${type}`);
  if (parentViewId && !workspace.views.some((view) => view.id === parentViewId)) throw new Error("The parent view isn't one of that workspace's.");
  const initial = definition.createState?.();
  const merged: Record<string, unknown> = { ...(initial && typeof initial === "object" ? initial : {}), ...state };
  if (definition.id === "agent") {
    if (title !== undefined) merged.autoTitle = false;
    if (parentViewId) Object.assign(merged, { cwd: workspace.path, runIn: { kind: "checkout" }, pinned: true });
  }
  return store.createView(workspace.id, definition.id, title ?? definition.defaultTitle ?? definition.label, merged, parentViewId);
}

/**
 * An extension's questions to the person. One that is still open when the extension stops or reloads is withdrawn,
 * and what an extension puts into the app's box (an icon, its own check of the text) can't break the box.
 */
function extensionPrompts(
  track: (dispose: () => void) => Disposable,
  node: (inner: import("react").ReactNode) => import("react").ReactNode,
  safe: <A extends unknown[], R>(what: string, callback: ((...args: A) => R) | undefined, fallback: (...args: A) => R) => ((...args: A) => R) | undefined,
): ExtensionPrompts {
  const open = async <T,>(pending: PendingPrompt<T>): Promise<T | undefined> => {
    const tracking = track(pending.cancel);
    try { return await pending.answer; } finally { tracking.dispose(); }
  };
  const pick = async (options: PromptPickOptions): Promise<PromptPickItem | PromptPickItem[] | undefined> => {
    const chosen = await open(askPick({ ...options, items: options.items.map((item) => (item.icon === undefined ? item : { ...item, icon: node(item.icon) })) }));
    // The answer is the extension's own items, not the copies drawn with a guarded icon.
    const own = chosen?.map((item) => options.items.find((candidate) => candidate.id === item.id) ?? item);
    return options.multiple ? own : own?.[0];
  };
  return {
    input: (options) => open(askInput({ ...options, validate: safe("a prompt's validate", options.validate, () => undefined) })),
    pick: pick as ExtensionPrompts["pick"],
  };
}

const NO_TURNS: AgentTurn[] = [];

function activityOf(runtime: AgentRuntime | undefined): AgentActivity {
  const status = runtime?.status;
  if (!runtime) return "none";
  if (!status || status.lifecycle === "starting") return "starting";
  if (status.lifecycle === "exited" || status.lifecycle === "failed") return "stopped";
  return status.activity === "working" ? "working" : status.activity === "waiting-for-input" ? "waiting" : status.activity === "ready" ? "ready" : "starting";
}

/** Agent sessions an extension can see: its own workspace's (a workspace extension), or every one. */
function extensionAgents(scope: string | undefined): ExtensionAgents {
  const visible = (viewId: string) => useWorkbenchStore.getState().workspaces.some((workspace) => (!scope || workspace.id === scope)
    && workspace.views.some((view) => view.id === viewId && view.type === "agent"));
  const session = (viewId: string) => { if (!visible(viewId)) throw new Error("There is no such agent session in this workspace."); return viewId; };
  const turn = (turnId: string) => {
    const found = findAgentTurn(turnId);
    if (!found || !visible(found.viewId)) throw new Error("There is no such agent turn in this workspace.");
    return found;
  };
  const sessions = (workspaces: ReturnType<typeof useWorkbenchStore.getState>["workspaces"], runtimes: Record<string, AgentRuntime>): AgentSessionInfo[] =>
    workspaces.filter((workspace) => !scope || workspace.id === scope).flatMap((workspace) => workspace.views.filter((view) => view.type === "agent").map((view) => {
      const state = (view.state ?? {}) as AgentViewState;
      const runtime = runtimes[view.id];
      const conversationId = runtime?.controller.conversationId ?? state.conversation?.id;
      return {
        viewId: view.id, workspaceId: workspace.id, title: view.title, folder: state.cwd ?? workspace.path, activity: activityOf(runtime),
        ...(runtime?.providerId ?? state.providerId ? { providerId: runtime?.providerId ?? state.providerId } : {}), ...(conversationId ? { conversationId } : {}),
      };
    }));
  return {
    sessions: () => sessions(useWorkbenchStore.getState().workspaces, useAgentRuntimes.getState().sessions),
    useSessions: () => {
      const workspaces = useWorkbenchStore((state) => state.workspaces);
      const runtimes = useAgentRuntimes((state) => state.sessions);
      return useMemo(() => sessions(workspaces, runtimes), [workspaces, runtimes]);
    },
    turns: (viewId) => [...useAgentTurns.getState().views[session(viewId)] ?? NO_TURNS],
    useTurns: (viewId) => useAgentTurns((state) => viewId && visible(viewId) ? state.views[viewId] ?? NO_TURNS : NO_TURNS),
    useActivity: (viewId) => useAgentRuntimes((state) => viewId && visible(viewId) ? activityOf(state.sessions[viewId]) : "none"),
    diff: async (turnId, path) => window.workbench.agent.turnDiff(turn(turnId).id, path),
    revert: async (turnId) => revertAgentTurn(turn(turnId)),
  };
}

/** A workspace extension's tasks: the ones its folder declares, run there, and only that folder's runs. */
function workspaceTasks(extensionId: string, root: string, workspaceId: string): ExtensionTasks {
  const mine = (run: TaskRun | undefined) => run?.root === root ? run : undefined;
  const runsOf = (runs: Record<string, TaskRun>, taskId?: string) =>
    Object.values(runs).filter((run) => run.root === root && (!taskId || run.taskId === taskId)).sort((a, b) => a.createdAt - b.createdAt);
  const own = (runId: string) => {
    const run = mine(useTaskRuns.getState().runs[runId]);
    if (!run) throw new Error("That run isn't one of this workspace's.");
    return run;
  };
  return {
    definitions: () => window.workbench.tasks.definitions(root),
    run: async (taskId, args = {}, options) => {
      const run = await window.workbench.tasks.run(root, taskId, args, { kind: "extension", id: extensionId });
      rememberTaskRun(run);
      // A terminal program is typed into, so it always gets its tab.
      if (options?.show || run.interactive) openTaskRun(workspaceId, run);
      return run;
    },
    get: (runId) => mine(useTaskRuns.getState().runs[runId]),
    list: (taskId) => runsOf(useTaskRuns.getState().runs, taskId),
    wait: async (runId) => { own(runId); return waitForTaskRun(runId); },
    cancel: async (runId) => { own(runId); await window.workbench.tasks.cancel(runId); },
    open: (runId) => openTaskRun(workspaceId, own(runId)),
    useRun: (runId) => useTaskRuns((state) => runId ? mine(state.runs[runId]) : undefined),
    useRuns: (taskId) => useTaskRuns(useShallow((state) => runsOf(state.runs, taskId))),
  };
}

/** A workspace extension's services: held in its own folder, in its name. */
function workspaceServices(extensionId: string, root: string, track: (dispose: () => void) => Disposable): ExtensionServices {
  const startedBy = { kind: "extension" as const, id: extensionId };
  const get = (serviceId: string) => useServices.getState().services[serviceKey(root, serviceId)];
  const remember = (service: Awaited<ReturnType<typeof window.workbench.services.restart>>) => { updateService(service); return service; };
  return {
    acquire: async (serviceId) => {
      // Tracked before asking, so an extension that stops while the lease is on its way still lets it go.
      let leaseId: string | undefined;
      let released = false;
      const release = (id: string) => { void window.workbench.services.release(id).catch(() => undefined); };
      const lease = track(() => { released = true; if (leaseId) release(leaseId); });
      try {
        const acquired = await window.workbench.services.acquire(root, serviceId, startedBy);
        leaseId = acquired.leaseId;
        if (released) { release(acquired.leaseId); throw new Error(`${extensionId} stopped before ${serviceId} was held.`); }
        updateService(acquired.service);
        return { service: acquired.service, dispose: () => lease.dispose() };
      } catch (error) {
        lease.dispose();
        throw error;
      }
    },
    use: (serviceId) => useHeldService(root, serviceId, startedBy).service,
    get,
    list: () => Object.values(useServices.getState().services).filter((service) => service.root === root && service.leases > 0),
    restart: async (serviceId) => remember(await window.workbench.services.restart(root, serviceId, startedBy)),
    setLan: async (serviceId, on) => remember(await window.workbench.services.setLan(root, serviceId, on, startedBy)),
  };
}

/** A workspace extension's secrets: names and whether each is set, the app's own field to set one, and delete. */
function workspaceSecrets(root: string): ExtensionSecrets {
  const checked = (name: string) => { if (!SECRET_NAME_PATTERN.test(name)) throw new Error(`${name} isn't a secret name: use letters, digits and underscores.`); return name; };
  return {
    status: async (names) => {
      const { secrets } = await window.workbench.secrets.status(root);
      if (!names) return secrets.filter((secret) => secret.tasks.length).map(({ name, set }) => ({ name, set }));
      return names.map((name) => ({ name, set: secrets.some((secret) => secret.name === name && secret.set) }));
    },
    set: async (name) => requestSecret(root, checked(name)),
    delete: (name) => window.workbench.secrets.delete(root, checked(name)),
  };
}

/** The most paths `files.exists` takes at once (`fileExistsSchema`). */
const EXISTS_BATCH = 200;
/** Above this many matching paths in one batch, a watch reports `unknown` instead of naming them. */
const WATCH_DETAIL_LIMIT = 2_000;

/** A workspace extension's files: everything relative to its own workspace folder (a worktree's own, in a worktree). */
function workspaceFiles(extensionId: string, root: string, track: (dispose: () => void) => Disposable): ExtensionFiles {
  const api = window.workbench.files;
  const read = (path: string) => api.read(root, path);
  const write = (path: string, content: string, expectedHash: string | null) => api.write(root, path, content, expectedHash);
  const stat = (path: string) => api.stat(root, path);
  return {
    read,
    list: (path = "") => api.list(root, path),
    write,
    readBytes: (path) => api.readBytes(root, path),
    writeBytes: (path, bytes, expectedHash) => api.writeBytes(root, path, bytes, expectedHash),
    stat,
    mkdir: (path) => api.mkdir(root, path),
    update: async (path, change) => {
      for (let attempt = 0; attempt < 5; attempt++) {
        const found = await stat(path);
        if (found && found.kind !== "file") throw new Error(`${path} is a folder.`);
        const file = found ? await read(path) : undefined;
        if (file && (file.binary || file.truncated)) throw new Error(`${path} isn't a text file under 2 MB.`);
        const current = file?.content ?? null;
        const next = await change(current);
        if (next === undefined || next === current) return { changed: false, ...(file ? { hash: file.hash } : {}) };
        const result = await write(path, next, file?.hash ?? null);
        if (result.ok) return { changed: true, hash: result.hash };
      }
      throw new Error(`${path} kept changing while it was being updated, so nothing was saved.`);
    },
    watch: (patterns, listener) => {
      const matches = globMatcher(patterns);
      let stopped = false;
      // Batches are sorted out one after another, so a listener never hears about a later change before an earlier one.
      let queue = Promise.resolve();
      const unknown: FileChanges = { changed: [], deleted: [], unknown: true };
      const sort = async (paths: string[]): Promise<FileChanges | undefined> => {
        if (paths.includes("")) return unknown;
        const relevant = paths.filter((path) => path !== ".git" && matches(path));
        if (!relevant.length) return undefined;
        // A checkout or an install changes files by the thousand: say so rather than look at each.
        if (relevant.length > WATCH_DETAIL_LIMIT) return unknown;
        const batches = Array.from({ length: Math.ceil(relevant.length / EXISTS_BATCH) }, (_, index) => relevant.slice(index * EXISTS_BATCH, (index + 1) * EXISTS_BATCH));
        const existing = new Set((await Promise.all(batches.map((batch) => api.exists(root, batch)))).flat());
        const others = relevant.filter((path) => !existing.has(path));
        // `exists` answers for files only: anything else still there is a folder the system named.
        const found = await Promise.all(others.map((path) => stat(path).catch(() => null)));
        const present = new Set([...existing, ...others.filter((_, index) => found[index])]);
        return { changed: relevant.filter((path) => present.has(path)), deleted: others.filter((_, index) => !found[index]) };
      };
      const stop = watchWorkspace(root, (event) => {
        queue = queue.then(async () => {
          // When the changes can't be sorted out, the listener still hears that something changed.
          const changes = await sort(event.paths).catch((error: unknown) => {
            console.warn(`Extension ${extensionId}: couldn't sort out a file change:`, error);
            return unknown;
          });
          if (changes && !stopped) listener(changes);
        }).catch((error: unknown) => console.error(`Extension ${extensionId}: a file watch listener failed:`, error));
      });
      return track(() => { stopped = true; stop(); });
    },
  };
}

function setRecord(record: ExtensionRecord): void {
  useActiveExtensions.setState((state) => ({ records: { ...state.records, [record.key]: record } }));
}

/**
 * Runs an extension's `activate`. Whatever it registered before failing is removed again, so a broken extension
 * leaves nothing half-installed. Activating one that is already running replaces it (a reload). Undefined when it was
 * stopped or replaced before its `activate` finished: what it registered is gone too.
 */
export async function activateExtension(definition: ExtensionDefinition, info: ExtensionInfo): Promise<ExtensionRecord | undefined> {
  const key = extensionKey(info);
  deactivateExtension(key, false);
  const subscriptions: Disposable[] = [];
  running.set(key, subscriptions);
  const base = { key, info, title: definition.name ?? info.name, description: definition.description };
  try {
    const result = await definition.activate(createContext(info, subscriptions, base.title));
    if (result) subscriptions.push(result);
    if (running.get(key) !== subscriptions) { disposeAll(subscriptions); return undefined; }
    const record: ExtensionRecord = { ...base, status: "active" };
    setRecord(record);
    services.events.emit("extension.activated", { extensionId: info.id, workspaceId: info.workspaceId });
    return record;
  } catch (error) {
    disposeAll(subscriptions);
    if (running.get(key) !== subscriptions) return undefined;
    running.delete(key);
    const record: ExtensionRecord = { ...base, status: "failed", error: errorMessage(error), stack: error instanceof Error ? error.stack : undefined };
    setRecord(record);
    services.events.emit("extension.failed", { extensionId: info.id, workspaceId: info.workspaceId, error: record.error ?? "" });
    if (info.layer === "builtin") throw error;
    return record;
  }
}

/** Removes everything the extension registered. With `forget`, it also leaves the list of known extensions. */
export function deactivateExtension(key: string, forget = true): void {
  const subscriptions = running.get(key);
  running.delete(key);
  if (subscriptions) disposeAll(subscriptions);
  if (forget && useActiveExtensions.getState().records[key]) {
    useActiveExtensions.setState((state) => { const records = { ...state.records }; delete records[key]; return { records }; });
  }
}

function disposeAll(subscriptions: Disposable[]): void {
  for (const subscription of subscriptions.splice(0).reverse()) {
    try { subscription.dispose(); } catch (error) { console.error("An extension's clean-up failed:", error); }
  }
}
