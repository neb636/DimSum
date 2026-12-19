import { useEffect, useState } from "react";
import { Input, SearchField } from "react-aria-components";
import { formatKey, keyOfPress, keysConflict, parseKey, resolveKeybindings, SEQUENCE_LIMIT, type KeybindingEntry, type KeybindingsFile, type ResolvedKeybinding } from "../../../shared/keybindings";
import type { ConfigScope } from "../../../shared/dimsum";
import { isFilesWorkspace } from "../../../shared/files-workspace";
import { layersOf, layerValue, saveConfig } from "../../core/config-layers";
import { errorMessage } from "../../core/errors";
import { trustWorkspaceExtensions } from "../../extensions/workspace-extensions";
import { useSettingsDialog } from "../settings/settings-dialog";
import { isMac, suspendKeybindings, useKeymap } from "../../core/keymap";
import { useContributions } from "../../core/registry";
import { services } from "../../core/services";
import { useWorkbenchStore } from "../../state/workbench-store";
import { Button, IconButton } from "../../ui/controls";
import { EditIcon, FileIcon, PlusIcon, SearchIcon, TrashIcon, UndoIcon } from "../../ui/icons";
import { matchScore } from "../palette/palette-store";
import "../quick-commands/quick-commands.css";
import "./keybindings.css";

const SOURCES: Record<ResolvedKeybinding["source"], string> = { default: "Default", user: "Yours", workspace: "Workspace", local: "Yours, here" };
const sameKey = (entry: KeybindingEntry, key: string) => { const parsed = parseKey(entry.key, isMac()); return "key" in parsed && parsed.key === key; };

/** What is being given a key: a command, and the binding it replaces when it has one. */
interface Recording { command: string; title: string; binding?: ResolvedKeybinding; keys: string[] }

/**
 * Settings ▸ Keyboard shortcuts: every command a person can run, with its keys and where each comes from. Changes go
 * to the person's own `keybindings.json`; one that moves a key the workspace's file sets goes to that workspace's
 * `.local` file, since the workspace's layers are read after the person's. Nothing here edits a checked-in file.
 */
