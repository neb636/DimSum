import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button as AriaButton, Disclosure, DisclosurePanel, Heading } from "react-aria-components";
import type { AgentPlanStep, AgentStepAction, AgentTurn, PromptAttachment } from "../../../shared/models";
import type { AgentRuntime } from "../../core/agent-runtimes";
import { services } from "../../core/services";
import { useContextMenu, type ContextAction } from "../../ui/ContextMenu";
import { Button } from "../../ui/controls";
import { ArrowDownIcon, CheckIcon, ChevronRightIcon, EditIcon, FileIcon, GlobeIcon, PicturesIcon, PlusIcon, PuzzleIcon, SearchIcon, SparkIcon, TerminalIcon, TrashIcon, UndoIcon, UsersIcon } from "../../ui/icons";
import { ImageViewer, type ViewerSource } from "../../ui/image-viewer/ImageViewer";
import { clock, duration, foldWork, lineTotals, nameAndFolder, pathInFolder, plural, stepInProgress, stepLabel, summarizeSteps, type FeedGroup, type FeedPart, type FoldedPart, type PromptItem, type StepItem } from "./activity-feed";
import { replyHtml } from "./reply-markdown";
import type { SessionScope } from "./session-scope";
import { revertAgentTurn } from "./turn-actions";

const KIND = { added: "Added", modified: "Changed", deleted: "Deleted" } as const;
const OUTCOME = { completed: "Completed", interrupted: "Interrupted", failed: "Failed" } as const;
/** Stretches drawn at first, and with each "Show earlier". */
const GROUPS_SHOWN = 15;
/** Pictures drawn under one run of steps: the latest ones. */
const PICTURES_SHOWN = 8;
const STEP_ICON: Record<AgentStepAction, typeof FileIcon> = {
  command: TerminalIcon, read: FileIcon, edit: EditIcon, create: PlusIcon, delete: TrashIcon, search: SearchIcon, web: GlobeIcon, agent: UsersIcon, skill: SparkIcon, tool: PuzzleIcon,
};

/** How close to its end the overview counts as showing the latest, in pixels. */
const END_SLACK = 32;

/** Where the person was reading in each session (by its id), for when a file they opened from it is closed again. None: at the latest. */
const places = new Map<string, { top: number; limit: number }>();

/**
 * What the session is doing and has done, in the order it happened: the latest is last, next to the composer. It
 * follows new entries until the person scrolls back, and starts a long answer at its first line, not its last.
 */
