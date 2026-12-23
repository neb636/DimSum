import { useEffect, useState } from "react";
import { Dialog, DialogTrigger, Popover } from "react-aria-components";
import type { WidgetProps } from "@dimsum/sdk";
import type { AgentViewState } from "../../../shared/models";
import { useAgentRuntimes } from "../../core/agent-runtimes";
import { services } from "../../core/services";
import { useWorkbenchStore } from "../../state/workbench-store";
import { Button } from "../../ui/controls";
import { CheckIcon, ListChecksIcon } from "../../ui/icons";
import { agentProviderName } from "../agent/agent-providers";
import { patchComposer, setPromptSelections } from "../agent/composer-state";
import { REVIEW_ID, REVIEW_OVERRIDE } from "./options";

export function ReviewStatus({ workspaceId, viewId }: WidgetProps) {
  const session = useAgentRuntimes((s) => s.sessions[viewId ?? ""]);
  const review = session?.status?.review;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!review?.startedAt) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [review?.startedAt]);
  if (!workspaceId || !viewId || !review) return null;
  const { settings, phase, message, round, startedAt, elapsedMs, findings, files } = review;
  const seconds = Math.floor((elapsedMs + (startedAt ? Math.max(0, now - startedAt) : 0)) / 1000);
  const active = phase === "running" || phase === "requested";
  const title = phase === "running" ? `Review ${round}/${settings.rounds} · ${seconds}s` :
    phase === "clean" ? "Review clean" : phase === "partial" ? "Partial review" : phase === "stale" ? "Review outdated" :
    phase === "skipped" ? "Review skipped" : phase === "failed" ? "Review failed" : message;
  const workspace = () => useWorkbenchStore.getState().workspaces.find((w) => w.id === workspaceId);
  const currentView = () => workspace()?.views.find((v) => v.id === viewId)?.state as AgentViewState | undefined;
  return <DialogTrigger>
    <Button className="strip-button review-status" aria-label={"Adversarial review · " + title}>
      {phase === "clean" ? <CheckIcon size={13} /> : <ListChecksIcon size={13} />}<span>{title}</span>
    </Button>
    <Popover className="wb-popover review-results" placement="top end">
      <Dialog aria-label="Adversarial review results">
        {({ close }) => <>
          <h3>Adversarial review</h3>
          <p>{[agentProviderName(settings.providerId), settings.model, settings.effort].filter(Boolean).join(" · ")}</p>
          <strong role="status">{message}</strong>
          <p>Round {round} of {settings.rounds} · {seconds}s · {files} {files === 1 ? "file" : "files"}</p>
          {active && <Button onPress={() => window.workbench.agent.cancelReview(session.controller.id)}>Cancel review</Button>}
          {phase === "missed" && <Button onPress={() => {
            const target = { workspaceId, viewId };
            const view = currentView();
            setPromptSelections(target, { ...view?.promptSelections, [REVIEW_ID]: true, [REVIEW_OVERRIDE]: JSON.stringify(settings) });
            patchComposer(target, { draft: view?.draft || "Review this session’s changes and fix confirmed issues.", intent: "default" });
            close();
          }}>Prepare review prompt</Button>}
          {findings.length > 0 && phase !== "findings" && phase !== "partial" && <p>Earlier findings</p>}
          {findings.map((issue, index) => <article key={index}>
            <strong>{issue.severity} · {issue.title}</strong>
            <Button className="link-button" onPress={() => {
              close();
              void services.commands.execute("file.open", { workspaceId, root: currentView()?.cwd ?? workspace()?.path, path: issue.path, line: issue.line, preview: true });
            }}>{issue.path}:{issue.line}</Button>
            <p>{issue.evidence}</p>
            <p>{issue.fix}</p>
          </article>)}
        </>}
      </Dialog>
    </Popover>
  </DialogTrigger>;
}
