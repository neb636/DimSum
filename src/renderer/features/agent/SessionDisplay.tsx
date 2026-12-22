import { useEffect, useMemo, useRef, useState } from "react";
import { Dialog, DialogTrigger, Popover, ToggleButton, ToggleButtonGroup } from "react-aria-components";
import type { AgentFeedItem, AgentTurn, AgentViewState, SessionDisplayMode, WorkbenchView } from "../../../shared/models";
import { useAgentFeeds } from "../../core/agent-feeds";
import type { AgentRuntime } from "../../core/agent-runtimes";
import { useAgentTurns } from "../../core/agent-turns";
import { errorMessage } from "../../core/errors";
import { services } from "../../core/services";
import { usePreferences } from "../../state/preferences";
import { Button } from "../../ui/controls";
import { ActivityIcon, ChevronDownIcon, TerminalIcon } from "../../ui/icons";
import { focusTerminalWhenSettled } from "../terminal/terminal-focus";
import { TerminalSurface, type TerminalSurfaceHandle } from "../terminal/TerminalSurface";
import { feedGroups, lineTotals, plural, sessionChanges } from "./activity-feed";
import { knownAgentProvider } from "./agent-providers";
import { SessionDetails, WorkedTime } from "./SessionDetails";
import { sessionDisplay, showSession, useTerminalFocus } from "./session-display";
import { Lines, SessionOverview } from "./SessionOverview";
import type { SessionScope } from "./session-scope";

const NO_TURNS: AgentTurn[] = [];
const NO_ITEMS: AgentFeedItem[] = [];

/** A running session's main area: its overview or the CLI's terminal, and the control that switches between them. */
export function SessionDisplay({ workspaceId, view, runtime, root }: { workspaceId: string; view: WorkbenchView; runtime: AgentRuntime; root: string }) {
  const viewId = view.id;
  const turns = useAgentTurns((state) => state.views[viewId] ?? NO_TURNS);
  const items = useAgentFeeds((state) => state.views[viewId] ?? NO_ITEMS);
  const display = sessionDisplay((view.state ?? {}) as AgentViewState, runtime.providerId, usePreferences().sessionDisplay);
  const [error, setError] = useState("");
  const [details, setDetails] = useState(false);
  const [jump, setJump] = useState<string>();
  const target = useMemo(() => ({ workspaceId, viewId }), [workspaceId, viewId]);
  const show = (next: SessionDisplayMode) => showSession(target, next);

  const surface = useRef<TerminalSurfaceHandle>(null);
  // A click that shows the terminal goes on into it, at once: a later try could take the keyboard back from the prompt.
  const clicked = useRef(false);
  const intoTerminal = () => { clicked.current = true; surface.current?.focus(); show("terminal"); };
  useEffect(() => { if (clicked.current && display === "terminal") surface.current?.focus(); clicked.current = false; }, [display]);
  const focusWanted = useTerminalFocus((state) => state.viewId === viewId);
  useEffect(() => {
    if (!focusWanted || display !== "terminal") return;
    // The request clears once it is met; clearing it here would run this effect's cleanup before it was.
    const cancel = focusTerminalWhenSettled(() => surface.current?.focus());
    const done = window.setTimeout(() => useTerminalFocus.setState({ viewId: undefined }), 300);
    return () => { cancel(); window.clearTimeout(done); };
  }, [focusWanted, display]);

  const sessionId = runtime.controller.id;
  const scope = useMemo<SessionScope>(() => ({
    workspaceId, viewId, sessionId, root,
    reuse: (item) => {
      setError("");
      void (async () => {
        await services.commands.execute("agent.composer.reuse", { ...target, text: item.text, attachments: item.attachments, plan: item.plan });
        await services.commands.execute("agent.composer.focus", target);
      })().catch((caught: unknown) => setError(errorMessage(caught)));
    },
  }), [workspaceId, viewId, sessionId, root, target]);

  const groups = useMemo(() => {
    const all = feedGroups(items, turns);
    // What the conversation held before this session started comes before all of it.
    return [...all.filter((group) => group.earlier), ...all.filter((group) => !group.earlier)];
  }, [items, turns]);
  const finished = turns.filter((turn) => turn.outcome);
  const files = useMemo(() => sessionChanges(turns), [turns]);
  const lines = lineTotals(files);
  const asks = runtime.status?.lifecycle === "alive" && runtime.status.activity === "waiting-for-input";
  const jumpTo = (id: string) => { setDetails(false); setJump(id); show("overview"); };
  const detailsProps = { turns, groups, runtime, scope, onJump: jumpTo };

  return <div className={`session-display is-${display}`}>
    <div className="session-display-bar">
      <ToggleButtonGroup aria-label="Session view" className="segmented" selectionMode="single" disallowEmptySelection selectedKeys={[display]}
        onSelectionChange={(keys) => { const key = [...keys][0]; if (key) show(key === "terminal" ? "terminal" : "overview"); }}>
        <ToggleButton id="overview" className="segment"><ActivityIcon size={13} />Overview</ToggleButton>
        {/* From the keyboard the focus stays here, since a terminal keeps the Tab key. */}
        <ToggleButton id="terminal" className="segment" onPress={(event) => { if (event.pointerType !== "keyboard" && event.pointerType !== "virtual") intoTerminal(); }}>
          <TerminalIcon size={13} />Terminal{asks && display === "overview" && <span className="session-asks" role="img" aria-label="Needs your input" />}
        </ToggleButton>
      </ToggleButtonGroup>
      <DialogTrigger isOpen={details} onOpenChange={setDetails}>
        <Button className="strip-button session-details-button" aria-label="Session details">
          {files.length > 0 && <span>{plural(files.length, "file")}{lines && <> <Lines {...lines} /></>}</span>}
          {finished.length > 0 && <span className="session-worked"><WorkedTime turns={finished} /></span>}
          {finished.length === 0 && "Details"}<ChevronDownIcon size={12} />
        </Button>
        <Popover className="wb-popover session-details-popover" placement="bottom end">
          <Dialog aria-label="Session details"><SessionDetails {...detailsProps} onOpenFile={() => setDetails(false)} /></Dialog>
        </Popover>
      </DialogTrigger>
    </div>
    <div className="session-panes">
      {/* Kept drawn at its size behind the overview, so switching to it is instant and never makes the CLI redraw. */}
      <div className="terminal-card" inert={display !== "terminal"}><TerminalSurface ref={surface} controller={runtime.controller} workspaceId={workspaceId}
        root={root} onOpenPath={(path, line) => void services.commands.execute("file.open", { workspaceId, root, path, line, preview: true })} /></div>
      {display === "overview" && <div className="session-overview">
        <SessionOverview groups={groups} turns={turns} runtime={runtime} scope={scope} reads={knownAgentProvider(runtime.providerId)?.feed !== false} asks={asks} error={error}
          jump={jump} onJumped={() => setJump(undefined)} onShowTerminal={intoTerminal} />
        <aside className="session-rail" aria-label="Session details"><SessionDetails {...detailsProps} /></aside>
      </div>}
    </div>
  </div>;
}
