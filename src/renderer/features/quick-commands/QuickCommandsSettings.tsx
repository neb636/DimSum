import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Dialog, Heading, Input, Label, Modal, ModalOverlay, TextArea, TextField, ToggleButton, ToggleButtonGroup } from "react-aria-components";
import { quickCommandSchema, quickCommandSummary, quickCommandTitle, QUICK_COMMAND_LIMIT, type QuickCommand, type QuickCommandKind, type QuickCommandsState } from "../../../shared/quick-commands";
import { errorMessage } from "../../core/errors";
import { createId } from "../../core/id";
import { Button, IconButton } from "../../ui/controls";
import { EditIcon, FolderIcon, PlayIcon, PlusIcon, TerminalIcon, TrashIcon } from "../../ui/icons";
import "./quick-commands.css";

const api = () => window.workbench.quickCommands;

/** Settings ▸ Quick commands: the list the menu bar item runs, with add, edit, run and delete. */
export function QuickCommandsSettings() {
  const [state, setState] = useState<QuickCommandsState>();
  const [editing, setEditing] = useState<QuickCommand | "new">();
  const [notice, setNotice] = useState<{ ok: boolean; message: string }>();
  const refresh = useCallback(() => api().read().then(setState, (error: unknown) => setState({ commands: [], path: "", error: errorMessage(error) })), []);
  // The file may change outside the app (an editor, an agent); ~/.dimsum is watched for that.
  useEffect(() => { void refresh(); return window.workbench.config.onUserChanged(() => void refresh()); }, [refresh]);
  // A run's result is news for a moment, not a lasting state.
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), 8000);
    return () => clearTimeout(timer);
  }, [notice]);

  /** Throws with a readable message when nothing was saved. */
  const save = async (commands: QuickCommand[]) => {
    // A file that became unreadable while a dialog was open is never saved over (the main process refuses too).
    if (!state || state.error) throw new Error("Quick commands can't be saved until their file is fixed.");
    try { setState(await api().save(commands)); }
    catch (error) { throw new Error(errorMessage(error), { cause: error }); }
  };
  const commands = state?.commands ?? [];
  const run = (command: QuickCommand) => void api().run(command.id).then(setNotice, (error: unknown) => setNotice({ ok: false, message: errorMessage(error) }));
  const remove = (command: QuickCommand) => void save(commands.filter((item) => item.id !== command.id)).catch((error: unknown) => setNotice({ ok: false, message: errorMessage(error) }));
  const upsert = async (command: QuickCommand) => {
    const next = commands.some((item) => item.id === command.id) ? commands.map((item) => item.id === command.id ? command : item) : [...commands, command];
    await save(next);
    setEditing(undefined);
  };

  return <div className="quick-commands">
    <div className="quick-commands-intro">
      <p>These appear under Quick Commands in the menu bar item and keep working when the window is closed.</p>
      <Button className="quick-commands-add" isDisabled={!state || Boolean(state.error) || commands.length >= QUICK_COMMAND_LIMIT} onPress={() => setEditing("new")}>
        <PlusIcon size={13} />Add command
      </Button>
    </div>
    {state?.error && <p role="alert" className="quick-commands-error">
      Couldn't read <code>{state.path}</code>: {state.error.replace(/\.?$/, ".")} Fix or remove the file to edit quick commands here.
    </p>}
    {notice && <p role="status" className={`settings-notice ${notice.ok ? "" : "is-error"}`}>{notice.message}</p>}
    {state && !state.error && (commands.length
      ? <ul className="quick-commands-list" aria-label="Quick commands">
        {commands.map((command) => <li key={command.id} className="quick-command-row">
          <span className="quick-command-copy">
            <span className="quick-command-title">{quickCommandTitle(command)}</span>
            <code className="quick-command-summary">{quickCommandSummary(command)}</code>
          </span>
          <span className="quick-command-actions">
            <IconButton label={`Run ${quickCommandTitle(command)}`} onPress={() => run(command)}><PlayIcon size={14} /></IconButton>
            <IconButton label={`Edit ${quickCommandTitle(command)}`} onPress={() => setEditing(command)}><EditIcon size={14} /></IconButton>
            <IconButton label={`Delete ${quickCommandTitle(command)}`} onPress={() => remove(command)}><TrashIcon size={14} /></IconButton>
          </span>
        </li>)}
      </ul>
      : <p className="quick-commands-empty">No quick commands yet. Add one to run it from the menu bar.</p>)}
    {editing && <ModalOverlay className="wb-modal-overlay" isOpen isDismissable onOpenChange={(open) => { if (!open) setEditing(undefined); }}>
      <Modal className="wb-modal quick-command-modal">
        <Dialog className="wb-dialog" aria-label={editing === "new" ? "Add quick command" : "Edit quick command"}>
          <QuickCommandForm command={editing === "new" ? undefined : editing} onCancel={() => setEditing(undefined)} onSave={upsert} />
        </Dialog>
      </Modal>
    </ModalOverlay>}
  </div>;
}

