import { useEffect, useState } from "react";
import type { TerminalSessionController } from "../../core/session-provider-registry";
import { services } from "../../core/services";
import { useWorkbenchStore } from "../../state/workbench-store";
import { TerminalSurface } from "../terminal/TerminalSurface";
import { onTaskOutput, useTaskRuns } from "./task-store";

/**
 * A run's output as a read-only terminal: the screen so far from the main process, then what follows. Typing goes
 * nowhere (a task takes no input); resizing the view resizes the run's terminal, so its progress lines fit.
 */
function taskOutputController(runId: string): TerminalSessionController {
  const exitListeners = new Set<(code: number) => void>();
  let exitCode: number | undefined;
  const offRuns = useTaskRuns.subscribe((state) => {
    const code = state.runs[runId]?.exitCode;
    if (code === undefined || exitCode !== undefined) return;
    exitCode = code;
    exitListeners.forEach((listener) => listener(code));
  });
  return {
    id: runId,
    kind: "terminal",
    input: () => undefined,
    resize: (cols, rows) => window.workbench.tasks.resize(runId, cols, rows),
    attach: (onSnapshot, onData, onError) => {
      let active = true;
      let sequence: number | undefined;
      const pending: { sequence: number; data: string }[] = [];
      const consume = (event: { sequence: number; data: string }) => {
        if (!active) return;
        if (sequence === undefined) { pending.push(event); return; }
        if (event.sequence <= sequence) return;
        sequence = event.sequence;
        onData(event.data);
      };
      const offOutput = onTaskOutput(runId, consume);
      void window.workbench.tasks.attach(runId).then((snapshot) => {
        if (!active) return;
        onSnapshot({ sessionId: runId, sequence: snapshot.sequence, screen: snapshot.screen, cols: snapshot.cols, rows: snapshot.rows });
        sequence = snapshot.sequence;
        pending.splice(0).forEach(consume);
      }).catch((error: unknown) => { if (active) onError(error instanceof Error ? error.message : String(error)); });
      return () => { active = false; offOutput(); };
    },
    onExit: (listener) => {
      exitListeners.add(listener);
      const code = exitCode ?? useTaskRuns.getState().runs[runId]?.exitCode;
      if (code !== undefined) { exitCode = code; listener(code); }
      return () => exitListeners.delete(listener);
    },
    dispose: () => { offRuns(); exitListeners.clear(); },
    terminate: () => undefined,
  };
}

/** `workspaceId`: the workspace the output is shown in, for its links; the active one when absent. */
export function TaskOutput({ runId, workspaceId }: { runId: string; workspaceId?: string }) {
  const [controller, setController] = useState<TerminalSessionController>();
  useEffect(() => {
    const next = taskOutputController(runId);
    setController(next);
    return () => next.dispose();
  }, [runId]);
  const root = useTaskRuns((state) => state.runs[runId]?.root);
  const activeWorkspace = useWorkbenchStore((state) => state.activeWorkspaceId);
  const owner = workspaceId ?? activeWorkspace ?? "";
  const openPath = (path: string, line?: number) => void services.commands.execute("file.open", { workspaceId: owner, root, path, line, preview: true });
  return <div className="terminal-card task-output">
    {controller?.id === runId && <TerminalSurface controller={controller} workspaceId={owner} root={root} onOpenPath={root ? openPath : undefined} />}
  </div>;
}
