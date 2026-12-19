import { create } from "zustand";
import { acceleratorOf, formatKey, keyOfPress, resolveKeybindings, type KeybindingProblem, type KeybindingsFile, type ResolvedKeybinding } from "../../shared/keybindings";
import { isFilesWorkspace } from "../../shared/files-workspace";
import { MENU_COMMANDS, type MenuCommand } from "../../shared/models";
import type { ConfigLayers } from "../../shared/dimsum";
import { useWorkbenchStore } from "../state/workbench-store";
import { layersOf, layerValue, useConfigLayers } from "./config-layers";
import { errorMessage } from "./errors";
import { showNotification } from "./notifications";
import { runPersonCommand } from "./person-commands";
import { useRegistryRevision } from "./registry";
import { services } from "./services";

/** The keys in force in one workspace: defaults, then the person's file, then the workspace's files if it is trusted. */
export interface Keymap {
  bindings: ResolvedKeybinding[];
  problems: KeybindingProblem[];
  /** The workspace has key bindings of its own that wait for the person to trust it. */
  waitingForTrust: boolean;
  byKey: Map<string, ResolvedKeybinding>;
  /** Every proper start of a sequence: pressing one waits for the next key. */
  prefixes: Set<string>;
}

export const isMac = () => window.workbench.platform === "darwin";

/** The commands the application menu shows, by the menu's own name for each. */
export const MENU_COMMAND_IDS: Record<MenuCommand, string> = { "command-palette": "commandPalette.open", "quick-open": "file.quickOpen", "find-in-files": "files.findInFiles" };

/** The workspace on screen: its id, and its folder when it has one. */
function shown(): { scope?: string; root?: string } {
  const { workspaces, activeWorkspaceId } = useWorkbenchStore.getState();
  const workspace = workspaces.find((item) => item.id === activeWorkspaceId) ?? workspaces[0];
  return { scope: workspace?.id, root: workspace && !isFilesWorkspace(workspace) ? workspace.path : undefined };
}

let cached: { revision: number; layers: ConfigLayers | undefined; scope: string | undefined; keymap: Keymap } | undefined;

/** The keymap of the workspace on screen. Reading it starts keeping its files current. */
export function currentKeymap(): Keymap {
  const { scope, root } = shown();
  const layers = layersOf("keybindings", root);
  const revision = useRegistryRevision.getState().revision;
  if (cached && cached.revision === revision && cached.layers === layers && cached.scope === scope) return cached.keymap;
  const own = (["workspace", "local"] as const).filter((source) => layerValue<KeybindingsFile>(layers, source)?.bindings.length);
  // Only main's own word counts: without it (nothing read yet, no folder) the workspace's files don't apply.
  const trusted = layers?.trusted === true;
  const sources = (["user", ...(trusted ? ["workspace", "local"] as const : [])] as const);
  const { bindings, problems } = resolveKeybindings(
    services.keybindings.defaults(scope),
    sources.map((source) => ({ source, bindings: layerValue<KeybindingsFile>(layers, source)?.bindings ?? [] })),
    isMac(),
  );
  const prefixes = new Set<string>();
  for (const { key } of bindings) {
    const chords = key.split(" ");
    for (let length = 1; length < chords.length; length++) prefixes.add(chords.slice(0, length).join(" "));
  }
  const keymap: Keymap = { bindings, problems, waitingForTrust: !trusted && own.length > 0, byKey: new Map(bindings.map((binding) => [binding.key, binding])), prefixes };
  cached = { revision, layers, scope, keymap };
  return keymap;
}

/** A React hook: the keymap of the workspace on screen, drawn again when a binding, a default or the workspace changes. */
export function useKeymap(): Keymap {
  useRegistryRevision((state) => state.revision);
  useConfigLayers();
  useWorkbenchStore((state) => state.activeWorkspaceId);
  return currentKeymap();
}

/** The key a command has, as people read it (`⇧⌘P`); the one that passes no arguments when it has several. */
export function shortcutLabel(keymap: Keymap, command: string): string | undefined {
  const bound = keymap.bindings.filter((binding) => binding.command === command);
  const binding = bound.find((item) => !item.args) ?? bound[0];
  return binding && formatKey(binding.key, isMac());
}

