import { create } from "zustand";
import type { ExtensionInfo } from "@dimsum/sdk";
import { APP_DIR, EXTENSIONS_DIR, EXTENSION_STATUS_FILE } from "../../shared/app-identity";
import type { ApprovalNeeded, DimsumSettings, ExtensionListing, ExtensionStatusReport } from "../../shared/dimsum";
import { isFilesWorkspace } from "../../shared/files-workspace";
import type { Workspace } from "../../shared/models";
import { layersOf, layerValue, loadConfig, saveConfig, useConfigLayers } from "../core/config-layers";
import { errorMessage } from "../core/errors";
import { watchWorkspace } from "../core/workspace-watch";
import { useWorkbenchStore } from "../state/workbench-store";
import { activateExtension, deactivateExtension, extensionKey, useActiveExtensions } from "./host";
import { loadExtensionScript } from "./runtime";

/** What the Extensions panel shows for one installed extension in one workspace. */
export interface InstalledExtension extends ExtensionListing {
  /** Per workspace for workspace extensions; user extensions run once, for every workspace. */
  key: string;
  workspaceId?: string;
  disabled: boolean;
  state: "needs-trust" | "needs-approval" | "disabled" | "loading" | "active" | "failed";
  error?: string;
  /** The files as they are now need the person's approval. With `state` "active", the version allowed before still runs. */
  approval?: ApprovalNeeded;
}

/** Installed extensions as last listed: user ones under "", workspace ones under their workspace id. */
export const useInstalledExtensions = create<{
  byWorkspace: Record<string, ExtensionListing[]>;
  loading: Record<string, true>;
  errors: Record<string, string>;
  /** User extensions whose last load the main process refused until the person allows it, by key. */
  approvals: Record<string, ApprovalNeeded>;
}>(() => ({ byWorkspace: {}, loading: {}, errors: {}, approvals: {} }));

function setApproval(key: string, needed: ApprovalNeeded | undefined): void {
  if (useInstalledExtensions.getState().approvals[key] === needed) return;
  useInstalledExtensions.setState((state) => { const { [key]: _, ...approvals } = state.approvals; void _; return { approvals: needed ? { ...approvals, [key]: needed } : approvals }; });
}

const USER = "";
const listingKey = (listing: ExtensionListing, workspaceId?: string) => extensionKey({ id: listing.id, workspaceId: listing.layer === "workspace" ? workspaceId : undefined });

/** Extension ids turned off by any layer of `settings.json` that applies here. */
export function disabledExtensions(root?: string): Set<string> {
  const layers = layersOf("settings", root);
  return new Set((["user", "workspace", "local"] as const).flatMap((scope) => layerValue<DimsumSettings>(layers, scope)?.extensions?.disabled ?? []));
}

/** Turns an extension on or off for this person: a workspace extension in this workspace only, a user one everywhere. */
export function setExtensionEnabled(listing: Pick<ExtensionListing, "id" | "layer" | "root">, enabled: boolean): Promise<string | undefined> {
  const scope = listing.layer === "workspace" ? "local" : "user";
  return saveConfig<DimsumSettings>("settings", scope, listing.root, (current) => {
    const disabled = new Set(current?.extensions?.disabled ?? []);
    if (enabled) disabled.delete(listing.id); else disabled.add(listing.id);
    return { ...current, version: 1, extensions: { ...current?.extensions, disabled: [...disabled].sort() } };
  });
}

const inflight = new Map<string, Promise<void>>();
/** Bumped when an extension stops being wanted, so a start still bundling for it never activates. */
const generations = new Map<string, number>();
const generationOf = (key: string) => generations.get(key) ?? 0;
/** A reload asked for while that extension was still starting: it runs again once the start settles. */
const reloadAfter = new Map<string, string | undefined>();
const stopWanting = (key: string) => { generations.set(key, generationOf(key) + 1); reloadAfter.delete(key); };
/** The workspace files each workspace extension was last built from (it may import code from anywhere in its workspace). */
const builtFrom = new Map<string, Set<string>>();
/** Whether a change touched a file one of this workspace's extensions was built from. */
const touchesBuiltFiles = (workspaceId: string, paths: string[]) => {
  for (const [key, inputs] of builtFrom) if (key.startsWith(`${workspaceId}|`) && paths.some((path) => inputs.has(path))) return true;
  return false;
};

/** The last report written per extension, so an unchanged one (disabled, waiting for trust) isn't written again. */
const reported = new Map<string, string>();
/**
 * Leaves the extension's status where an agent editing it can read it (`.status.json`). A load or activation always
 * writes, so the time moves with every save; the states that last until something changes write once.
 */
