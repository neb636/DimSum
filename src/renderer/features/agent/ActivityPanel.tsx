import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Button as AriaButton, Disclosure, DisclosurePanel, Heading, ToggleButton, ToggleButtonGroup } from "react-aria-components";
import type { PanelProps } from "@dimsum/sdk";
import type { AgentFeedItem, AgentPlanStep, AgentStepAction, AgentTurn, AgentViewState, CheckpointChange, PromptAttachment, WorkbenchView } from "../../../shared/models";
import { useAgentFeeds } from "../../core/agent-feeds";
import { useAgentRuntimes, type AgentRuntime } from "../../core/agent-runtimes";
import { useAgentTurns } from "../../core/agent-turns";
import { errorMessage } from "../../core/errors";
import { services } from "../../core/services";
import { useViewStatuses, viewStatus } from "../../core/view-status";
import { useWorkbenchStore } from "../../state/workbench-store";
import { useContextMenu, type ContextAction } from "../../ui/ContextMenu";
import { Button } from "../../ui/controls";
import { CheckIcon, ChevronRightIcon, EditIcon, FileIcon, GlobeIcon, PicturesIcon, PlusIcon, PuzzleIcon, SearchIcon, SparkIcon, TerminalIcon, TrashIcon, UndoIcon, UsersIcon } from "../../ui/icons";
import { ImageViewer, type ViewerSource } from "../../ui/image-viewer/ImageViewer";
import { usageSummary } from "../session-usage/usage-summary";
import { duration, feedGroups, nameAndFolder, pathInFolder, stepInProgress, stepLabel, summarizeSteps, type FeedGroup, type FeedPart, type PromptItem, type StepItem } from "./activity-feed";
import { modelLabel } from "./agent-models";
import { useAgentProviders } from "./agent-providers";
import { replyHtml } from "./reply-markdown";
import { revertAgentTurn } from "./turn-actions";

const NO_TURNS: AgentTurn[] = [];
const NO_ITEMS: AgentFeedItem[] = [];
const KIND = { added: "Added", modified: "Changed", deleted: "Deleted" } as const;
const OUTCOME = { completed: "Completed", interrupted: "Interrupted", failed: "Failed" } as const;
/** Stretches drawn at first, and with each "Show older". */
const GROUPS_SHOWN = 15;
/** Pictures drawn under one run of steps: the latest ones. */
const PICTURES_SHOWN = 8;
const STEP_ICON: Record<AgentStepAction, typeof FileIcon> = {
  command: TerminalIcon, read: FileIcon, edit: EditIcon, create: PlusIcon, delete: TrashIcon, search: SearchIcon, web: GlobeIcon, agent: UsersIcon, skill: SparkIcon, tool: PuzzleIcon,
};

/**
 * The agent session the panel last showed in each workspace. Opening a file the session changed makes the file the
 * active tab; the panel keeps showing that session rather than going blank.
 */
const lastShown = new Map<string, string>();

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;
const lineTotals = (changes: CheckpointChange[]) => changes.some((change) => change.additions !== undefined)
  ? { added: changes.reduce((sum, change) => sum + (change.additions ?? 0), 0), removed: changes.reduce((sum, change) => sum + (change.deletions ?? 0), 0) }
  : undefined;

/** What the session's folder, view and CLI are, for the parts that open files, load pictures and fill the composer. */
interface Scope {
  workspaceId: string;
  viewId: string;
  sessionId?: string;
  root: string;
  reuse: (item: PromptItem) => void;
}

/** What the workspace's agent session is doing and has done: what was sent to it, what it said, what it ran and changed. */
export function ActivityPanel({ workspace }: PanelProps) {
  const live = useWorkbenchStore((state) => state.workspaces.find((item) => item.id === workspace.id)) ?? workspace;
  const sessions = useAgentRuntimes((state) => state.sessions);
  const agents = live.views.filter((view) => view.type === "agent");
  // An agent session drawn inside another view (an extension's) counts as active with it.
  const active = agents.find((view) => view.id === live.activeViewId) ?? agents.find((view) => view.parentViewId && view.parentViewId === live.activeViewId);
  const started = agents.filter((view) => sessions[view.id]);
  const view = active ?? started.find((item) => item.id === lastShown.get(workspace.id)) ?? started.at(-1);
  useEffect(() => { if (view) lastShown.set(workspace.id, view.id); }, [workspace.id, view]);

  if (!view) return <div className="side-panel activity-panel">
    <div className="side-panel-header"><h2>Session activity</h2></div>
    <p className="panel-empty">Start an agent session to see what you sent it, what it did and what it changed.</p>
  </div>;
  return <SessionActivity key={view.id} workspaceId={workspace.id} root={workspace.path} view={view} isActive={view === active} />;
}