function QuickCommandForm({ command, onCancel, onSave }: { command?: QuickCommand; onCancel: () => void; onSave: (command: QuickCommand) => Promise<void> }) {
  const [kind, setKind] = useState<QuickCommandKind>(command?.kind ?? "shell");
  const [shellCommand, setShellCommand] = useState(command?.kind === "shell" ? command.command : "");
  const [cwd, setCwd] = useState(command?.kind === "shell" ? command.cwd ?? "" : "");
  const [folder, setFolder] = useState(command?.kind === "clear-folder" ? command.folder : "");
  const [label, setLabel] = useState(command?.label ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [id] = useState(() => command?.id ?? createId("quick-command"));
  const draft = kind === "shell"
    ? { id, kind, command: shellCommand, ...(cwd.trim() ? { cwd: cwd.trim() } : {}), ...(label.trim() ? { label: label.trim() } : {}) }
    : { id, kind, folder: folder.trim(), ...(label.trim() ? { label: label.trim() } : {}) };
  const parsed = quickCommandSchema.safeParse(draft);
  const pathIssue = !parsed.success ? parsed.error.issues.find((issue) => issue.path[0] === "cwd" || issue.path[0] === "folder")?.message : undefined;
  const choose = (current: string, set: (value: string) => void) =>
    void api().chooseFolder(current.startsWith("/") ? current : undefined).then((chosen) => { if (chosen) set(chosen); }, () => undefined);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!parsed.success || busy) return;
    setBusy(true);
    setError("");
    void onSave(parsed.data).catch((failure: unknown) => { setError(errorMessage(failure)); setBusy(false); });
  };

  const folderField = (name: string, value: string, set: (value: string) => void, placeholder: string, help: string) => <div className="quick-command-field">
    <TextField value={value} onChange={set} isInvalid={Boolean(value.trim() && pathIssue)}>
      <Label>{name}</Label>
      <div className="quick-command-folder">
        <Input className="quick-command-mono" placeholder={placeholder} spellCheck={false} />
        <Button onPress={() => choose(value, set)}><FolderIcon size={13} />Choose…</Button>
      </div>
    </TextField>
    <span className="settings-help">{value.trim() && pathIssue ? pathIssue : help}</span>
  </div>;

  return <form className="quick-command-form" onSubmit={submit}>
    <div>
      <Heading slot="title">{command ? "Edit quick command" : "Add quick command"}</Heading>
      <p>Runs in the background from the menu bar or Settings. Not tied to a workspace.</p>
    </div>
    <div className="quick-command-field">
      <span className="quick-command-label" id="quick-command-type">Type</span>
      <ToggleButtonGroup aria-labelledby="quick-command-type" className="segmented" selectionMode="single" disallowEmptySelection
        selectedKeys={[kind]} onSelectionChange={(keys) => { const key = [...keys][0]; if (key !== undefined) setKind(key as QuickCommandKind); }}>
        <ToggleButton id="shell" className="segment"><TerminalIcon size={13} />Shell command</ToggleButton>
        <ToggleButton id="clear-folder" className="segment"><TrashIcon size={13} />Clear folder</ToggleButton>
      </ToggleButtonGroup>
    </div>
    {kind === "shell" ? <>
      <div className="quick-command-field">
        <TextField value={shellCommand} onChange={setShellCommand} isRequired autoFocus>
          <Label>Command</Label>
          <TextArea className="quick-command-mono" placeholder="npm run app" rows={4} spellCheck={false} />
        </TextField>
        <span className="settings-help">Runs in your login shell. Its output is kept in a log you can open if it fails.</span>
      </div>
      {folderField("Working folder", cwd, setCwd, "~/projects/app", "Absolute path, or start with ~/. Your home folder when empty.")}
    </> : folderField("Folder", folder, setFolder, "~/Pictures/Screenshots", "Everything inside moves to the Trash; the folder stays. Absolute path, or start with ~/.")}
    <div className="quick-command-field">
      <TextField value={label} onChange={setLabel} maxLength={80}>
        <Label>Label</Label>
        <Input placeholder={kind === "shell" ? "Run app" : "Clear screenshots"} />
      </TextField>
      <span className="settings-help">Optional. Shown in the menu bar.</span>
    </div>
    {error && <p role="alert" className="agent-error">{error}</p>}
    <div className="dialog-actions">
      <Button onPress={onCancel}>Cancel</Button>
      <Button type="submit" className="primary-button" isDisabled={!parsed.success || busy}>Save</Button>
    </div>
  </form>;
}
