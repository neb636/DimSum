import { savedConversation } from "../../../shared/agent-conversations";
import type { AgentViewState, WorkbenchView } from "../../../shared/models";
import { useAgentRuntimes } from "../../core/agent-runtimes";
import { services } from "../../core/services";
import { AgentIcon } from "../../ui/icons";
import { rememberedHarness, useDefaultHarness } from "./agent-models";
import { useWorkbenchStore } from "../../state/workbench-store";

/** A session's harness mark. Without a view, or before the harness is known, this is the generic agent icon. */
export function AgentViewIcon({ size, view }: { size?: number; view?: WorkbenchView }) {
  const remembered = useWorkbenchStore((state) => rememberedHarness(state.workspaces, view?.workspaceId));
  const fallback = useDefaultHarness((state) => (remembered && state.available.includes(remembered) ? remembered : state.id));
  const running = useAgentRuntimes((state) => (view ? state.sessions[view.id]?.providerId : undefined));
  const viewState = view?.state as AgentViewState | undefined;
  const harness = running ?? savedConversation(viewState)?.providerId ?? viewState?.providerId ?? fallback;
  const Mark = (view && harness && services.sessions.get(harness)?.icon) || AgentIcon;
  return <Mark size={size} />;
}
