import { useEffect, useState } from "react";
import { Button as AriaButton, Disclosure, DisclosurePanel, Heading } from "react-aria-components";
import type { PanelProps } from "@dimsum/sdk";
import type { AgentTurn, AgentViewState, WorkbenchView } from "../../../shared/models";
import { useAgentRuntimes } from "../../core/agent-runtimes";
import { useAgentTurns } from "../../core/agent-turns";
import { errorMessage } from "../../core/errors";
import { services } from "../../core/services";
import { useViewStatuses, viewStatus } from "../../core/view-status";
import { useWorkbenchStore } from "../../state/workbench-store";
import { Button } from "../../ui/controls";
import { ChevronRightIcon, UndoIcon } from "../../ui/icons";
import { modelLabel } from "./agent-models";
import { emptyComposerRuntime, useComposerState, type PromptHistoryEntry } from "./composer-state";
import { revertAgentTurn } from "./turn-actions";

const NO_TURNS: AgentTurn[] = [];
const KIND = { added: "Added", modified: "Changed", deleted: "Deleted" } as const;
const OUTCOME = { completed: "Completed", interrupted: "Interrupted", failed: "Failed" } as const;
const DELIVERY = { saved: "Saved draft", submitted: "Sent", uncertain: "Delivery uncertain", "not-sent": "Not sent" } as const;

/**
 * The agent session the panel last showed in each workspace. Opening a file the session changed makes the file the
 * active tab; the panel keeps showing that session rather than going blank.
 */
const lastShown = new Map<string, string>();

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/** The tools a turn ran, most used first: "Edit ×3 · Bash ×2". */
function toolSummary(turn: AgentTurn): string {
  const counts = new Map<string, number>();
  for (const tool of turn.tools) counts.set(tool.name, (counts.get(tool.name) ?? 0) + 1);
  const ranked = [...counts].sort((a, b) => b[1] - a[1]);
  const shown = ranked.slice(0, 4).map(([name, count]) => count > 1 ? `${name} ×${count}` : name);
  return ranked.length > 4 ? `${shown.join(" · ")} · +${ranked.length - 4} more` : shown.join(" · ");
}

type Entry = { at: number; turn: AgentTurn; prompt?: undefined } | { at: number; prompt: PromptHistoryEntry; turn?: undefined };

/** What the workspace's agent session has done: its turns and the prompts sent to it, newest first. */
export function ActivityPanel({ workspace }: PanelProps) {
  const live = useWorkbenchStore((state) => state.workspaces.find((item) => item.id === workspace.id)) ?? workspace;
  const agents = live.views.filter((view) => view.type === "agent");
  // An agent session drawn inside another view (an extension's) counts as active with it.
  const active = agents.find((view) => view.id === live.activeViewId) ?? agents.find((view) => view.parentViewId && view.parentViewId === live.activeViewId);
  const view = active ?? agents.find((item) => item.id === lastShown.get(workspace.id));
  useEffect(() => { if (view) lastShown.set(workspace.id, view.id); }, [workspace.id, view]);

  if (!view) return <div className="side-panel activity-panel">
    <div className="side-panel-header"><h2>Activity</h2></div>
    <p className="panel-empty">Open an agent session to see its turns, the files they changed and the prompts sent to it.</p>
  </div>;
  return <SessionActivity key={view.id} workspaceId={workspace.id} root={workspace.path} view={view} isActive={view === active} />;
}

function SessionActivity({ workspaceId, root, view, isActive }: { workspaceId: string; root: string; view: WorkbenchView; isActive: boolean }) {
  const runtime = useAgentRuntimes((state) => state.sessions[view.id]);
  const turns = useAgentTurns((state) => state.views[view.id] ?? NO_TURNS);
  const { history, sent } = useComposerState((state) => state.views[view.id] ?? emptyComposerRuntime);
  const statuses = useViewStatuses();
  const status = viewStatus(view, statuses);
  const [error, setError] = useState("");
  const target = { workspaceId, viewId: view.id };
  // A session embedded in another view is shown by showing that view.
  const show = () => services.commands.execute("view.activate", { workspaceId, viewId: view.parentViewId ?? view.id });
  const cwd = (view.state as AgentViewState | undefined)?.cwd ?? root;

  const finished = turns.filter((turn) => turn.outcome);
  const changed = new Set(finished.filter((turn) => !turn.reverted).flatMap((turn) => (turn.changedFiles ?? []).map((change) => change.path)));
  const worked = finished.reduce((sum, turn) => sum + ((turn.endedAt ?? turn.startedAt) - turn.startedAt), 0);
  // Only the latest turns are kept: the count comes from the newest one's number, the sums from those kept.
  const total = turns.at(-1)?.index ?? 0;
  const partial = turns.length < total;
  const entries: Entry[] = [
    ...turns.map((turn) => ({ at: turn.startedAt, turn })),
    ...history.map((prompt) => ({ at: prompt.createdAt, prompt })),
  ].sort((a, b) => b.at - a.at);

  const recall = (entry: PromptHistoryEntry) => {
    setError("");
    void (async () => {
      await services.commands.execute("agent.composer.recall", { ...target, entryId: entry.id });
      if (!isActive) await show();
      await services.commands.execute("agent.composer.focus", target);
    })().catch((caught: unknown) => setError(errorMessage(caught)));
  };

  return <div className="side-panel activity-panel">
    <div className="side-panel-header">
      <h2 title={view.title}>{view.title}</h2>
      {!isActive && <Button className="activity-show" onPress={() => void show()}>Show session</Button>}
    </div>
    <div className="activity-summary">
      <div className="activity-summary-status">
        {status && <span className={`session-pill tone-${status.tone}`} title={status.description}><span className="status-dot" />{status.label}</span>}
        {runtime && <span className="activity-harness">
          {runtime.provider.label}{runtime.settings !== undefined && ` · ${modelLabel(runtime.providerId, runtime.settings)}`}
        </span>}
      </div>
      <dl className="activity-stats">
        <div><dt>Turns</dt><dd>{total}</dd></div>
        <div><dt>Prompts sent</dt><dd>{sent}</dd></div>
        <div><dt>Files changed</dt><dd>{changed.size}</dd></div>
        <div><dt>Working time</dt><dd>{finished.length ? duration(worked) : "—"}</dd></div>
      </dl>
      {partial && <p className="activity-stats-note">Files changed and working time cover the last {turns.length} turns.</p>}
    </div>
    {error && <p className="panel-note panel-error" role="alert">{error}</p>}
    {entries.length === 0 ? <p className="panel-empty">{runtime ? "Nothing yet. Turns and prompts show here as the session works." : "Start the session to see its activity here."}</p>
      : <ol className="activity-timeline" aria-label="Session activity">
        {entries.map((entry) => <li key={entry.turn ? entry.turn.id : entry.prompt.id} className={`activity-entry ${entry.turn ? "is-turn" : "is-prompt"}`}>
          {entry.turn ? <TurnEntry turn={entry.turn} workspaceId={workspaceId} root={cwd} /> : <PromptEntry entry={entry.prompt} onRecall={() => recall(entry.prompt)} />}
        </li>)}
      </ol>}
    <p className="panel-note">Turns and prompts are kept for this session until the app closes. Use as draft applies your current persona and instructions.</p>
  </div>;
}