function report(listing: ExtensionListing, status: ExtensionStatusReport, always = false): void {
  const clipped = { ...status, ...(status.error ? { error: status.error.slice(0, 9_000) } : {}), ...(status.stack ? { stack: status.stack.slice(0, 19_000) } : {}) };
  const key = `${listing.root ?? ""}|${listing.id}`;
  const body = JSON.stringify(clipped);
  if (!always && reported.get(key) === body) return;
  reported.set(key, body);
  window.workbench.extensions.reportStatus(listing.id, listing.root, clipped).catch(() => undefined);
}

/** Starts one extension, and starts it once more if a reload came in meanwhile (a newer save, or Reload). */
function launch(key: string, listing: ExtensionListing, workspace?: Workspace): void {
  const run = start(listing, workspace).finally(() => {
    inflight.delete(key);
    if (!reloadAfter.has(key)) return;
    const workspaceId = reloadAfter.get(key);
    reloadAfter.delete(key);
    const latest = workspaceId === undefined ? undefined : useWorkbenchStore.getState().workspaces.find((item) => item.id === workspaceId);
    if (workspaceId !== undefined && !latest) return;
    void reconcile(latest, false, new Set([listing.id]));
  });
  inflight.set(key, run);
}

async function start(listing: ExtensionListing, workspace?: Workspace): Promise<void> {
  const info: ExtensionInfo = {
    id: listing.id, name: listing.name, layer: listing.layer,
    ...(listing.layer === "workspace" && workspace ? { workspaceId: workspace.id, root: workspace.path } : {}),
  };
  const key = extensionKey(info);
  const generation = generationOf(key);
  const stale = () => generationOf(key) !== generation;
  const loaded = await window.workbench.extensions.load(listing.id, listing.root).catch((error: unknown) => ({ ok: false as const, error: errorMessage(error) }));
  // A reload that fails keeps the version already running, and says why.
  const fail = (error: string) => {
    const running = useActiveExtensions.getState().records[key];
    useActiveExtensions.setState((state) => ({ records: { ...state.records, [key]: { key, info, title: running?.title ?? listing.name, description: running?.description, status: running?.status === "active" ? "active" : "failed", error } } }));
    // The file says what the newest save did, even while the last good version keeps running.
    report(listing, { status: "failed", error }, true);
  };
  if (stale()) return;
  const approval = !loaded.ok && "approval" in loaded ? loaded.approval : undefined;
  setApproval(key, approval);
  if (approval) {
    // The version allowed before keeps running until this window closes; an error it shows was about an older save.
    const running = useActiveExtensions.getState().records[key];
    if (running?.status === "active") useActiveExtensions.setState((state) => ({ records: { ...state.records, [key]: { ...running, error: undefined } } }));
    else deactivateExtension(key);
    report(listing, { status: "waiting-for-approval" }, true);
    return;
  }
  if (!loaded.ok) { fail(loaded.error); return; }
  if (listing.layer === "workspace") builtFrom.set(key, new Set(loaded.inputs));
  let definition;
  try { definition = await loadExtensionScript(loaded.url); }
  catch (error) { if (!stale()) fail(errorMessage(error)); return; }
  // Trust was reset, it was turned off, or its workspace closed while it was loading.
  if (stale()) return;
  const record = await activateExtension(definition, info);
  if (!record) return;
  report(listing, record.status === "active" ? { status: "running" } : { status: "failed", error: record.error, stack: record.stack }, true);
}