/** The keys of a sequence pressed so far, while the app waits for the next one. */
export const usePendingKeys = create<{ keys?: string[] }>(() => ({}));
/** Something else is reading keys (Settings is recording a shortcut): bindings stand down. */
let suspended = 0;
export function suspendKeybindings(): () => void {
  suspended++;
  let released = false;
  return () => { if (!released) { released = true; suspended--; } };
}

const SEQUENCE_TIMEOUT_MS = 4000;
/** While a dialog is open its own keys come first: bindings wait until it closes. */
const dialogOpen = () => Boolean(document.querySelector(".wb-modal-overlay, .settings-overlay, .image-viewer-overlay"));

function run(binding: ResolvedKeybinding, scope: string | undefined): void {
  void runPersonCommand(binding.command, binding.args, scope).catch((error: unknown) => {
    showNotification({ title: `${services.commands.personCommand(binding.command, scope)?.title ?? binding.command} didn't run`, body: errorMessage(error), tone: "error" });
  });
}

/**
 * Runs key bindings for the window. It listens before anything else gets the key (the capture phase), so a binding
 * works while a terminal or an editor has focus; a key that is bound never reaches them, and one that isn't is left
 * alone. A sequence waits for its next key: Escape, a key that continues nothing, or a few seconds end the wait.
 * A key held down runs its command once; its repeats are consumed too, so they aren't typed into what has focus.
 */
export function startKeybindings(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The key last consumed here, while it may still be down. */
  let held: string | undefined;
  const settle = (keys?: string[]) => {
    clearTimeout(timer);
    usePendingKeys.setState({ keys }, true);
    if (keys) timer = setTimeout(() => usePendingKeys.setState({ keys: undefined }, true), SEQUENCE_TIMEOUT_MS);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (suspended || event.isComposing) return;
    if (event.repeat) {
      if (held && keyOfPress(event) === held) { event.preventDefault(); event.stopPropagation(); }
      return;
    }
    held = undefined;
    const pending = usePendingKeys.getState().keys;
    if (dialogOpen()) { if (pending) settle(); return; }
    const chord = keyOfPress(event);
    if (!chord) return;
    const keys = [...(pending ?? []), chord];
    const pressed = keys.join(" ");
    const keymap = currentKeymap();
    const { scope } = shown();
    const consume = () => { held = chord; event.preventDefault(); event.stopPropagation(); };
    const binding = keymap.byKey.get(pressed);
    if (binding && services.commands.personCommand(binding.command, scope)) { consume(); settle(); run(binding, scope); return; }
    if (keymap.prefixes.has(pressed)) { consume(); settle(keys); return; }
    // The wait is over either way; the key that ended it isn't typed into whatever has focus.
    if (pending) { consume(); settle(); }
  };
  window.addEventListener("keydown", onKeyDown, true);
  const stopMenu = syncMenuShortcuts();
  return () => { window.removeEventListener("keydown", onKeyDown, true); clearTimeout(timer); stopMenu(); };
}

/**
 * Keeps the application menu's accelerators the keys its commands have here. The menu covers what this window can't
 * hear, such as a key pressed while a page in a frame has focus, so a key the person moved must move there too.
 */
function syncMenuShortcuts(): () => void {
  let last = "";
  const sync = () => {
    const keymap = currentKeymap();
    const shortcuts: Partial<Record<MenuCommand, string>> = {};
    for (const item of MENU_COMMANDS) {
      const binding = keymap.bindings.find((candidate) => candidate.command === MENU_COMMAND_IDS[item] && !candidate.args && acceleratorOf(candidate.key));
      if (binding) shortcuts[item] = acceleratorOf(binding.key);
    }
    const next = JSON.stringify(shortcuts);
    if (next === last) return;
    last = next;
    window.workbench.app.setMenuShortcuts(shortcuts);
  };
  const stops = [useRegistryRevision.subscribe(sync), useConfigLayers.subscribe(sync), useWorkbenchStore.subscribe((state, previous) => { if (state.activeWorkspaceId !== previous.activeWorkspaceId) sync(); })];
  sync();
  return () => stops.forEach((stop) => stop());
}
