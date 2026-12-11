import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Dialog, Heading, Input, Label, Modal, ModalOverlay, TextField } from "react-aria-components";
import { SECRET_NAME_PATTERN } from "../../../shared/tasks";
import type { SecretsStatus } from "../../../shared/task-types";
import { isFilesWorkspace } from "../../../shared/files-workspace";
import { errorMessage } from "../../core/errors";
import { useWorkbenchStore } from "../../state/workbench-store";
import { Button, IconButton } from "../../ui/controls";
import { EditIcon, FileIcon, LockIcon, PlusIcon, TrashIcon } from "../../ui/icons";
import { answerSecretRequest, useSecretRequest } from "./secret-requests";
import "../quick-commands/quick-commands.css";
import "./secrets.css";

const api = () => window.workbench.secrets;
const folderName = (folder: string) => folder.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || folder;

interface Editing { root: string; name: string; fixedName: boolean; fromRequest: boolean }

/**
 * Settings ▸ Secrets: the active workspace's repository's secrets (shared by its worktrees and its own checkout), each
 * with whether it is set and which tasks use it. Values can be typed in or imported from a .env file; none is ever
 * shown again, here or anywhere.
 */
export function SecretsSettings({ workspaceId }: { workspaceId: string }) {
  const workspace = useWorkbenchStore((state) => state.workspaces.find((item) => item.id === workspaceId));
  const root = workspace && !isFilesWorkspace(workspace) ? workspace.path : undefined;
  const [status, setStatus] = useState<SecretsStatus>();
  const [notice, setNotice] = useState<{ ok: boolean; message: string }>();
  const [editing, setEditing] = useState<Editing>();
  const request = useSecretRequest((state) => state.request);
  const refresh = useCallback(() => {
    if (!root) return;
    void api().status(root).then(setStatus, (error: unknown) => setNotice({ ok: false, message: errorMessage(error) }));
  }, [root]);
  useEffect(refresh, [refresh]);
  // An extension asked for a secret: its field opens here, for its own workspace.
  useEffect(() => { if (request) setEditing({ root: request.root, name: request.name, fixedName: true, fromRequest: true }); }, [request]);
  // Settings closing answers a request nobody got to.
  useEffect(() => () => answerSecretRequest(false), []);

  const close = (saved: boolean) => {
    if (editing?.fromRequest) answerSecretRequest(saved);
    setEditing(undefined);
    if (saved) refresh();
  };
  const remove = (name: string) => {
    if (!root) return;
    void api().delete(root, name).then(() => { setNotice({ ok: true, message: `Deleted ${name}.` }); refresh(); }, (error: unknown) => setNotice({ ok: false, message: errorMessage(error) }));
  };
  const importFile = () => {
    if (!root) return;
    void api().importFile(root).then((result) => {
      if (!result) return;
      setNotice({ ok: true, message: result.imported.length ? `Imported ${result.imported.join(", ")} from ${folderName(result.file)}.` : `${folderName(result.file)} has none of the names the tasks use.` });
      refresh();
    }, (error: unknown) => setNotice({ ok: false, message: errorMessage(error) }));
  };

  if (!root) return <p className="quick-commands-empty">Secrets belong to a repository. Choose a workspace with a folder to see its secrets.</p>;
  const secrets = status?.secrets ?? [];
  const usedByTasks = secrets.some((secret) => secret.tasks.length);
  return <div className="quick-commands secrets-settings">
    <div className="quick-commands-intro">
      <p>
        Saved for <strong title={status?.repository}>{status ? folderName(status.repository) : "this repository"}</strong> and every worktree of it, encrypted by the system.
        Tasks that list a secret get it in their environment; its value is hidden in their output. Nothing shows a value again.
      </p>
      <div className="secrets-actions">
        <Button isDisabled={!status?.available || !usedByTasks} onPress={importFile}><FileIcon size={13} />Import from .env…</Button>
        <Button isDisabled={!status?.available} onPress={() => setEditing({ root, name: "", fixedName: false, fromRequest: false })}><PlusIcon size={13} />Add secret</Button>
      </div>
    </div>
    {status && !status.available && <p role="alert" className="quick-commands-error">This system offers no encrypted storage, so secrets can't be saved.</p>}
    {notice && <p role="status" className={`settings-notice ${notice.ok ? "" : "is-error"}`}>{notice.message}</p>}
    {status && (secrets.length
      ? <ul className="quick-commands-list" aria-label="Secrets">
        {secrets.map((secret) => <li key={secret.name} className="quick-command-row">
          <span className="quick-command-copy">
            <span className="quick-command-title"><code>{secret.name}</code></span>
            <span className="quick-command-summary">{secret.tasks.length ? `Used by ${secret.tasks.join(", ")}` : "No task uses it"}</span>
          </span>
          <span className={`secret-state ${secret.set ? "is-set" : "is-missing"}`}>{secret.set ? "Set" : "Not set"}</span>
          <span className="quick-command-actions">
            <IconButton label={`${secret.set ? "Replace" : "Set"} ${secret.name}`} isDisabled={!status.available}
              onPress={() => setEditing({ root, name: secret.name, fixedName: true, fromRequest: false })}><EditIcon size={14} /></IconButton>
            {secret.set && <IconButton label={`Delete ${secret.name}`} onPress={() => remove(secret.name)}><TrashIcon size={14} /></IconButton>}
          </span>
        </li>)}
      </ul>
      : <p className="quick-commands-empty">No secrets yet. A task in <code>.dimsum/tasks.json</code> asks for one with <code>"secrets": ["API_KEY"]</code>.</p>)}
    {editing && <ModalOverlay className="wb-modal-overlay" isOpen isDismissable onOpenChange={(open) => { if (!open) close(false); }}>
      <Modal className="wb-modal quick-command-modal">
        <Dialog className="wb-dialog" aria-label={editing.name ? `Set ${editing.name}` : "Add secret"}>
          {/* A new request (another extension's) gets a fresh form: nothing typed for the last one carries over. */}
          <SecretForm key={`${editing.root}\0${editing.name}\0${String(editing.fromRequest)}`} editing={editing} repository={editing.root === root && status ? folderName(status.repository) : folderName(editing.root)} onDone={close} />
        </Dialog>
      </Modal>
    </ModalOverlay>}
  </div>;
}

function SecretForm({ editing, repository, onDone }: { editing: Editing; repository: string; onDone: (saved: boolean) => void }) {
  const [name, setName] = useState(editing.name);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const validName = SECRET_NAME_PATTERN.test(name);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!validName || !value || busy) return;
    setBusy(true);
    setError("");
    void api().set(editing.root, name, value).then(() => onDone(true), (failure: unknown) => { setError(errorMessage(failure)); setBusy(false); });
  };
  return <form className="quick-command-form" onSubmit={submit}>
    <div>
      <Heading slot="title"><LockIcon size={15} /> {editing.fixedName ? `Set ${editing.name}` : "Add secret"}</Heading>
      <p>For {repository} and its worktrees. Only tasks that list it receive it.</p>
    </div>
    {!editing.fixedName && <div className="quick-command-field">
      <TextField value={name} onChange={setName} isRequired autoFocus isInvalid={Boolean(name) && !validName}>
        <Label>Name</Label>
        <Input className="quick-command-mono" placeholder="OPENAI_API_KEY" spellCheck={false} />
      </TextField>
      <span className="settings-help">{name && !validName ? "Use an environment variable name: letters, digits and underscores." : "The environment variable the task reads."}</span>
    </div>}
    <div className="quick-command-field">
      <TextField value={value} onChange={setValue} isRequired autoFocus={editing.fixedName} type="password">
        <Label>Value</Label>
        <Input className="quick-command-mono" autoComplete="off" spellCheck={false} />
      </TextField>
      <span className="settings-help">Saved encrypted on this computer. It can't be shown again, only replaced.</span>
    </div>
    {error && <p role="alert" className="quick-commands-error">{error}</p>}
    <div className="dialog-actions">
      <Button onPress={() => onDone(false)}>Cancel</Button>
      <Button type="submit" className="primary-button" isDisabled={!validName || !value || busy}>Save</Button>
    </div>
  </form>;
}
