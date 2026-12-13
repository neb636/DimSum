import { useState } from "react";
import { Form, Input, Label, TextField } from "react-aria-components";
import { APP_DIR, AGENT_GUIDE_FILE, EXTENSIONS_DIR } from "../../../shared/app-identity";
import type { PanelProps } from "../../core/panel-registry";
import { errorMessage } from "../../core/errors";
import { services } from "../../core/services";
import { reloadExtensions } from "../../extensions/workspace-extensions";
import { Button, IconButton } from "../../ui/controls";
import { PlusIcon, RefreshIcon } from "../../ui/icons";
import { useExtensionGroups } from "./extension-groups";
import { BuiltinRow, ExtensionRow, PackageRow, TrustNotice } from "./extension-rows";

/** A starter extension in this workspace, then an agent session ready to build on it. */
function NewExtension({ root, workspaceId, onDone }: { root: string; workspaceId: string; onDone: () => void }) {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const create = async () => {
    try {
      const { entry } = await window.workbench.extensions.scaffold(root, name.trim());
      await services.commands.execute("file.open", { workspaceId, root, path: entry, preview: false });
      onDone();
    } catch (failure) { setError(errorMessage(failure).replace(/^Error invoking remote method '[^']+': (Error: )?/, "")); }
  };
  return <Form className="extension-new" onSubmit={(event) => { event.preventDefault(); void create(); }}>
    <TextField value={name} onChange={(value) => { setName(value); setError(""); }} isRequired autoFocus>
      <Label>Folder name</Label><Input placeholder="e.g. level-editor" />
    </TextField>
    <p className="panel-empty">Creates {APP_DIR}/{EXTENSIONS_DIR}/{name.trim() || "<name>"}/index.tsx and {APP_DIR}/{AGENT_GUIDE_FILE}, a guide agents can read before building on it.</p>
    {error && <p className="agent-error" role="alert">{error}</p>}
    <div className="extension-new-actions"><Button onPress={onDone}>Cancel</Button><Button type="submit" className="primary-button" isDisabled={!name.trim()}>Create</Button></div>
  </Form>;
}

/** Every extension that applies to this workspace: its own (checked in), the person's own, and the built-in ones. */
export function ExtensionsPanel({ workspace }: PanelProps) {
  const { user, packages, own, builtins } = useExtensionGroups(workspace);
  const [creating, setCreating] = useState(false);
  const [problem, setProblem] = useState("");

  return <div className="side-panel extensions-panel">
    <div className="side-panel-header">
      <h2>Extensions</h2>
      <div className="side-panel-actions">
        <IconButton label="Reload extensions" onPress={() => void reloadExtensions(workspace)}><RefreshIcon size={14} /></IconButton>
        {own && <IconButton label="New workspace extension" onPress={() => setCreating(true)}><PlusIcon size={14} /></IconButton>}
      </div>
    </div>
    {problem && <p className="agent-error" role="alert">{problem}</p>}
    {creating && own && <NewExtension root={workspace.path} workspaceId={workspace.id} onDone={() => setCreating(false)} />}
    {own && <TrustNotice workspace={workspace} own={own} onProblem={setProblem} />}
    {own && <section className="panel-section" aria-label={`In ${workspace.name}`}>
      <div className="panel-section-header"><span>In {workspace.name}</span><span className="count-badge">{own.length}</span></div>
      {own.length ? <ul className="extension-list">{own.map((item) => <ExtensionRow key={item.key} item={item} onProblem={setProblem} />)}</ul>
        : <p className="panel-empty">Add a folder to {APP_DIR}/{EXTENSIONS_DIR} with an index.tsx to give this workspace its own views and panels.</p>}
    </section>}
    <section className="panel-section" aria-label="Yours, everywhere">
      <div className="panel-section-header"><span>Yours, everywhere</span><span className="count-badge">{user.length + packages.length}</span></div>
      {user.length || packages.length ? <ul className="extension-list">
        {packages.map((item) => <PackageRow key={item.id} item={item} onProblem={setProblem} />)}
        {user.map((item) => <ExtensionRow key={item.key} item={item} onProblem={setProblem} />)}
      </ul> : <p className="panel-empty">Extensions in ~/{APP_DIR}/{EXTENSIONS_DIR} run in every workspace, once you allow them.</p>}
    </section>
    <section className="panel-section" aria-label="Built in">
      <div className="panel-section-header"><span>Built in</span><span className="count-badge">{builtins.length}</span></div>
      <ul className="extension-list">{builtins.map((record) => <BuiltinRow key={record.key} record={record} />)}</ul>
    </section>
  </div>;
}
