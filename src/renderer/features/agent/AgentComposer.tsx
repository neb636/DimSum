import { useEffect, useRef, useState, type DragEvent } from "react";
import {
  Button as AriaButton,
  Dialog,
  DialogTrigger,
  FileTrigger,
  ListBox,
  ListBoxItem,
  Popover,
  Select,
  SelectValue,
  TextArea,
  Tooltip,
  TooltipTrigger,
} from "react-aria-components";
import type { AgentModelSettings, AgentSessionStatus, AgentViewState } from "../../../shared/models";
import { services } from "../../core/services";
import type { ViewStatus } from "../../core/view-status";
import { Button, IconButton } from "../../ui/controls";
import { useGuardedTooltip } from "../../ui/use-guarded-tooltip";
import { ArrowUpIcon, ChevronDownIcon, CloseIcon, FilesIcon, HistoryIcon, PlusIcon, StopIcon } from "../../ui/icons";
import { errorMessage } from "../../core/errors";
import { MAX_ATTACHMENTS } from "../../../shared/prompt-attachments";
import { isUnusedConversation, useAgentRuntimes } from "../../core/agent-runtimes";
import { savedConversation } from "../../../shared/agent-conversations";
import { modelLabel, modelSettings, needsModelChoice, useAgentModels } from "./agent-models";
import { clearComposerResult, emptyComposerRuntime, patchComposer, pendingSettings, useComposerState } from "./composer-state";
import { ComposerAttachments } from "./ComposerAttachments";
import { PromptMenuBar } from "./prompt-menus/PromptMenuBar";
import { useComposerFocus } from "./send-selection";
import { SessionStripWidgets } from "./SessionStripWidgets";
import { TurnChanges } from "./TurnChanges";

export interface ComposerSession {
  status?: AgentSessionStatus;
  display: ViewStatus;
  interrupt: () => void;
}