function TurnEntry({ turn, workspaceId, root }: { turn: AgentTurn; workspaceId: string; root: string }) {
  const changed = turn.changedFiles ?? [];
  const state = turn.waiting ? "waiting" : turn.outcome ?? "working";
  const label = turn.waiting ? (turn.waiting.kind === "permission" ? "Waiting for permission" : "Waiting for an answer")
    : turn.outcome ? OUTCOME[turn.outcome] : "Working";
  const tools = toolSummary(turn);
  const facts = [turn.endedAt && duration(turn.endedAt - turn.startedAt), turn.tools.length > 0 && plural(turn.tools.length, "tool call"),
    changed.length > 0 && `${plural(changed.length, "file")} changed${turn.reverted ? ", undone" : ""}`].filter(Boolean).join(" · ");
  return <Disclosure className="activity-disclosure" isDisabled={!changed.length && !tools && !turn.waiting?.detail}>
    <Heading className="activity-heading">
      <AriaButton slot="trigger" className="activity-trigger">
        <span className={`activity-marker is-${state}`} aria-hidden="true" />
        <span className="activity-title"><strong>Turn {turn.index}</strong><span className={`activity-state is-${state}`}>{label}</span></span>
        <small className="activity-time">{clock(turn.startedAt)}</small>
        <ChevronRightIcon size={11} />
        {facts && <small className="activity-meta">{facts}</small>}
      </AriaButton>
    </Heading>
    <DisclosurePanel className="activity-detail">
      {turn.waiting?.detail && <p className="activity-waiting">{turn.waiting.detail}</p>}
      {tools && <p className="activity-tools"><span>Tools</span>{tools}</p>}
      {changed.length > 0 && <ul className="activity-files" aria-label={`Files changed in turn ${turn.index}`}>
        {changed.map((change) => <li key={change.path}>
          <AriaButton className="activity-file" isDisabled={change.kind === "deleted"}
            onPress={() => void services.commands.execute("file.open", { workspaceId, root, path: change.path, preview: true })}>
            <span className={`turn-change-kind is-${change.kind}`}>{KIND[change.kind]}</span><span className="turn-change-path" title={change.path}>{change.path}</span>
          </AriaButton>
        </li>)}
      </ul>}
      {turn.outcome && changed.length > 0 && !turn.reverted && <Button className="activity-action" onPress={() => void revertAgentTurn(turn)}><UndoIcon size={13} />Undo turn</Button>}
    </DisclosurePanel>
  </Disclosure>;
}

function PromptEntry({ entry, onRecall }: { entry: PromptHistoryEntry; onRecall: () => void }) {
  const text = entry.draft || plural(entry.attachments.length, "attachment");
  const facts = [entry.preview.intent === "plan" ? "Plan mode" : "", entry.attachments.length > 0 && entry.draft ? plural(entry.attachments.length, "attachment") : ""].filter(Boolean).join(" · ");
  return <Disclosure className="activity-disclosure">
    <Heading className="activity-heading">
      <AriaButton slot="trigger" className="activity-trigger">
        <span className={`activity-marker is-prompt is-${entry.outcome}`} aria-hidden="true" />
        <span className="activity-title"><strong>Prompt</strong><span className={`activity-state is-${entry.outcome}`}>{DELIVERY[entry.outcome]}</span></span>
        <small className="activity-time">{clock(entry.createdAt)}</small>
        <ChevronRightIcon size={11} />
        <span className="activity-prompt-text">{text}</span>
        {facts && <small className="activity-meta">{facts}</small>}
      </AriaButton>
    </Heading>
    <DisclosurePanel className="activity-detail">
      {entry.message && entry.outcome !== "submitted" && <p className="activity-waiting">{entry.message}</p>}
      <p className="activity-tools"><span>Full prompt</span>{entry.preview.intent === "plan" ? "Plan mode" : "Code mode"}</p>
      <pre className="prompt-preview-text">{entry.preview.content}</pre>
      <Button className="activity-action" onPress={onRecall}>Use as draft</Button>
    </DisclosurePanel>
  </Disclosure>;
}