export function SessionOverview({ groups, turns, runtime, scope, reads, asks, error, jump, onJumped, onShowTerminal }: {
  /** Oldest first. */
  groups: FeedGroup[];
  turns: AgentTurn[];
  runtime: AgentRuntime;
  scope: SessionScope;
  /** Whether the CLI keeps a record of the conversation DimSum reads. */
  reads: boolean;
  asks: boolean;
  error: string;
  /** A stretch to bring into view. */
  jump?: string;
  onJumped: () => void;
  onShowTerminal: () => void;
}) {
  const [place] = useState(() => places.get(scope.sessionId));
  const [limit, setLimit] = useState(place?.limit ?? GROUPS_SHOWN);
  const [away, setAway] = useState(false);
  const [unseen, setUnseen] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(!place);
  const fromEnd = useRef<number>(undefined);
  const newest = groups.at(-1);
  const latest = newest && !newest.earlier ? newest : undefined;
  const running = turns.find((turn) => !turn.outcome);
  const visible = groups.slice(-limit);
  const firstCurrent = visible.findIndex((group) => !group.earlier);

  const settle = () => {
    const element = scroller.current;
    if (!element) return;
    const atEnd = element.scrollHeight - element.scrollTop - element.clientHeight <= END_SLACK;
    following.current = atEnd;
    setAway(!atEnd);
    if (atEnd) { setUnseen(false); places.delete(scope.sessionId); } else places.set(scope.sessionId, { top: element.scrollTop, limit });
  };
  const toEnd = () => { const element = scroller.current; if (element) element.scrollTop = element.scrollHeight; };

  useLayoutEffect(() => { if (place && scroller.current) scroller.current.scrollTop = place.top; }, [place]);
  // A prompt just sent is where the person is now, wherever they had scrolled to.
  const lastPrompt = useRef(latest?.prompt?.id);
  const seen = useRef(groups);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const prompt = latest?.prompt;
    if (prompt && prompt.id !== lastPrompt.current && prompt.origin === "composer") following.current = true;
    lastPrompt.current = prompt?.id;
    if (!following.current) { if (seen.current !== groups) setUnseen(true); seen.current = groups; return; }
    seen.current = groups;
    element.scrollTop = element.scrollHeight;
    const answer = running ? undefined : [...element.querySelectorAll<HTMLElement>(".activity-group:last-child .activity-reply.is-final")].at(-1);
    const above = answer ? element.getBoundingClientRect().top + END_SLACK / 2 - answer.getBoundingClientRect().top : 0;
    if (above > 0) element.scrollTop -= above;
  }, [groups, running, latest]);
  // The composer grew, or the line below appeared: the latest stays in view.
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const observer = new ResizeObserver(() => { if (following.current) element.scrollTop = element.scrollHeight; });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // Earlier stretches go in above what is being read, which stays where it is.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || fromEnd.current === undefined) return;
    element.scrollTop = element.scrollHeight - fromEnd.current;
    fromEnd.current = undefined;
  }, [limit]);
  useLayoutEffect(() => {
    if (!jump) return;
    const index = groups.findIndex((group) => group.id === jump);
    if (index >= 0 && groups.length - index > limit) { setLimit(groups.length - index); return; }
    const group = scroller.current?.querySelector<HTMLElement>(`[data-group="${CSS.escape(jump)}"]`);
    group?.scrollIntoView({ block: "start" });
    group?.focus({ preventScroll: true });
    onJumped();
  }, [jump, groups, limit, onJumped]);

  const label = runtime.provider.label;
  const lifecycle = runtime.status?.lifecycle;
  const stopped = lifecycle === "exited" || lifecycle === "failed";
  return <div className="session-story">
    <div className="session-scroll-area">
      <div ref={scroller} className="session-scroll" onScroll={settle} onClick={() => requestAnimationFrame(settle)}>
        {groups.length === 0 ? <div className="session-empty">
          <h2>{stopped ? `${label} stopped` : !lifecycle || lifecycle === "starting" ? `Starting ${label}…` : `${label} is running`}</h2>
          <p>{reads ? "Your prompts, the agent’s answers, what it runs and the files it changes show here as the session goes."
            : `${label} keeps no record DimSum can read, so this shows your prompts, its turns and the files they change. Its replies are in the terminal.`}</p>
          <Button onPress={onShowTerminal}><TerminalIcon size={13} />Show terminal</Button>
        </div> : <div className="session-column">
          {!reads && <p className="activity-note">{label} keeps no record DimSum can read: its replies are in the terminal.</p>}
          {groups.length > limit && <Button className="activity-older" onPress={() => {
            const element = scroller.current;
            if (element) fromEnd.current = element.scrollHeight - element.scrollTop;
            setLimit(limit + GROUPS_SHOWN);
          }}>Show earlier ({groups.length - limit})</Button>}
          <ol className="activity-timeline" aria-label="Session overview">
            {visible.map((group, index) => <li key={group.id} className="activity-group" data-group={group.id} tabIndex={-1}>
              {index === 0 && group.earlier && <p className="activity-divider"><span>Earlier in this conversation</span></p>}
              {index > 0 && index === firstCurrent && <p className="activity-divider"><span>Since you resumed</span></p>}
              {group.prompt ? <PromptBubble item={group.prompt} scope={scope} />
                : !reads && group.parts.some((part) => part.kind === "turn") && <p className="activity-fine">Started from the terminal</p>}
              {group.plan && !(running && group === latest) && <Todos steps={group.plan.steps} />}
              {(group === newest ? group.parts : foldWork(group.parts)).map((part) => <Part key={`${part.kind}:${part.id}`} part={part} scope={scope} latest={group === newest} />)}
            </li>)}
          </ol>
        </div>}
      </div>
      {away && <Button className="session-latest" onPress={() => { following.current = true; toEnd(); }}><ArrowDownIcon size={13} />{unseen ? "New activity" : "Latest"}</Button>}
    </div>
    {error && <p className="panel-note panel-error" role="alert">{error}</p>}
    {stopped && groups.length > 0 ? <section className={`activity-now ${lifecycle === "failed" ? "tone-error" : "tone-idle"}`} aria-label="Now">
      <div className="activity-now-line"><span className="activity-pulse is-still" aria-hidden="true" /><strong title={runtime.status?.reason}>{runtime.status?.reason ?? `${label} stopped`}</strong><Button onPress={onShowTerminal}>Show terminal</Button></div>
    </section> : (running || asks) && <NowCard turn={running} group={latest} asks={asks} onAnswer={onShowTerminal} />}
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