/** On the panel's button: how many of the workspace's sessions wait for the person. */
export function ActivityBadge({ workspace }: PanelProps) {
  const views = useWorkbenchStore((state) => state.workspaces.find((item) => item.id === workspace.id)?.views);
  const sessions = useAgentRuntimes((state) => state.sessions);
  const waiting = (views ?? []).filter((view) => {
    const status = sessions[view.id]?.status;
    return view.type === "agent" && status?.lifecycle === "alive" && status.activity === "waiting-for-input";
  }).length;
  return waiting > 0 ? <span className="activity-badge" aria-label={waiting === 1 ? "A session needs your input" : `${waiting} sessions need your input`}>{waiting}</span> : null;
}

function SessionActivity({ workspaceId, root, view, isActive }: { workspaceId: string; root: string; view: WorkbenchView; isActive: boolean }) {
  const runtime = useAgentRuntimes((state) => state.sessions[view.id]);
  const turns = useAgentTurns((state) => state.views[view.id] ?? NO_TURNS);
  const items = useAgentFeeds((state) => state.views[view.id] ?? NO_ITEMS);
  const providers = useAgentProviders();
  const statuses = useViewStatuses();
  const status = viewStatus(view, statuses);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<"all" | "prompts">("all");
  const [limit, setLimit] = useState(GROUPS_SHOWN);
  const target = useMemo(() => ({ workspaceId, viewId: view.id }), [workspaceId, view.id]);
  // A session embedded in another view is shown by showing that view.
  const shown = view.parentViewId ?? view.id;
  const cwd = (view.state as AgentViewState | undefined)?.cwd ?? root;
  const sessionId = runtime?.controller.id;

  const scope = useMemo<Scope>(() => ({
    workspaceId, viewId: view.id, sessionId, root: cwd,
    reuse: (item) => {
      setError("");
      void (async () => {
        await services.commands.execute("agent.composer.reuse", { ...target, text: item.text, attachments: item.attachments, plan: item.plan });
        await services.commands.execute("view.activate", { workspaceId, viewId: shown });
        await services.commands.execute("agent.composer.focus", target);
      })().catch((caught: unknown) => setError(errorMessage(caught)));
    },
  }), [workspaceId, view.id, sessionId, cwd, target, shown]);

  const groups = useMemo(() => feedGroups(items, turns), [items, turns]);
  // Newest first; what the conversation held before this session started comes after all of it.
  const ordered = useMemo(() => [...groups.filter((group) => !group.earlier).reverse(), ...groups.filter((group) => group.earlier).reverse()], [groups]);
  const listed = filter === "prompts" ? ordered.filter((group) => group.prompt) : ordered;
  const visible = listed.slice(0, limit);
  const firstEarlier = visible.findIndex((group) => group.earlier);
  const running = turns.find((turn) => !turn.outcome);
  const asks = runtime?.status?.lifecycle === "alive" && runtime.status.activity === "waiting-for-input";
  const newest = ordered[0] && !ordered[0].earlier ? ordered[0] : undefined;
  const first = groups.find((group) => group.prompt)?.prompt;
  // Without its CLI's record of the conversation, a session's feed has what DimSum itself sees.
  const reads = runtime ? providers.known[runtime.providerId]?.feed !== false : true;
  const empty = !items.length && !turns.length;

  return <div className="side-panel activity-panel">
    <div className="side-panel-header">
      <h2 title={view.title}>{view.title}</h2>
      {!isActive && <Button className="activity-show" onPress={() => void services.commands.execute("view.activate", { workspaceId, viewId: shown })}>Show session</Button>}
    </div>
    <div className="activity-status">
      {status && <span className={`session-pill tone-${status.tone}`} title={status.description}><span className="status-dot" />{status.label}</span>}
      {runtime && <span className="activity-harness">
        {runtime.provider.label}{runtime.settings !== undefined && ` · ${modelLabel(runtime.providerId, runtime.settings)}`}
      </span>}
    </div>
    {(running || asks) && <NowCard turn={running} group={newest} asks={Boolean(asks)} onShow={isActive ? undefined : () => void services.commands.execute("view.activate", { workspaceId, viewId: shown })} />}
    {!empty && <Summary turns={turns} runtime={runtime} prompts={items.filter((item) => item.kind === "prompt" && !item.earlier).length} />}
    {first && filter === "all" && ordered.length > 1 && <FirstPrompt item={first} />}
    {error && <p className="panel-note panel-error" role="alert">{error}</p>}
    {empty ? <p className="panel-empty">{runtime ? "Nothing yet. What you send and what the agent does show here as the session goes." : "This session hasn’t started. Send a prompt to start it."}</p> : <>
      <ToggleButtonGroup aria-label="Show" className="segmented activity-filter" selectionMode="single" disallowEmptySelection selectedKeys={[filter]}
        onSelectionChange={(keys) => { const key = [...keys][0]; if (key) { setFilter(key === "prompts" ? "prompts" : "all"); setLimit(GROUPS_SHOWN); } }}>
        <ToggleButton id="all" className="segment">Everything</ToggleButton>
        <ToggleButton id="prompts" className="segment">Your prompts</ToggleButton>
      </ToggleButtonGroup>
      {listed.length === 0 ? <p className="panel-empty">No prompts yet.</p> : <ol className="activity-timeline" aria-label={filter === "prompts" ? "Your prompts" : "Session activity"}>
        {visible.map((group, index) => <li key={group.id} className="activity-group">
          {index === firstEarlier && <p className="activity-divider"><span>Earlier in this conversation</span></p>}
          {group.prompt ? <PromptBubble item={group.prompt} scope={scope} />
            : !reads && filter === "all" && group.parts.some((part) => part.kind === "turn") && <p className="activity-fine">Started from the terminal</p>}
          {filter === "all" && <>
            {group.plan && !(running && group === newest) && <Todos steps={group.plan.steps} />}
            {group.parts.map((part) => <Part key={`${part.kind}:${part.id}`} part={part} scope={scope} />)}
          </>}
        </li>)}
      </ol>}
      {listed.length > limit && <Button className="activity-older" onPress={() => setLimit(limit + GROUPS_SHOWN)}>Show older ({listed.length - limit})</Button>}
    </>}
    <p className="panel-note">{reads
      ? `Read from ${runtime?.provider.label ?? "the CLI"}’s own record of the conversation: nothing is sent to the model for it. Kept until the session closes.`
      : `${runtime?.provider.label ?? "This CLI"} keeps no record DimSum can read, so this shows the prompts you send from the composer, its turns and the files they changed.`}</p>
  </div>;
}