export function AgentComposer({ workspaceId, viewId, root, agentLabel, state, session, canLaunch, planning, onCollapse }: {
  workspaceId: string;
  viewId: string;
  /** The folder the session runs in: where its turns' changed files are. */
  root: string;
  agentLabel: string;
  state: AgentViewState;
  /** Present once the CLI is running; before that, sending launches it. */
  session?: ComposerSession;
  canLaunch: boolean;
  /** The running or selected harness can enter Plan mode; known before its CLI starts. */
  planning: boolean;
  onCollapse?: () => void;
}) {
  const target = { workspaceId, viewId };
  const runtime = useComposerState((s) => s.views[viewId] ?? emptyComposerRuntime);
  const agent = useAgentRuntimes((s) => s.sessions[viewId]);
  const patch = (value: Pick<AgentViewState, "draft" | "attachments" | "intent" | "modelSettings">) => patchComposer(target, value);
  const providerId = state.providerId ?? "";
  const choices = useAgentModels((s) => s[providerId]) ?? [];
  const settings = choices.length ? modelSettings(providerId, state.modelSettings?.[providerId]) : null;
  const setSettings = (next: AgentModelSettings) => {
    clearComposerResult(viewId);
    patch({ modelSettings: { ...state.modelSettings, [providerId]: next } });
  };
  const efforts = choices.find((model) => model.id === settings?.model)?.efforts ?? [];
  // A running or saved conversation already has its model; only a new one must be given one.
  const needsModel = !session && !savedConversation(state) && needsModelChoice(providerId, state.modelSettings?.[providerId]);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const pillRef = useRef<HTMLButtonElement>(null);
  const pillTooltip = useGuardedTooltip(pillRef);
  const [historyId, setHistoryId] = useState<string>();
  const [error, setError] = useState("");
  const [dropping, setDropping] = useState(false);
  const status = session?.status;
  // Something was added to this draft from elsewhere (code from a file): continue typing after it.
  const focusWanted = useComposerFocus((s) => s.viewId === viewId);
  useEffect(() => {
    const prompt = promptRef.current;
    if (!focusWanted || !prompt) return;
    useComposerFocus.setState({ viewId: undefined });
    // Not cancelled when the request clears (that re-runs this effect); a composer gone by then is not focused.
    requestAnimationFrame(() => {
      if (!prompt.isConnected) return;
      prompt.focus();
      prompt.setSelectionRange(prompt.value.length, prompt.value.length);
      prompt.scrollTop = prompt.scrollHeight;
    });
  }, [focusWanted]);
  const wantsPlan = state.intent === "plan";
  const busy = runtime.sending || runtime.launching;
  const hasDraft = Boolean(state.draft?.trim());
  const attachments = state.attachments ?? [];
  // Model and effort are launch arguments: a change waits for a new conversation (before the first prompt, Send restarts it).
  const pending = session ? pendingSettings(agent, state) : undefined;
  const restartLabel = pending !== undefined ? modelLabel(providerId, pending) : "";
  const unused = Boolean(agent && isUnusedConversation(agent));
  // The composer can hold a prompt until the native CLI is ready.
  const canWait = status?.lifecycle !== "exited" && status?.lifecycle !== "failed";
  const canSend = !runtime.attaching && hasDraft && !busy && !needsModel && (!wantsPlan || planning)
    && (session ? canWait : canLaunch);
  const historyEntry = runtime.history.find((entry) => entry.id === historyId) ?? runtime.history[0];
  const send = () => {
    if (!canSend) return;
    setError(""); promptRef.current?.focus();
    void services.commands.execute(session ? "agent.composer.send" : "agent.session.launch", { ...target, providerId: state.providerId }).catch((e: unknown) => setError(String(e)));
  };
  const attach = (files: File[]) => {
    if (!files.length) return;
    setError("");
    void services.commands.execute("agent.composer.attach", { ...target, files }).catch((e: unknown) => setError(errorMessage(e)));
  };
  // Native events rather than a drop-zone primitive: only file drags are ours, so text can still be dragged into the prompt.
  const carriesFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files");
  const dragOver = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setDropping(true);
  };
  const drop = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    setDropping(false);
    const items = [...event.dataTransfer.items].filter((item) => item.kind === "file");
    const files = items.filter((item) => !item.webkitGetAsEntry()?.isDirectory).flatMap((item) => item.getAsFile() ?? []);
    attach(files);
    if (files.length < items.length) setError("Folders can’t be attached. Drop the files inside them instead.");
  };
  const waiting = status?.activity === "waiting-for-input" ? "Answer the question in the terminal: your prompt goes as soon as the CLI is ready."
    : status?.inputState === "draft" ? "There’s a draft in the terminal. Send or clear it there, then this prompt goes."
      : "Waiting for the CLI to be ready, then sending…";
  const feedback = error || (runtime.attaching ? "Attaching…" : "") || (runtime.launching ? (session ? waiting : "Starting the CLI…")
    : runtime.sending ? (wantsPlan ? "Switching to Plan mode if needed, then delivering…" : "Delivering prompt…")
      : runtime.result?.outcome === "uncertain" ? `Delivery uncertain. ${runtime.result.message}`
        : runtime.result?.outcome === "not-sent" ? `Not sent. ${runtime.result.message}`
          : status?.queuedPrompt ? status.reason
          : !session ? (needsModel ? "Choose a model to start." : "")
            : pending !== undefined ? (unused ? `Sending restarts the CLI with ${restartLabel}.` : `This conversation runs ${modelLabel(providerId, agent?.settings ?? null)}. Restart to use ${restartLabel}.`)
              : !status || status.lifecycle === "starting" ? "The CLI is starting: send now and it goes as soon as it’s ready." : !status.canSubmit ? status.reason
                : wantsPlan && status.activity !== "ready" ? "Plan mode switches once the CLI is ready."
                  : runtime.result?.message || status?.reason);

  return <div className="composer-dock">
    {session && <div className="session-strip">
      <div className="session-strip-start">
        <TooltipTrigger delay={300} {...pillTooltip}>
          <AriaButton ref={pillRef} className={`session-pill tone-${session.display.tone}`} aria-label={`Session status: ${session.display.label}`}>
            <span className="status-dot" />{session.display.label}
          </AriaButton>
          <Tooltip className="wb-tooltip">{session.display.description}</Tooltip>
        </TooltipTrigger>
        {status?.activity === "working" && <Button className="strip-button" onPress={session.interrupt}><StopIcon size={13} />Interrupt</Button>}
        <SessionStripWidgets workspaceId={workspaceId} viewId={viewId} />
      </div>
      <div className="session-strip-end">
        <TurnChanges workspaceId={workspaceId} viewId={viewId} root={root} />
        <DialogTrigger>
          <Button className="strip-button" isDisabled={!runtime.history.length} aria-label="Activity"><HistoryIcon size={13} />Activity{runtime.history.length > 0 && <span className="strip-count">{runtime.history.length}</span>}</Button>
          <Popover className="wb-popover composer-history" placement="top end">
            <Dialog aria-label="Recent prompts">
              {({ close }) => <>
                <h3>Recent prompts</h3>
                <p className="composer-note">This session, until the app closes. Recall uses your current persona and instructions.</p>
                <ListBox aria-label="Prompt history" selectionMode="single" selectedKeys={historyEntry ? [historyEntry.id] : []}
                  onSelectionChange={(keys) => { if (keys !== "all") setHistoryId(String([...keys][0])); }}>
                  {runtime.history.map((entry) => <ListBoxItem key={entry.id} id={entry.id} textValue={entry.draft || "Attachments"}>
                    <span>{entry.draft || "Attachments"}</span><small>{entry.outcome === "saved" ? "Saved draft" : entry.outcome === "submitted" ? "Handed to CLI" : entry.outcome === "uncertain" ? "Delivery uncertain" : "Not sent"} · {new Date(entry.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</small>
                  </ListBoxItem>)}
                </ListBox>
                {historyEntry && <>
                  <p className="composer-note" title={historyEntry.message}>{historyEntry.preview.intent === "plan" ? "Planning request" : "Code mode"}</p>
                  <pre className="prompt-preview-text">{historyEntry.preview.content}</pre>
                  <Button onPress={() => { void services.commands.execute("agent.composer.recall", { ...target, entryId: historyEntry.id }).then(() => {
                    close(); promptRef.current?.focus();
                  }).catch((e: unknown) => { close(); setError(e instanceof Error ? e.message : String(e)); }); }}>Use as draft</Button>
                </>}
              </>}
            </Dialog>
          </Popover>
        </DialogTrigger>
      </div>
    </div>}
    <div className={`composer-box ${dropping ? "is-dropping" : ""}`} onDragOver={dragOver} onDrop={drop}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false); }}>
      {dropping && <div className="composer-drop-hint"><FilesIcon size={16} />Drop to attach</div>}
      <div className="composer-box-top">
        {Object.keys(state.context ?? {}).length > 0 && <ul className="composer-context-chips" aria-label="Context sent with the prompt">
          {Object.entries(state.context ?? {}).map(([key, item]) => <li key={key} className="composer-context-chip" title={item.text}>
            <span>{item.label}</span>
            <IconButton label={`Remove ${item.label}`} onPress={() => void services.commands.execute("agent.composer.setContext", { ...target, key })}><CloseIcon size={11} /></IconButton>
          </li>)}
        </ul>}
        {(attachments.length > 0 || runtime.attaching > 0) && <div className="composer-context">
          <ComposerAttachments viewId={viewId} attachments={attachments} pending={runtime.attaching}
            onRemove={(id) => patch({ attachments: attachments.filter((item) => item.id !== id) })}
            onReplace={(id, attachment) => services.commands.execute("agent.composer.replaceAttachment", { ...target, id, attachment })} />
        </div>}
        <span className="kbd-hint">⌘/Ctrl + Enter</span>
        {onCollapse && <IconButton label="Collapse composer" onPress={onCollapse}><ChevronDownIcon size={14} /></IconButton>}
      </div>
      <TextArea ref={promptRef} aria-label="Prompt" placeholder={`Ask ${agentLabel} to build, investigate, or refine…`} value={state.draft ?? ""}
        onChange={(event) => patch({ draft: event.currentTarget.value })}
        onPaste={(event) => {
          // A copied file or screenshot; when there is text too (a spreadsheet's cells), the text is what was meant.
          const files = [...event.clipboardData.files];
          if (files.length && !event.clipboardData.getData("text/plain")) { event.preventDefault(); attach(files); }
        }}
        onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); send(); } }} />
      <div className="composer-feedback" aria-live="polite">{feedback}</div>
      {status?.lifecycle === "failed" && <div className="composer-handoff">
        <Button onPress={() => void services.commands.execute("agent.session.forget", target)}>Start new session</Button>
      </div>}
      {pending !== undefined && !unused && !busy && <div className="composer-handoff">
        <Button onPress={() => { void services.commands.execute("agent.session.restart", target).catch((e: unknown) => setError(String(e))); }}>Restart with {restartLabel}</Button>
      </div>}
      <div className="composer-toolbar">
        <div className="composer-toolbar-start">
          <FileTrigger allowsMultiple onSelect={(list) => attach([...(list ?? [])])}>
            <IconButton label="Attach files" className="composer-attach" isDisabled={attachments.length + runtime.attaching >= MAX_ATTACHMENTS}><PlusIcon size={17} /></IconButton>
          </FileTrigger>
          <span className="composer-toolbar-divider" aria-hidden="true" />
          <PromptMenuBar target={target} selections={state.promptSelections ?? {}} />
        </div>
        <div className="composer-toolbar-end">
          {services.widgets.forSlot("agent.composer.toolbar", workspaceId).map((widget) => {
            const Widget = widget.component;
            return <Widget key={widget.id} workspaceId={workspaceId} viewId={viewId} />;
          })}
          {choices.length > 0 && <>
            <Select aria-label="Model" placeholder="Select model" selectedKey={settings?.model ?? null} isDisabled={busy}
              onSelectionChange={(key) => {
                const next = modelSettings(providerId, { model: String(key), effort: settings?.effort });
                if (next) setSettings(next);
              }}>
              <AriaButton className="composer-chip"><SelectValue /><ChevronDownIcon size={12} /></AriaButton>
              <Popover className="wb-popover" placement="top end"><ListBox>
                {choices.map((model) => <ListBoxItem key={model.id} id={model.id}>{model.label}</ListBoxItem>)}
              </ListBox></Popover>
            </Select>
            {settings && efforts.length > 0 && <Select aria-label="Effort" selectedKey={settings.effort} isDisabled={busy}
              onSelectionChange={(key) => { if (key) setSettings({ model: settings.model, effort: String(key) }); }}>
              <AriaButton className="composer-chip"><SelectValue /><ChevronDownIcon size={12} /></AriaButton>
              <Popover className="wb-popover" placement="top end"><ListBox>
                {efforts.map((effort) => <ListBoxItem key={effort} id={effort}>{effort}</ListBoxItem>)}
              </ListBox></Popover>
            </Select>}
          </>}
          <Select aria-label="Mode" className="mode-select" selectedKey={wantsPlan ? "plan" : "default"}
            disabledKeys={planning || wantsPlan ? [] : ["plan"]} onSelectionChange={(key) => patch({ intent: key === "plan" ? "plan" : "default" })}>
            <AriaButton className="composer-chip"><SelectValue>{({ selectedText }) => selectedText}</SelectValue><ChevronDownIcon size={12} /></AriaButton>
            <Popover className="wb-popover" placement="top end">
              <ListBox>
                <ListBoxItem id="default" textValue="Code"><div><span>Code</span><small>Leaves the CLI’s Plan mode if it’s on</small></div></ListBoxItem>
                <ListBoxItem id="plan" textValue="Plan"><div><span>Plan</span><small>{planning ? "Enters the CLI’s Plan mode" : "Not supported by this CLI"}</small></div></ListBoxItem>
              </ListBox>
            </Popover>
          </Select>
          <Button className="send-button" aria-label={wantsPlan ? "Send for planning" : "Send prompt"} isDisabled={!canSend} onPress={send}>
            <ArrowUpIcon size={16} />
          </Button>
        </div>
      </div>
    </div>
    {wantsPlan && <p className="composer-plan-note" id={`plan-note-${viewId}`}>{!planning
      ? "This provider does not support planning submissions. Switch to Code to send normally."
      : session ? "Enters the CLI’s Plan mode. Sending with Code leaves it again."
        : "Sending starts the CLI, enters its Plan mode, then delivers your prompt."}</p>}
  </div>;
}
