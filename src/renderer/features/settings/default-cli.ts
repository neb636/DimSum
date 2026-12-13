import type { AgentProviderInfo } from "../../../shared/models";
import { services } from "../../core/services";
import { usePreferences } from "../../state/preferences";
import { useWorkbenchStore } from "../../state/workbench-store";
import { useAgentProviders } from "../agent/agent-providers";

/** CLIs capable of running built-in AI actions and not turned off, with the user's choice or the first installed built-in one. */
export function useDefaultCli(): { agents: AgentProviderInfo[]; current?: AgentProviderInfo } {
  const chosen = useWorkbenchStore((state) => state.defaultAgentProviderId);
  const { disabledAgentProviders: disabled } = usePreferences();
  const { items = [] } = useAgentProviders();
  const agents = items.filter((provider) => provider.supportsInternalAi && services.sessions.get(provider.id)?.kind === "agent" && !disabled.includes(provider.id));
  return { agents, current: agents.find((agent) => agent.id === chosen) ?? agents.find((agent) => agent.available && agent.source === "builtin") };
}

/** A CLI choice to send with a built-in AI request, provided the person hasn't turned it off. */
export function enabledCliChoice(chosen: string | undefined, disabled: readonly string[]): string | undefined {
  return chosen && !disabled.includes(chosen) ? chosen : undefined;
}