/** Counts up while it shows. */
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <span className="activity-elapsed">{duration(now - since)}</span>;
}

/** What the agent is doing this moment: its step, how long the turn has run, what it waits for, and its to-do list. */
function NowCard({ turn, group, asks, onShow }: { turn?: AgentTurn; group?: FeedGroup; asks: boolean; onShow?: () => void }) {
  const waiting = turn?.waiting ?? (asks ? { kind: "question" as const, detail: undefined } : undefined);
  const steps = group?.parts.flatMap((part) => part.kind === "steps" ? part.steps : []) ?? [];
  const current = [...steps].reverse().find((item) => item.step.status === "running");
  const line = waiting ? (waiting.kind === "permission" ? "Waiting for your permission" : "Waiting for your answer") : current ? stepInProgress(current.step) : "Working";
  return <section className={`activity-now ${waiting ? "tone-attention" : "tone-working"}`} aria-label="Now">
    <div className="activity-now-line">
      <span className={`activity-pulse ${waiting ? "is-still" : ""}`} aria-hidden="true" />
      <strong title={current?.step.target}>{line}</strong>
      {turn && <Elapsed since={turn.startedAt} />}
    </div>
    {waiting && <div className="activity-callout">
      <p>{waiting.detail ?? "The CLI asks something in its terminal."}</p>
      {onShow && <Button onPress={onShow}>Go to session</Button>}
    </div>}
    {turn && group?.plan && <Todos steps={group.plan.steps} open />}
  </section>;
}

