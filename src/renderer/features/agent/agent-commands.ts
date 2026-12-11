import { services } from "../../core/services";
import { useWorkbenchStore } from "../../state/workbench-store";

const RESULT_LIMIT = 1024 * 1024;

/**
 * Answers agent sessions' `dimsum command` calls, which main passes to the window that owns the session: the commands
 * registered with `agents: true` in the session's workspace (and global ones), and running one of them.
 */
export function serveAgentCommands(): () => void {
  return window.workbench.agentCommands.serve(async (request) => {
    const workspace = useWorkbenchStore.getState().workspaces.find((item) => item.views.some((view) => view.id === request.viewId));
    if (!workspace) return { error: "This agent session's view is no longer open." };
    const value = request.action === "list"
      ? services.commands.agentCommands(workspace.id)
      : await services.commands.executeForAgent(request.id, request.args, workspace.id);
    const result = value === undefined ? undefined : JSON.stringify(value);
    if (result !== undefined && result.length > RESULT_LIMIT) return { error: "The command's result is larger than 1 MB." };
    return { result };
  });
}
