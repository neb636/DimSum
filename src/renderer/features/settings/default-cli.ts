import { useEffect, useState } from "react";
import type { AgentProviderInfo } from "../../../shared/models";
import { services } from "../../core/services";
import { usePreferences } from "../../state/preferences";
import { useWorkbenchStore } from "../../state/workbench-store";

/** CLIs capable of running built-in AI actions and not turned off, with the user's choice or the first installed. */
export function useDefaultCli(): { agents: AgentProviderInfo[]; current?: AgentProviderInfo } {
  const chosen = useWorkbenchStore((state) => state.defaultAgentProviderId);
  const { disabledAgentProviders: disabled } = usePreferences();
  const [capable, setAgents] = useState<AgentProviderInfo[]>([]);
  const agents = capable.filter((agent) => !disabled.includes(agent.id));
  useEffect(() => {
    let active = true;
    window.workbench.agent.providers()
      .then((providers) => { if (active) setAgents(providers.filter((provider) => provider.supportsInternalAi && services.sessions.get(provider.id)?.kind === "agent")); })
      .catch(() => undefined);
    return () => { active = false; };
  }, []);
  return { agents, current: agents.find((agent) => agent.id === chosen) ?? agents.find((agent) => agent.available) };
}

/** The Default CLI id to send with a built-in AI request: the person's choice unless it is turned off, when DimSum picks one that is on. */
export function chosenDefaultCli(chosen: string | undefined, disabled: readonly string[]): string | undefined {
  return chosen && !disabled.includes(chosen) ? chosen : undefined;
}