function Lines({ added, removed }: { added?: number; removed?: number }) {
  if (added === undefined && removed === undefined) return null;
  return <span className="activity-lines"><span className="is-added">+{added ?? 0}</span> <span className="is-removed">−{removed ?? 0}</span></span>;
}

/** The session in figures: its turns, what they changed, how long the agent worked, and what the conversation used. */
function Summary({ turns, runtime, prompts }: { turns: AgentTurn[]; runtime?: AgentRuntime; prompts: number }) {
  const finished = turns.filter((turn) => turn.outcome);
  const changes = finished.filter((turn) => !turn.reverted).flatMap((turn) => turn.changedFiles ?? []);
  const files = new Set(changes.map((change) => change.path)).size;
  const lines = lineTotals(changes);
  const worked = finished.reduce((sum, turn) => sum + ((turn.endedAt ?? turn.startedAt) - turn.startedAt), 0);
  // Only the latest turns are kept: the count comes from the newest one's number, the sums from those kept.
  const total = turns.at(-1)?.index ?? 0;
  const usage = runtime?.usage && usageSummary(runtime.usage);
  return <div className="activity-summary">
    <dl className="activity-stats">
      <div><dt>Turns</dt><dd>{total}</dd></div>
      <div><dt>Changes</dt><dd>{lines ? <Lines {...lines} /> : files ? "" : "—"}{files > 0 && <small>{plural(files, "file")}</small>}</dd></div>
      <div><dt>Working time</dt><dd>{finished.length ? duration(worked) : "—"}</dd></div>
      {usage ? <div><dt>{runtime.usage?.cost ? "Cost" : "Used"}</dt><dd>{usage}</dd></div> : <div><dt>Prompts</dt><dd>{prompts}</dd></div>}
    </dl>
    {turns.length < total && <p className="activity-stats-note">Changes and working time cover the last {turns.length} turns.</p>}
  </div>;
}