/** Lists, and starts or stops, the extensions of one workspace (and the user's, with `workspace` undefined). */
async function reconcile(workspace: Workspace | undefined, relist: boolean, reload: Set<string> = new Set()): Promise<void> {
  const slot = workspace?.id ?? USER;
  const root = workspace?.path;
  let listings = useInstalledExtensions.getState().byWorkspace[slot];
  if (relist || !listings) {
    useInstalledExtensions.setState((state) => ({ loading: { ...state.loading, [slot]: true } }));
    try {
      listings = (await window.workbench.extensions.list(root)).filter((item) => (workspace ? item.layer === "workspace" : item.layer === "user"));
      useInstalledExtensions.setState((state) => { const { [slot]: _, ...errors } = state.errors; void _; return { byWorkspace: { ...state.byWorkspace, [slot]: listings ?? [] }, errors }; });
    } catch (error) {
      listings = [];
      useInstalledExtensions.setState((state) => ({ errors: { ...state.errors, [slot]: errorMessage(error) } }));
    } finally {
      useInstalledExtensions.setState((state) => { const { [slot]: _, ...loading } = state.loading; void _; return { loading }; });
    }
  }
  // Know what is turned off before starting anything, so a disabled extension never runs, not even briefly.
  if (!useConfigLayers.getState()[`settings\0${root ?? ""}`]) await loadConfig("settings", root);
  const disabled = disabledExtensions(root);
  const wanted = new Set<string>();
  for (const listing of listings) {
    const key = listingKey(listing, workspace?.id);
    if (!listing.trusted) { report(listing, { status: "waiting-for-trust" }); continue; }
    if (disabled.has(listing.id)) { report(listing, { status: "disabled" }); continue; }
    wanted.add(key);
    const record = useActiveExtensions.getState().records[key];
    if (record && !reload.has(listing.id) && record.status === "active") continue;
    if (record && !reload.has(listing.id) && record.status === "failed" && !relist) continue;
    if (inflight.has(key)) {
      // The running start may have bundled an older revision: build again when it is done.
      if (reload.has(listing.id)) reloadAfter.set(key, workspace?.id);
      continue;
    }
    launch(key, listing, workspace);
  }
  // Removed, turned off, or no longer trusted: stop it.
  for (const record of Object.values(useActiveExtensions.getState().records)) {
    if (record.info.layer === "builtin" || (record.info.workspaceId ?? USER) !== slot) continue;
    if (!wanted.has(record.key)) deactivateExtension(record.key);
  }
  for (const listing of listings) {
    const key = listingKey(listing, workspace?.id);
    if (!wanted.has(key) && inflight.has(key)) stopWanting(key);
  }
  await Promise.all([...inflight.values()]);
}

/** Every installed extension known for a workspace, with what it is doing there. */
export function installedFor(workspace: Workspace | undefined): InstalledExtension[] {
  const { byWorkspace, approvals } = useInstalledExtensions.getState();
  const records = useActiveExtensions.getState().records;
  const disabled = disabledExtensions(workspace && !isFilesWorkspace(workspace) ? workspace.path : undefined);
  // A user extension runs once for every workspace, so only `~/.dimsum/settings.json` turns it off (as `reconcile` does).
  const userDisabled = disabledExtensions(undefined);
  const listings = [...(byWorkspace[USER] ?? []), ...(workspace ? byWorkspace[workspace.id] ?? [] : [])];
  return listings.map((listing) => {
    const workspaceId = listing.layer === "workspace" ? workspace?.id : undefined;
    const key = listingKey(listing, workspaceId);
    const record = records[key];
    const isDisabled = (listing.layer === "user" ? userDisabled : disabled).has(listing.id);
    const approval = isDisabled ? undefined : approvals[key];
    const state: InstalledExtension["state"] = !listing.trusted ? "needs-trust" : isDisabled ? "disabled"
      : record?.status === "active" ? "active" : approval ? "needs-approval" : record?.status === "failed" ? "failed" : "loading";
    return { ...listing, key, workspaceId, disabled: isDisabled, state, error: record?.error, approval };
  });
}

/** Asks the person to trust the workspace, then starts its extensions. */
export async function trustWorkspaceExtensions(workspace: Workspace): Promise<void> {
  await window.workbench.extensions.trust(workspace.path);
  // Trusting a repository also trusts its worktrees, which may be open as workspaces of their own.
  await relistWorkspaceExtensions();
}

/** Has the main process ask the person to allow a user extension as it is now, then runs it. */
export async function allowExtension(listing: ExtensionListing): Promise<void> {
  if (await window.workbench.extensions.requestApproval(listing.id)) await reconcile(undefined, true, new Set([listing.id]));
}

/** Turns live edits of a user extension on (the main process asks the person first) or off. */
export async function developExtension(listing: ExtensionListing, on: boolean): Promise<void> {
  if (await window.workbench.extensions.develop(listing.id, on) !== on) return;
  // What ran under Develop may never have been allowed, so it stops; the version in the folder starts again if it was.
  // A start that main let through before that is void too: the reconcile below starts over.
  if (!on) { stopWanting(listingKey(listing)); deactivateExtension(listingKey(listing)); }
  await reconcile(undefined, true, new Set([listing.id]));
}

/** Lists every open workspace again (after trust was granted or cleared), starting or stopping their extensions. */
export async function relistWorkspaceExtensions(): Promise<void> {
  await Promise.all(useWorkbenchStore.getState().workspaces.filter((item) => !isFilesWorkspace(item)).map((item) => reconcile(item, true)));
}