/** What the agent is doing this moment, always in view: its step, how long the turn has run, what it waits for, and its to-do list. */
function NowCard({ turn, group, asks, onAnswer }: { turn?: AgentTurn; group?: FeedGroup; asks: boolean; onAnswer: () => void }) {
  const waiting = turn?.waiting ?? (asks ? { kind: "question" as const, detail: undefined } : undefined);
  const steps = group?.parts.flatMap((part) => part.kind === "steps" ? part.steps : []) ?? [];
  const current = [...steps].reverse().find((item) => item.step.status === "running");
  const line = waiting ? (waiting.kind === "permission" ? "Waiting for your permission" : "Waiting for your answer") : current ? stepInProgress(current.step) : "Working";
  return <section className={`activity-now ${waiting ? "tone-attention" : "tone-working"}`} aria-label="Now">
    <div className="activity-now-line">
      <span className={`activity-pulse ${waiting ? "is-still" : ""}`} aria-hidden="true" />
      <div className="activity-now-text">
        <strong title={current?.step.target}>{line}</strong>
        {waiting && <p>{waiting.detail ?? "The CLI asks something in its terminal."}</p>}
      </div>
      {turn && <Elapsed since={turn.startedAt} />}
      {waiting && <Button className="primary-button" onPress={onAnswer}>Answer in terminal</Button>}
    </div>
    {turn && group?.plan && <Todos steps={group.plan.steps} />}
  </section>;
}