/** A block that is cut short until asked for in full. */
function Clamped({ long, className, children }: { long: boolean; className: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <div className={`activity-clamp ${className} ${long && !open ? "is-clamped" : ""}`}>
    <div className="activity-clamp-body">{children}</div>
    {long && <AriaButton className="activity-more" aria-expanded={open} onPress={() => setOpen(!open)}>{open ? "Show less" : "Show more"}</AriaButton>}
  </div>;
}
const isLong = (text: string, characters: number, lines: number) => text.length > characters || text.split("\n").length > lines;

/** What the conversation set out to do, kept in view however long it gets. */
function FirstPrompt({ item }: { item: PromptItem }) {
  return <section className="activity-first" aria-label="First prompt">
    <h3>First prompt</h3>
    <Clamped long={isLong(item.text, 200, 3)} className="activity-first-text"><p>{item.text}</p></Clamped>
  </section>;
}

/** A small picture, loaded once: a file sent with a prompt, or one the agent looked at or made. Nothing when it is gone. */
function Thumbnail({ kind, owner, id, name, onPress }: { kind: "attachment" | "step"; owner: string; id: string; name: string; onPress?: () => void }) {
  const [url, setUrl] = useState<string | null>();
  useEffect(() => {
    let active = true;
    const loading = kind === "attachment" ? window.workbench.attachments.thumbnail(owner, id) : window.workbench.agent.feedImage(owner, id);
    void loading.then((found) => { if (active) setUrl(found); }).catch(() => { if (active) setUrl(null); });
    return () => { active = false; };
  }, [kind, owner, id]);
  if (url === null) return <span className="activity-file-chip" title={name}><PicturesIcon size={13} /><span>{name}</span></span>;
  const picture = url ? <img src={url} alt={name} draggable={false} onError={() => setUrl(null)} /> : <span className="activity-thumbnail-wait" aria-hidden="true" />;
  return onPress ? <AriaButton className="activity-thumbnail" aria-label={`Open ${name}`} onPress={onPress}>{picture}</AriaButton>
    : <span className="activity-thumbnail" title={name}>{picture}</span>;
}

/** The files that went with a prompt. A picture opens in the viewer. */
function PromptFiles({ viewId, attachments }: { viewId: string; attachments: PromptAttachment[] }) {
  const [viewing, setViewing] = useState<{ id: string; open: boolean }>();
  const source = useMemo<ViewerSource>(() => {
    const { attachments: stored } = window.workbench;
    return { load: (id) => stored.image(viewId, id), open: (id) => stored.open(viewId, id), reveal: (id) => stored.reveal(viewId, id), saveCopy: (id) => stored.saveCopy(viewId, id) };
  }, [viewId]);
  const pictures = attachments.filter((attachment) => attachment.image);
  return <>
    <ul className="activity-pictures" aria-label={`Sent with the prompt: ${plural(attachments.length, "file")}`}>
      {attachments.map((attachment) => <li key={attachment.id}>
        {attachment.image ? <Thumbnail kind="attachment" owner={viewId} id={attachment.id} name={attachment.name} onPress={() => setViewing({ id: attachment.id, open: true })} />
          : <span className="activity-file-chip" title={attachment.name}><FileIcon size={13} /><span>{attachment.name}</span></span>}
      </li>)}
    </ul>
    {viewing && <ImageViewer items={pictures} openId={viewing.id} isOpen={viewing.open} source={source}
      onShow={(id) => setViewing({ id, open: true })} onClose={() => setViewing({ id: viewing.id, open: false })} />}
  </>;
}

/** Something the person sent: the words as they wrote them, the files that went along, and how it went. */
function PromptBubble({ item, scope }: { item: PromptItem; scope: Scope }) {
  const menu = useContextMenu("Prompt actions");
  const [asSent, setAsSent] = useState(false);
  const actions: ContextAction[] = [
    { id: "reuse", label: "Use as Draft", run: () => scope.reuse(item) },
    { id: "copy", label: "Copy Prompt", run: () => navigator.clipboard.writeText(item.text) },
    ...(item.composed ? [{ id: "copy-sent", label: "Copy Prompt as Sent", run: () => navigator.clipboard.writeText(item.composed!) }] : []),
  ];
  return <div className="activity-prompt" {...menu.bind(() => actions)}>
    <div className="activity-prompt-head">
      <span className="activity-who">You</span>
      <time dateTime={new Date(item.at).toISOString()}>{clock(item.at)}</time>
      {item.plan && <span className="activity-chip">Plan mode</span>}
      {item.origin === "terminal" && !item.earlier && <span className="activity-chip" title="Typed in the CLI’s terminal, not sent from the composer.">Terminal</span>}
      {item.unconfirmed && <span className="activity-chip is-warning" title="Enter went, but the CLI wasn’t seen taking this prompt. Check the terminal.">Not confirmed</span>}
      {menu.overflow(actions, "Prompt", "activity-menu")}
    </div>
    <Clamped long={isLong(item.text, 600, 9)} className="activity-prompt-text"><p>{item.text}</p></Clamped>
    {item.attachments && item.attachments.length > 0 && <PromptFiles viewId={scope.viewId} attachments={item.attachments} />}
    {item.images !== undefined && item.images > 0 && <p className="activity-fine">{plural(item.images, "picture")} pasted in the terminal</p>}
    <div className="activity-prompt-actions">
      <AriaButton className="activity-link" onPress={() => scope.reuse(item)}>Use as draft</AriaButton>
      {item.composed && <AriaButton className="activity-link" aria-expanded={asSent} onPress={() => setAsSent(!asSent)}>{asSent ? "Hide what was sent" : "Show as sent"}</AriaButton>}
    </div>
    {asSent && item.composed && <pre className="prompt-preview-text" aria-label="The prompt as it was sent">{item.composed}</pre>}
    {menu.overlay}
  </div>;
}

function Part({ part, scope }: { part: FeedPart; scope: Scope }) {
  switch (part.kind) {
    case "reply": return <Reply text={part.item.text} final={part.final} />;
    case "steps": return <Steps steps={part.steps} scope={scope} />;
    case "note": return <p className="activity-note">{part.text}</p>;
    case "turn": return <Turn turn={part.turn} scope={scope} />;
  }
}

/** Something the agent said. Its answer, the last thing before the turn ended, stands out from what it said on the way. */
function Reply({ text, final }: { text: string; final: boolean }) {
  const html = useMemo(() => replyHtml(text), [text]);
  return <Clamped long={isLong(text, 900, 14)} className={`activity-reply ${final ? "is-final" : ""}`}>
    <div className="activity-markdown" dangerouslySetInnerHTML={{ __html: html }} />
  </Clamped>;
}

/** A run of steps as one line, opened for each step; the pictures among them show without opening it. */
function Steps({ steps, scope }: { steps: StepItem[]; scope: Scope }) {
  const phrases = summarizeSteps(steps.map((item) => item.step));
  const running = steps.some((item) => item.step.status === "running");
  const pictures = scope.sessionId ? steps.filter((item) => item.step.image && item.step.status === "done").slice(-PICTURES_SHOWN) : [];
  const open = (target: string | undefined) => {
    const path = target && pathInFolder(scope.root, target);
    return path ? () => void services.commands.execute("file.open", { workspaceId: scope.workspaceId, root: scope.root, path, preview: true }) : undefined;
  };
  return <div className="activity-steps">
    <Disclosure className="activity-disclosure">
      {({ isExpanded }) => <>
        <Heading className="activity-heading">
          <AriaButton slot="trigger" className="activity-steps-trigger">
            <ChevronRightIcon size={11} />
            <span className="activity-steps-summary">
              {phrases.map((phrase, index) => <span key={index}>{index > 0 && ", "}{phrase.text}{(phrase.added !== undefined || phrase.removed !== undefined) && <> <Lines added={phrase.added} removed={phrase.removed} /></>}</span>)}
            </span>
            {running && <span className="activity-pulse" role="img" aria-label="Running" />}
          </AriaButton>
        </Heading>
        <DisclosurePanel className="activity-step-panel">
          {isExpanded && <ul className="activity-step-list" aria-label="Steps">
            {steps.map((item) => <StepRow key={item.id} item={item} root={scope.root} onOpen={item.step.action === "delete" ? undefined : open(item.step.target)} />)}
          </ul>}
        </DisclosurePanel>
      </>}
    </Disclosure>
    {pictures.length > 0 && <ul className="activity-pictures" aria-label="Pictures the agent looked at or made">
      {pictures.map((item) => <li key={item.id}>
        <Thumbnail kind="step" owner={scope.sessionId!} id={item.id} name={nameAndFolder(item.step.target ?? "")[0]} onPress={open(item.step.target)} />
      </li>)}
    </ul>}
  </div>;
}

function StepRow({ item, root, onOpen }: { item: StepItem; root: string; onOpen?: () => void }) {
  const step = item.step;
  const { verb, target, path } = stepLabel(step);
  const Icon = STEP_ICON[step.action];
  const [name, folder] = path ? nameAndFolder(pathInFolder(root, target) ?? target) : ["", ""];
  const line = <>
    <Icon size={13} />
    <span className="activity-step-verb">{verb}</span>
    {path ? <span className="activity-step-file" title={target}><span>{name}</span>{folder && <small>{folder}</small>}</span>
      : target && <span className={`activity-step-text ${step.action === "command" ? "is-command" : ""}`} title={target}>{target}</span>}
    <Lines added={step.added} removed={step.removed} />
    {step.status === "failed" && <span className="activity-step-failed">Failed</span>}
    {step.status === "running" && <span className="activity-pulse" role="img" aria-label="Running" />}
  </>;
  return <li className={`activity-step is-${step.status}`}>
    {path && onOpen ? <AriaButton className="activity-step-line is-openable" onPress={onOpen}>{line}</AriaButton> : <div className="activity-step-line">{line}</div>}
    {step.note && <p className="activity-step-note">{step.note}</p>}
  </li>;
}

/** The agent's to-do list, with how far along it is. */
function Todos({ steps, open = false }: { steps: AgentPlanStep[]; open?: boolean }) {
  const done = steps.filter((step) => step.status === "done").length;
  const list = <ul className="activity-todo-list" aria-label="To-dos">
    {steps.map((step, index) => <li key={index} className={`activity-todo is-${step.status}`}>
      <span className="activity-todo-mark" role="img" aria-label={step.status === "done" ? "Done" : step.status === "active" ? "In progress" : "To do"}>{step.status === "done" && <CheckIcon size={11} />}</span>
      <span>{step.text}</span>
    </li>)}
  </ul>;
  const progress = <>
    <span className="activity-todo-count">{done} of {steps.length} done</span>
    <span className="activity-todo-bar" aria-hidden="true"><span style={{ width: `${steps.length ? (done / steps.length) * 100 : 0}%` }} /></span>
  </>;
  if (open) return <div className="activity-todos"><div className="activity-todo-head"><strong>To-dos</strong>{progress}</div>{list}</div>;
  return <Disclosure className="activity-disclosure activity-todos">
    <Heading className="activity-heading">
      <AriaButton slot="trigger" className="activity-steps-trigger"><ChevronRightIcon size={11} /><span className="activity-todo-head"><strong>To-dos</strong>{progress}</span></AriaButton>
    </Heading>
    <DisclosurePanel className="activity-step-panel">{list}</DisclosurePanel>
  </Disclosure>;
}

/** Where a turn ended (or stands): how it went, how long it took, and what it changed, with Undo. */
function Turn({ turn, scope }: { turn: AgentTurn; scope: Scope }) {
  const changed = turn.changedFiles ?? [];
  const state = turn.waiting ? "waiting" : turn.outcome ?? "working";
  const label = turn.waiting ? (turn.waiting.kind === "permission" ? "Waiting for permission" : "Waiting for an answer")
    : turn.outcome ? OUTCOME[turn.outcome] : "Working";
  const lines = lineTotals(changed);
  return <div className={`activity-turn is-${state}`}>
    <div className="activity-turn-line">
      <span className={`activity-marker is-${state}`} aria-hidden="true" />
      <span className="activity-turn-title"><strong>Turn {turn.index}</strong><span className={`activity-state is-${state}`}>{label}</span></span>
      <span className="activity-time">{turn.endedAt !== undefined ? duration(turn.endedAt - turn.startedAt) : <Elapsed since={turn.startedAt} />}</span>
    </div>
    {changed.length > 0 && <Disclosure className="activity-disclosure">
      <Heading className="activity-heading">
        <AriaButton slot="trigger" className="activity-steps-trigger" aria-label={`Turn ${turn.index}: ${plural(changed.length, "file")} changed${turn.reverted ? ", undone" : ""}`}>
          <ChevronRightIcon size={11} />
          <span className="activity-steps-summary">{plural(changed.length, "file")} changed{turn.reverted ? ", undone" : ""}{lines && <> <Lines {...lines} /></>}</span>
        </AriaButton>
      </Heading>
      <DisclosurePanel className="activity-step-panel">
        <ul className="activity-files" aria-label={`Files changed in turn ${turn.index}`}>
          {changed.map((change) => <li key={change.path}>
            <AriaButton className="activity-file" isDisabled={change.kind === "deleted"}
              onPress={() => void services.commands.execute("file.open", { workspaceId: scope.workspaceId, root: scope.root, path: change.path, preview: true })}>
              <span className={`turn-change-kind is-${change.kind}`}>{KIND[change.kind]}</span><span className="turn-change-path" title={change.path}>{change.path}</span>
              <Lines added={change.additions} removed={change.deletions} />
            </AriaButton>
          </li>)}
        </ul>
        {turn.outcome && !turn.reverted && <Button className="activity-action" onPress={() => void revertAgentTurn(turn)}><UndoIcon size={13} />Undo turn</Button>}
      </DisclosurePanel>
    </Disclosure>}
  </div>;
}