export async function reloadExtensions(workspace: Workspace | undefined): Promise<void> {
  const ids = new Set(Object.values(useActiveExtensions.getState().records).filter((record) => record.info.layer !== "builtin").map((record) => record.info.id));
  await reconcile(undefined, true, ids);
  if (workspace && !isFilesWorkspace(workspace)) await reconcile(workspace, true, ids);
}

/**
 * Keeps every workspace's extensions running while the workspace is open, and the user's always. A change under
 * `.dimsum/` reloads the extensions there (a syntax error keeps the last version that worked).
 */
export function startWorkspaceExtensions(): () => void {
  const watches = new Map<string, () => void>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const later = (slot: string, run: () => void) => { clearTimeout(timers.get(slot)); timers.set(slot, setTimeout(run, 200)); };
  // A code change waiting out the debounce still needs its rebuild when a settings-only change follows it.
  const rebuildDue = new Set<string>();
  const folders = () => useWorkbenchStore.getState().workspaces.filter((workspace) => !isFilesWorkspace(workspace));
  const changedIn = (paths: string[]) => paths.some((path) => path === "" || path === APP_DIR || path.startsWith(`${APP_DIR}/`));
  const reloadSlot = (workspace: Workspace | undefined) => {
    const slot = workspace?.id ?? USER;
    const ids = new Set((useInstalledExtensions.getState().byWorkspace[slot] ?? []).map((listing) => listing.id));
    void reconcile(workspace, true, ids);
  };
  let last = "";
  const sync = () => {
    if (!useWorkbenchStore.getState().isHydrated) return;
    const current = folders();
    const key = current.map((workspace) => `${workspace.id}\0${workspace.path}`).join("\n");
    if (key === last) return;
    last = key;
    for (const [workspaceId, stop] of watches) {
      if (current.some((workspace) => workspace.id === workspaceId)) continue;
      stop();
      watches.delete(workspaceId);
      clearTimeout(timers.get(workspaceId));
      timers.delete(workspaceId);
      rebuildDue.delete(workspaceId);
      for (const record of Object.values(useActiveExtensions.getState().records)) if (record.info.workspaceId === workspaceId) deactivateExtension(record.key);
      for (const key of inflight.keys()) if (key.startsWith(`${workspaceId}|`)) stopWanting(key);
      for (const key of builtFrom.keys()) if (key.startsWith(`${workspaceId}|`)) builtFrom.delete(key);
      useInstalledExtensions.setState((state) => { const { [workspaceId]: _, ...byWorkspace } = state.byWorkspace; void _; return { byWorkspace }; });
    }
    for (const workspace of current) {
      if (watches.has(workspace.id)) continue;
      void reconcile(workspace, true);
      watches.set(workspace.id, watchWorkspace(workspace.path, (event) => {
        // The status file is written after every load: reacting to it would reload the extension, forever.
        const paths = event.paths.filter((path) => !path.split("/").pop()?.startsWith(EXTENSION_STATUS_FILE));
        if (event.paths.length && !paths.length) return;
        const imported = touchesBuiltFiles(workspace.id, paths);
        if (!imported && !changedIn(paths)) return;
        const latest = useWorkbenchStore.getState().workspaces.find((item) => item.id === workspace.id);
        if (!latest) return;
        // Files under extensions/, or ones an extension imports from elsewhere in the workspace, need a rebuild;
        // settings changes just start or stop extensions.
        const code = imported || paths.some((path) => path === "" || path.startsWith(`${APP_DIR}/${EXTENSIONS_DIR}`));
        if (code) rebuildDue.add(workspace.id);
        later(workspace.id, () => {
          const current = useWorkbenchStore.getState().workspaces.find((item) => item.id === workspace.id);
          if (!current) return;
          if (rebuildDue.delete(workspace.id)) reloadSlot(current);
          else void reconcile(current, false);
        });
      }));
    }
  };
  void reconcile(undefined, true);
  const offUser = window.workbench.config.onUserChanged(() => later(USER, () => reloadSlot(undefined)));
  // Turning an extension on or off in settings.json takes effect at once.
  const offSettings = useConfigLayers.subscribe((state, previous) => {
    for (const workspace of [undefined, ...folders()]) {
      const key = `settings\0${workspace?.path ?? ""}`;
      if (state[key] !== previous[key]) void reconcile(workspace, false);
    }
  });
  sync();
  const offStore = useWorkbenchStore.subscribe(sync);
  return () => {
    offStore(); offUser(); offSettings();
    for (const stop of watches.values()) stop();
    watches.clear();
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    rebuildDue.clear();
  };
}