export function KeybindingsSettings({ workspaceId }: { workspaceId: string }) {
  useContributions();
  const keymap = useKeymap();
  const workspace = useWorkbenchStore((state) => state.workspaces.find((item) => item.id === workspaceId));
  const root = workspace && !isFilesWorkspace(workspace) ? workspace.path : undefined;
  const [query, setQuery] = useState("");
  const [recording, setRecording] = useState<Recording>();
  const [notice, setNotice] = useState<{ ok: boolean; message: string }>();
  const mac = isMac();
  const commands = services.commands.personCommands(workspaceId);
  const titles = new Map(commands.map((command) => [command.id, command.category ? `${command.category}: ${command.title}` : command.title]));
  const layers = layersOf("keybindings", root);
  const userFile = layerValue<KeybindingsFile>(layers, "user");
  const titleOf = (command: string) => titles.get(command) ?? command;

  /** Rewrites one file's bindings; resolves with what went wrong, if anything did. */
  const write = (scope: ConfigScope, update: (bindings: KeybindingEntry[]) => KeybindingEntry[]) =>
    saveConfig<KeybindingsFile>("keybindings", scope, root, (current) => ({ version: 1, bindings: update(current?.bindings ?? []) }));
  const say = (done: string) => (problem: string | undefined) => setNotice(problem ? { ok: false, message: problem } : { ok: true, message: done });
  /** The file a change to this binding goes to: the person's own, or this workspace's personal one for a key the workspace's files set. */
  const scopeOf = (binding?: ResolvedKeybinding): ConfigScope => binding && (binding.source === "workspace" || binding.source === "local") ? "local" : "user";
  /** The workspace's files are read after the person's own, so only this workspace's personal file can take a key they hold. */
  const heldByWorkspace = (key: string) => keymap.bindings.some((item) => (item.source === "workspace" || item.source === "local") && keysConflict(item.key, key));
  /** What a key would run if the file being edited said nothing about it: what the layers read before it give it. */
  const below = (key: string, scope: ConfigScope) => resolveKeybindings(services.keybindings.defaults(workspaceId), scope === "local" ? [
    { source: "user", bindings: userFile?.bindings ?? [] },
    { source: "workspace", bindings: layerValue<KeybindingsFile>(layers, "workspace")?.bindings ?? [] },
  ] : [], mac).bindings.find((item) => item.key === key);
  /**
   * Takes a binding's key away in one file. Its own entry goes, and what lies below has the key again: another
   * command's binding comes back, and the same command's is switched off, since taking the key away was the point.
   */
  const without = (bindings: KeybindingEntry[], binding: ResolvedKeybinding, scope: ConfigScope): KeybindingEntry[] => {
    const rest = bindings.filter((entry) => !sameKey(entry, binding.key));
    return below(binding.key, scope)?.command === binding.command ? [...rest, { key: binding.key, command: null }] : rest;
  };
  const remove = (binding: ResolvedKeybinding) => {
    const scope = scopeOf(binding);
    const returns = below(binding.key, scope);
    void write(scope, (bindings) => without(bindings, binding, scope)).then(say(
      `${formatKey(binding.key, mac)} no longer runs ${titleOf(binding.command)}.${returns && returns.command !== binding.command ? ` It runs ${titleOf(returns.command)} again.` : ""}`));
  };
  const assign = ({ command, title, binding, keys }: Recording) => {
    const parsed = parseKey(keys.join(" "), mac);
    if ("error" in parsed) return;
    const from = scopeOf(binding);
    const to = heldByWorkspace(parsed.key) ? "local" : from;
    const add = (bindings: KeybindingEntry[]): KeybindingEntry[] => [...bindings.filter((entry) => !sameKey(entry, parsed.key)), { key: parsed.key, command, ...(binding?.args ? { args: binding.args } : {}) }];
    const done = say(`${formatKey(parsed.key, mac)} now runs ${title}${to === "local" ? " in this workspace" : ""}.`);
    // A binding that moves onto a key the workspace holds changes files: its old key goes where it was set, then the new one is written.
    if (binding && from !== to) void write(from, (bindings) => without(bindings, binding, from)).then((problem) => problem ?? write(to, add)).then(done);
    else void write(to, (bindings) => add(binding ? without(bindings, binding, to) : bindings)).then(done);
    setRecording(undefined);
  };
  /** Back to the defaults for one command: the person's own entries for it go, and so do the ones switching its default keys off. */
  const defaults = resolveKeybindings(services.keybindings.defaults(workspaceId), [], mac).bindings;
  const touched = (command: string) => (userFile?.bindings ?? []).some((entry) => entry.command === command
    || (entry.command === null && defaults.some((binding) => binding.command === command && sameKey(entry, binding.key))));
  const reset = (command: string) => void write("user", (bindings) => bindings.filter((entry) => entry.command !== command
    && !(entry.command === null && defaults.some((binding) => binding.command === command && sameKey(entry, binding.key))))).then(say(`${titleOf(command)} has its default keys again.`));

  // While a key is being recorded every press is the answer, so nothing else in the window gets it: bindings stand down,
  // and Escape cancels the recording instead of closing Settings.
  useEffect(() => {
    if (!recording) return;
    const resume = suspendKeybindings();
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
      if (plain && event.key === "Escape") { setRecording(undefined); return; }
      if (plain && event.key === "Enter" && recording.keys.length) { assign(recording); return; }
      if (plain && event.key === "Backspace") { setRecording({ ...recording, keys: recording.keys.slice(0, -1) }); return; }
      const chord = keyOfPress(event);
      if (chord && recording.keys.length < SEQUENCE_LIMIT) setRecording({ ...recording, keys: [...recording.keys, chord] });
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => { window.removeEventListener("keydown", onKeyDown, true); resume(); };
    // `assign` reads only what `recording` holds and the files as they are now.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording]);

  const text = query.trim();
  const known = new Set(commands.map((command) => command.id));
  const rows = [
    ...commands.map((command) => ({ command: command.id, title: titles.get(command.id)!, description: command.description, bindings: keymap.bindings.filter((binding) => binding.command === command.id) })),
    // A key given to a command that isn't here (an extension that isn't running, a misspelt id) is still shown, so it can be removed.
    ...[...new Set(keymap.bindings.filter((binding) => !known.has(binding.command)).map((binding) => binding.command))]
      .map((command) => ({ command, title: command, description: "No such command here: an extension that isn't running, or a misspelt id.", bindings: keymap.bindings.filter((binding) => binding.command === command) })),
  ].filter((row) => !text || matchScore(text, row.title, `${row.command} ${row.bindings.map((binding) => `${binding.key} ${formatKey(binding.key, mac)}`).join(" ")}`) !== undefined);
  const recorded = recording?.keys.length ? parseKey(recording.keys.join(" "), mac) : undefined;
  const taken = recorded && "key" in recorded ? keymap.byKey.get(recorded.key) : undefined;

  return <div className="quick-commands keybindings-settings">
    <div className="quick-commands-intro">
      <p>
        Every command you can run by name. Give one a key, or a sequence of keys such as <kbd>{formatKey("cmd+k cmd+s", mac)}</kbd>.
        Your changes are saved in <code>~/.dimsum/keybindings.json</code>, for every workspace.
      </p>
      <div className="secrets-actions">
        <Button onPress={() => void services.commands.execute("keybindings.openFile").then(() => useSettingsDialog.setState({ open: false }), (error: unknown) => setNotice({ ok: false, message: errorMessage(error) }))}><FileIcon size={13} />Open keybindings.json</Button>
      </div>
    </div>
    {keymap.waitingForTrust && workspace && <div role="status" className="settings-notice keybindings-trust">
      <span>This workspace has key bindings of its own. They apply once you trust the workspace.</span>
      <Button onPress={() => void trustWorkspaceExtensions(workspace).catch((error: unknown) => setNotice({ ok: false, message: errorMessage(error) }))}>Trust workspace…</Button>
    </div>}
    {keymap.problems.map((problem, index) => <p key={index} role="alert" className="settings-notice is-error">
      {SOURCES[problem.source]} · <code>{problem.key}</code>{problem.command ? <> for <code>{problem.command}</code></> : null}: {problem.message}
    </p>)}
    {notice && <p role="status" className={`settings-notice ${notice.ok ? "" : "is-error"}`}>{notice.message}</p>}
    <SearchField aria-label="Search commands and keys" className="panel-search keybindings-search" value={query} onChange={setQuery}>
      <SearchIcon size={14} /><Input placeholder="Search commands and keys…" />
    </SearchField>
    {recording && <div className="keybindings-recorder" role="status">
      <span>Press the keys for <strong>{recording.title}</strong>.</span>
      <span className="keybindings-recorded">{recording.keys.length ? <kbd>{formatKey(recording.keys.join(" "), mac)}</kbd> : "Waiting for a key…"}</span>
      {recorded && "error" in recorded
        ? <span className="keybindings-problem">{recorded.error}</span>
        : taken && taken.command !== recording.command ? <span className="keybindings-problem">Now runs {titles.get(taken.command) ?? taken.command}; this takes it over.</span> : null}
      <span className="keybindings-recorder-hint"><kbd>↩</kbd> save <kbd>⌫</kbd> undo a key <kbd>esc</kbd> cancel</span>
    </div>}
    <ul className="quick-commands-list keybindings-list" aria-label="Keyboard shortcuts">
      {rows.map((row) => <li key={row.command} className="quick-command-row">
        <span className="quick-command-copy">
          <span className="quick-command-title">{row.title}</span>
          <span className="quick-command-summary"><code>{row.command}</code>{row.description ? ` · ${row.description}` : ""}</span>
        </span>
        <span className="keybindings-keys">
          {row.bindings.map((binding) => <span key={binding.key} className="keybindings-key">
            <kbd>{formatKey(binding.key, mac)}</kbd>
            <small title={binding.owner ? `From ${binding.owner}` : undefined}>{SOURCES[binding.source]}{binding.args ? " · with arguments" : ""}</small>
            <IconButton label={`Change ${formatKey(binding.key, mac)} for ${row.title}`} onPress={() => { setNotice(undefined); setRecording({ command: row.command, title: row.title, binding, keys: [] }); }}><EditIcon size={13} /></IconButton>
            <IconButton label={`Remove ${formatKey(binding.key, mac)} from ${row.title}`} onPress={() => remove(binding)}><TrashIcon size={13} /></IconButton>
          </span>)}
        </span>
        <span className="quick-command-actions">
          {known.has(row.command) && <IconButton label={`Add a key for ${row.title}`} onPress={() => { setNotice(undefined); setRecording({ command: row.command, title: row.title, keys: [] }); }}><PlusIcon size={14} /></IconButton>}
          {touched(row.command) && <IconButton label={`Reset ${row.title} to its default keys`} onPress={() => reset(row.command)}><UndoIcon size={14} /></IconButton>}
        </span>
      </li>)}
    </ul>
    {!rows.length && <p className="quick-commands-empty">Nothing matches “{query}”.</p>}
  </div>;
}
