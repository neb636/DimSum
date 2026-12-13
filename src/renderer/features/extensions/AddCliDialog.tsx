import { useRef, useState, type FormEvent } from "react";
import { Button as AriaButton, Dialog, Heading, Input, Label, ListBox, ListBoxItem, Modal, ModalOverlay, Popover, Select, SelectValue, TextField } from "react-aria-components";
import { APP_DIR, APP_NAME, EXTENSIONS_DIR } from "../../../shared/app-identity";
import type { FoundProgram } from "../../../shared/extension-packages";
import { errorMessage } from "../../core/errors";
import { services } from "../../core/services";
import { usePreferences } from "../../state/preferences";
import { Button, IconButton } from "../../ui/controls";
import { ChevronDownIcon, CloseIcon } from "../../ui/icons";
import { defaultHarness, enabledHarnesses } from "../agent/agent-models";
import { useAgentProviders } from "../agent/agent-providers";
import { buildAgentCli, continueBuilding } from "./build-session";

/** Asks for a CLI that DimSum doesn't support, and opens a session in which an agent connects it. Opened from AI providers and Extensions. */
export function AddCliDialog({ close }: { close: () => void }) {
  return <ModalOverlay className="wb-modal-overlay confirm-overlay" isOpen isDismissable onOpenChange={(open) => { if (!open) close(); }}>
    <Modal className="wb-modal confirm-modal add-cli-modal">
      <Dialog className="wb-dialog"><AddCliForm close={close} /></Dialog>
    </Modal>
  </ModalOverlay>;
}

function AddCliForm({ close }: { close: () => void }) {
  const [command, setCommand] = useState("");
  const [documentation, setDocumentation] = useState("");
  const [found, setFound] = useState<FoundProgram>();
  const [busy, setBusy] = useState<"finding" | "creating">();
  const [problem, setProblem] = useState<{ about: "command" | "rest"; text: string }>();
  // An answer about a command that was changed meanwhile is dropped.
  const asked = useRef("");
  const { disabledAgentProviders: disabled } = usePreferences();
  const builders = enabledHarnesses(useAgentProviders().items ?? [], disabled).filter((item) => item.available && services.sessions.get(item.id)?.kind === "agent");
  const [chosen, setChosen] = useState<string>();
  const builder = builders.find((item) => item.id === chosen)?.id ?? defaultHarness(builders) ?? builders[0]?.id;
  const name = command.trim();

  const find = async () => {
    if (!name || busy) return;
    asked.current = name;
    setBusy("finding"); setProblem(undefined); setFound(undefined);
    try { const program = await window.workbench.packages.findProgram(name); if (asked.current === name) setFound(program); }
    catch (error) { if (asked.current === name) setProblem({ about: "command", text: errorMessage(error) }); }
    finally { if (asked.current === name) setBusy(undefined); }
  };
  const create = async () => {
    if (!found || !builder || busy) return;
    setBusy("creating"); setProblem(undefined);
    try {
      if (found.existing) await continueBuilding(found.existing, builder);
      else await buildAgentCli({ command: found.command, ...(documentation.trim() ? { documentation: documentation.trim() } : {}) }, builder);
      close();
    } catch (error) { setProblem({ about: "rest", text: errorMessage(error) }); setBusy(undefined); }
  };
  const submit = (event: FormEvent) => { event.preventDefault(); void (found ? create() : find()); };

  return <form className="add-cli-form" onSubmit={submit}>
    <div className="confirm-header">
      <div>
        <Heading slot="title">Add a CLI</Heading>
        <p>An agent connects a CLI that {APP_NAME} doesn't support yet. You check it on the way, and nothing is turned on until you allow it.</p>
      </div>
      <IconButton label="Cancel" className="confirm-close" onPress={close}><CloseIcon size={14} /></IconButton>
    </div>
    <dl className="launcher-fields">
      <dt>Command</dt>
      <dd>
        <div className="add-cli-command">
          <TextField aria-label="Command" className="launcher-text" isInvalid={problem?.about === "command"} isDisabled={busy === "creating"} value={command} autoFocus
            onChange={(value) => { asked.current = ""; setCommand(value); setFound(undefined); setBusy(undefined); setProblem(undefined); }}>
            <Label className="visually-hidden">Command</Label><Input placeholder="e.g. acme" spellCheck={false} autoCapitalize="off" autoCorrect="off" />
          </TextField>
          {/* The form's own button until there is something to create, so Enter in the field looks the command up. */}
          <Button type={found ? "button" : "submit"} isDisabled={!name || Boolean(busy) || Boolean(found)}>{busy === "finding" ? "Looking…" : "Find"}</Button>
        </div>
        {problem?.about === "command" ? <p role="alert" className="launcher-field-error">{problem.text}</p>
          : found ? <p role="status" className="add-cli-found"><code>{found.path}</code><span>{found.version ? `Version ${found.version}` : "It printed no version number. The agent can find out how to ask for it."}</span></p>
          : <p className="launcher-note">What you type in a terminal to start it. Find runs it once with <code>--version</code>.</p>}
      </dd>
      {found?.existing === undefined && <>
        <dt>Documentation</dt>
        <dd>
          <TextField aria-label="Documentation link" className="launcher-text" isDisabled={busy === "creating"} value={documentation} onChange={(value) => { setDocumentation(value); setProblem(undefined); }}>
            <Label className="visually-hidden">Documentation link</Label><Input placeholder="Optional, e.g. https://acme.dev/docs" spellCheck={false} />
          </TextField>
        </dd>
      </>}
      <dt>Built with</dt>
      <dd>
        {builders.length ? <Select className="settings-select" isDisabled={busy === "creating"} selectedKey={builder ?? null} onSelectionChange={(key) => { if (key !== null) setChosen(String(key)); }}>
          <Label className="visually-hidden">Built with</Label>
          <AriaButton className="select-trigger"><SelectValue /><ChevronDownIcon size={14} /></AriaButton>
          <Popover className="wb-popover"><ListBox items={builders}>{(item) => <ListBoxItem id={item.id} textValue={item.label}><span>{item.label}</span></ListBoxItem>}</ListBox></Popover>
        </Select> : <p className="launcher-note">No harness is installed and turned on. An agent has to build the connection.</p>}
      </dd>
    </dl>
    {found?.existing !== undefined ? <p className="add-cli-next">There is already an extension for this command, in <code>~/{APP_DIR}/{EXTENSIONS_DIR}/{found.existing}</code>. Continue building that one.</p>
      : <ol className="add-cli-next" aria-label="What happens next">
        <li>{APP_NAME} makes a folder in <code>~/{APP_DIR}/{EXTENSIONS_DIR}</code> and opens a session there. The prompt is written, and you send it.</li>
        <li>The agent asks to record the CLI. You watch, answer what the CLI asks, and say what its screens show. A few recordings send a short prompt with your account.</li>
        <li>You start a review by Claude Code or Codex, in which other agents try to break the result. Then you allow it.</li>
      </ol>}
    {problem?.about === "rest" && <p role="alert" className="agent-error">{problem.text}</p>}
    <div className="dialog-actions">
      <Button onPress={close}>Cancel</Button>
      <Button type={found ? "submit" : "button"} className="primary-button" isDisabled={!found || !builder || Boolean(busy)}>{busy === "creating" ? "Opening…" : found?.existing === undefined ? "Create and open session" : "Continue building"}</Button>
    </div>
  </form>;
}