export function Lines({ added, removed }: { added?: number; removed?: number }) {
  if (added === undefined && removed === undefined) return null;
  return <span className="activity-lines"><span className="is-added">+{added ?? 0}</span> <span className="is-removed">−{removed ?? 0}</span></span>;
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
function PromptBubble({ item, scope }: { item: PromptItem; scope: SessionScope }) {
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
      <span className="activity-prompt-actions">
        <AriaButton className="activity-link" onPress={() => scope.reuse(item)}>Use as draft</AriaButton>
        {item.composed && <AriaButton className="activity-link" aria-expanded={asSent} onPress={() => setAsSent(!asSent)}>{asSent ? "Hide what was sent" : "Show as sent"}</AriaButton>}
      </span>
      {menu.overflow(actions, "Prompt", "activity-menu")}
    </div>
    <Clamped long={isLong(item.text, 600, 9)} className="activity-prompt-text"><p>{item.text}</p></Clamped>
    {item.attachments && item.attachments.length > 0 && <PromptFiles viewId={scope.viewId} attachments={item.attachments} />}
    {item.images !== undefined && item.images > 0 && <p className="activity-fine">{plural(item.images, "picture")} pasted in the terminal</p>}
    {asSent && item.composed && <pre className="prompt-preview-text" aria-label="The prompt as it was sent">{item.composed}</pre>}
    {menu.overlay}
  </div>;
}

function Part({ part, scope, latest = false }: { part: FoldedPart; scope: SessionScope; latest?: boolean }) {
  switch (part.kind) {
    case "reply": return <Reply text={part.item.text} final={part.final} whole={latest && part.final} />;
    case "steps": return <Steps steps={part.steps} scope={scope} />;
    case "work": return <Work parts={part.parts} scope={scope} />;
    case "note": return <p className="activity-note">{part.text}</p>;
    // The turn under way is told below the timeline, where it stays in view.
    case "turn": return part.turn.outcome ? <Turn turn={part.turn} scope={scope} /> : null;
  }
}

/** Something the agent said. Its answer, the last thing before the turn ended, stands out from what it said on the way. The latest is never cut short. */
function Reply({ text, final, whole }: { text: string; final: boolean; whole: boolean }) {
  const html = useMemo(() => replyHtml(text), [text]);
  return <Clamped long={!whole && isLong(text, 900, 14)} className={`activity-reply ${final ? "is-final" : ""}`}>
    <div className="activity-markdown" dangerouslySetInnerHTML={{ __html: html }} />
  </Clamped>;
}

/** Opens a file a step names, when it is one in the session's folder. */
const opener = (scope: SessionScope, target: string | undefined) => {
  const path = target && pathInFolder(scope.root, target);
  return path ? () => void services.commands.execute("file.open", { workspaceId: scope.workspaceId, root: scope.root, path, preview: true }) : undefined;
};

/** One line that says what a run of steps did. */
function StepsSummary({ steps }: { steps: StepItem[] }) {
  return <span className="activity-steps-summary">
    {summarizeSteps(steps.map((item) => item.step)).map((phrase, index) => <span key={index}>{index > 0 && ", "}{phrase.text}{(phrase.added !== undefined || phrase.removed !== undefined) && <> <Lines added={phrase.added} removed={phrase.removed} /></>}</span>)}
  </span>;
}

function StepPictures({ steps, scope }: { steps: StepItem[]; scope: SessionScope }) {
  const pictures = steps.filter((item) => item.step.image && item.step.status === "done").slice(-PICTURES_SHOWN);
  if (!pictures.length) return null;
  return <ul className="activity-pictures" aria-label="Pictures the agent looked at or made">
    {pictures.map((item) => <li key={item.id}>
      <Thumbnail kind="step" owner={scope.sessionId} id={item.id} name={nameAndFolder(item.step.target ?? "")[0]} onPress={opener(scope, item.step.target)} />
    </li>)}
  </ul>;
}

/** What led to an earlier answer, as one line until opened; the pictures among it show without opening it. */
function Work({ parts, scope }: { parts: FeedPart[]; scope: SessionScope }) {
  const [open, setOpen] = useState(false);
  const steps = parts.flatMap((part) => part.kind === "steps" ? part.steps : []);
  return <div className="activity-steps">
    <Disclosure className="activity-disclosure" isExpanded={open} onExpandedChange={setOpen}>
      <Heading className="activity-heading">
        <AriaButton slot="trigger" className="activity-steps-trigger">
          <ChevronRightIcon size={11} />{steps.length ? <StepsSummary steps={steps} /> : <span className="activity-steps-summary">{plural(parts.length, "update")} on the way</span>}
        </AriaButton>
      </Heading>
      <DisclosurePanel className="activity-step-panel">{open && parts.map((part) => <Part key={`${part.kind}:${part.id}`} part={part} scope={scope} />)}</DisclosurePanel>
    </Disclosure>
    {!open && <StepPictures steps={steps} scope={scope} />}
  </div>;
}

/** A run of steps as one line, opened for each step; the pictures among them show without opening it. */
function Steps({ steps, scope }: { steps: StepItem[]; scope: SessionScope }) {
  const running = steps.some((item) => item.step.status === "running");
  return <div className="activity-steps">
    <Disclosure className="activity-disclosure">
      {({ isExpanded }) => <>
        <Heading className="activity-heading">
          <AriaButton slot="trigger" className="activity-steps-trigger">
            <ChevronRightIcon size={11} /><StepsSummary steps={steps} />
            {running && <span className="activity-pulse" role="img" aria-label="Running" />}
          </AriaButton>
        </Heading>
        <DisclosurePanel className="activity-step-panel">
          {isExpanded && <ul className="activity-step-list" aria-label="Steps">
            {steps.map((item) => <StepRow key={item.id} item={item} root={scope.root} onOpen={item.step.action === "delete" ? undefined : opener(scope, item.step.target)} />)}
          </ul>}
        </DisclosurePanel>
      </>}
    </Disclosure>
    <StepPictures steps={steps} scope={scope} />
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

/** The agent's to-do list as one line, with how far along it is and what it is on; opened for the whole list. */
function Todos({ steps }: { steps: AgentPlanStep[] }) {
  const done = steps.filter((step) => step.status === "done").length;
  const active = steps.find((step) => step.status === "active");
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
  return <Disclosure className="activity-disclosure activity-todos">
    <Heading className="activity-heading">
      <AriaButton slot="trigger" className="activity-steps-trigger"><ChevronRightIcon size={11} /><span className="activity-todo-head"><strong>To-dos</strong>{progress}{active && <span className="activity-todo-active">{active.text}</span>}</span></AriaButton>
    </Heading>
    <DisclosurePanel className="activity-step-panel">{list}</DisclosurePanel>
  </Disclosure>;
}

/** Where a turn ended: how it went, how long it took, and what it changed, with Undo. */
function Turn({ turn, scope }: { turn: AgentTurn; scope: SessionScope }) {
  const changed = turn.changedFiles ?? [];
  const state = turn.outcome ?? "completed";
  const label = OUTCOME[state];
  const lines = lineTotals(changed);
  return <div className={`activity-turn is-${state}`}>
    <div className="activity-turn-line">
      <span className={`activity-marker is-${state}`} aria-hidden="true" />
      <span className="activity-turn-title"><strong>Turn {turn.index}</strong><span className={`activity-state is-${state}`}>{label}</span></span>
      <span className="activity-time">{turn.endedAt !== undefined && duration(turn.endedAt - turn.startedAt)}</span>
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
