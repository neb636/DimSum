import { useEffect, useRef, useState } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { savedConversation } from "../../../shared/agent-conversations";
import type { AgentProviderInfo, AgentViewState } from "../../../shared/models";
import { services } from "../../core/services";
import { acknowledgeAgentCompletion, startAgentRuntime, useAgentRuntimes } from "../../core/agent-runtimes";
import { errorMessage } from "../../core/errors";
import type { ViewComponentProps } from "../../core/view-registry";
import { usePreferences } from "../../state/preferences";
import { useWorkbenchStore } from "../../state/workbench-store";
import { Button } from "../../ui/controls";
import { ChevronUpIcon } from "../../ui/icons";
import { AgentComposer, type ComposerSession } from "./AgentComposer";
import { defaultHarness, enabledHarnesses, modelSettings, needsModelChoice, rememberAgentModels, rememberDefaultHarness, rememberedHarness, useAgentModels } from "./agent-models";
import { prepareSessionFolder } from "./composer-state";
import { SessionLauncher } from "./SessionLauncher";
import { SessionResume } from "./SessionResume";
import { agentRuntimeStatus } from "./session-status";
import { TerminalSurface } from "../terminal/TerminalSurface";

export function AgentView({ view, workspace, embedded }: ViewComponentProps) {
  const state = (view.state ?? {}) as AgentViewState;
  const runtime = useAgentRuntimes((s) => s.sessions[view.id]);
  useEffect(() => { acknowledgeAgentCompletion(view.id); }, [view.id, runtime?.status?.completed]);
  const update = useWorkbenchStore((s) => s.updateViewState);
  const [providers, setProviders] = useState<AgentProviderInfo[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const layoutRef = useRef<HTMLElement>(null);
  const [composerMinimum, setComposerMinimum] = useState(40);
  const hasAttachments = Boolean(state.attachments?.length);
  const live = Boolean(runtime);
  useEffect(() => {
    const element = layoutRef.current;
    if (!element) return;
    const measure = () => setComposerMinimum(Math.min(75, Math.max(20, ((live ? 210 : 176) + (hasAttachments ? 92 : 0) + (state.context ? 30 : 0)) / element.clientHeight * 100)));
    const observer = new ResizeObserver(measure);
    observer.observe(element); measure();
    return () => observer.disconnect();
  }, [live, hasAttachments, state.composerCollapsed, state.context]);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    let active = true;
    void window.workbench.agent.providers().then((items) => { rememberAgentModels(items); if (active) setProviders(items); }).catch((e: unknown) => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, []);
  // Harnesses turned off in Settings › AI providers are left out of the launcher; a saved conversation still resumes in its own.
  const { disabledAgentProviders: disabled } = usePreferences();
  const enabled = enabledHarnesses(providers, disabled);
  useEffect(() => { if (providers.length) rememberDefaultHarness(providers); }, [providers, disabled]);
  const remembered = useWorkbenchStore((s) => rememberedHarness(s.workspaces, workspace.id));
  const rememberHarness = useWorkbenchStore((s) => s.rememberAgentProvider);
  const conversation = savedConversation(state);
  // A running or saved conversation keeps its own harness; only a new session's choice skips the ones turned off.
  const fixed = runtime?.providerId ?? conversation?.providerId;
  const selected = fixed ?? (state.providerId && !disabled.includes(state.providerId) ? state.providerId : undefined) ?? defaultHarness(enabled, remembered);
  const needsModel = useAgentModels(() => needsModelChoice(selected ?? "", state.modelSettings?.[selected ?? ""]));
  const patch = (value: Partial<AgentViewState>) => update(workspace.id, view.id, value);
  const start = async (resume = false) => {
    if (busy) return;
    const provider = services.sessions.get(selected ?? "");
    if (provider?.kind !== "agent" || (!resume && needsModel)) return;
    setBusy(true); setError(""); patch({ providerId: provider.id }); rememberHarness(workspace.id, provider.id);
    // A new conversation launches with the composer's model and effort; a resumed one keeps its own.
    const settings = resume ? undefined : modelSettings(provider.id, state.modelSettings?.[provider.id]) ?? undefined;
    try { await startAgentRuntime(view.id, provider, { workspacePath: await prepareSessionFolder({ workspaceId: workspace.id, viewId: view.id }, resume), resume: resume ? { kind: "pick" } : undefined, settings }); }
    catch (e) { if (alive.current) setError(errorMessage(e)); }
    finally { if (alive.current) setBusy(false); }
  };
  const session: ComposerSession | undefined = runtime && {
    status: runtime.status,
    display: agentRuntimeStatus(runtime),
    interrupt: () => runtime.controller.interrupt(),
  };
  const top = runtime
    ? <div className="terminal-card"><TerminalSurface controller={runtime.controller} workspaceId={workspace.id}
      root={state.cwd ?? workspace.path} onOpenPath={(path, line) => void services.commands.execute("file.open", { workspaceId: workspace.id, root: state.cwd ?? workspace.path, path, line, preview: true })} /></div>
    : conversation ? <SessionResume workspaceId={workspace.id} viewId={view.id} location={state.cwd ?? workspace.path}
        provider={providers.find((p) => p.id === conversation.providerId)} />
    : <SessionLauncher workspace={workspace} state={state} providers={enabled} discovered={providers.length > 0} selected={selected} busy={busy} needsModel={needsModel} error={error}
        onChange={patch} onStart={(resume) => void start(resume)} />;
  const composer = <AgentComposer key={runtime?.controller.id ?? "setup"} workspaceId={workspace.id} viewId={view.id} root={state.cwd ?? workspace.path} agentLabel={services.sessions.get(runtime?.providerId ?? selected ?? "")?.label ?? "the agent"}
    state={{ ...state, providerId: selected }} session={session} canLaunch={Boolean(providers.find((p) => p.id === selected)?.available)}
    planning={Boolean(providers.find((p) => p.id === (runtime?.providerId ?? selected))?.capabilities?.planning)}
    onCollapse={() => patch({ composerCollapsed: true })} />;

  const classes = `agent-view ${embedded ? "is-embedded" : ""}`;
  if (state.composerCollapsed) return <section className={`${classes} is-composer-collapsed`} aria-label="Agent session">
    <div className="agent-display">{top}</div>
    <div className="composer-collapsed">
      {session && <span className={`session-pill tone-${session.display.tone}`}><span className="status-dot" />{session.display.label}</span>}
      <Button className="strip-button" onPress={() => patch({ composerCollapsed: false })}><ChevronUpIcon size={13} />Show composer</Button>
    </div>
  </section>;

  const split = Math.min(100 - composerMinimum, Math.max(25, typeof state.split === "number" ? state.split : 62));
  return <section ref={layoutRef} className={classes} aria-label="Agent session">
    <Group orientation="vertical" onLayoutChanged={({ display: height = split }) => { if (Math.abs(height - split) > .01) patch({ split: height }); }}>
      <Panel id="display" className="agent-display" defaultSize={`${split}%`} minSize="25%">{top}</Panel>
      <Separator className="dock-resize" aria-label="Composer height"><span /></Separator>
      <Panel id="composer" className="agent-composer-panel" defaultSize={`${100 - split}%`} minSize={`${composerMinimum}%`}>{composer}</Panel>
    </Group>
  </section>;
}
