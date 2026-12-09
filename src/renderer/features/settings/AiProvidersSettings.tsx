import { useEffect, useState, type CSSProperties } from "react";
import { Switch } from "react-aria-components";
import type { AgentProviderInfo } from "../../../shared/models";
import { services } from "../../core/services";
import { useContributions } from "../../core/registry";
import { updatePreferences, usePreferences } from "../../state/preferences";
import { HarnessArt } from "../agent/HarnessArt";

/** Every agent harness DimSum knows, kept current as CLIs are installed or removed. */
function useAgentHarnesses(): AgentProviderInfo[] | undefined {
  const [harnesses, setHarnesses] = useState<AgentProviderInfo[]>();
  useEffect(() => {
    let active = true;
    const keep = (providers: AgentProviderInfo[]) => { if (active) setHarnesses(providers.filter((provider) => services.sessions.get(provider.id)?.kind === "agent")); };
    window.workbench.agent.providers().then(keep).catch(() => undefined);
    const off = window.workbench.agent.onProvidersChanged(keep);
    return () => { active = false; off(); };
  }, []);
  return harnesses;
}

/** One row per harness: its mark, whether its CLI is installed, and a switch that offers it for new sessions. */
export function AiProvidersSettings() {
  useContributions();
  const harnesses = useAgentHarnesses();
  const { disabledAgentProviders: disabled } = usePreferences();
  const setEnabled = (id: string, enabled: boolean) => updatePreferences({ disabledAgentProviders: enabled ? disabled.filter((item) => item !== id) : [...disabled, id] });
  if (!harnesses) return <p className="settings-notice">Checking installed harnesses…</p>;
  return <div className="settings-stack provider-settings">
    <ul className="provider-list" aria-label="AI providers">
      {harnesses.map((harness, index) => {
        const session = services.sessions.get(harness.id);
        const enabled = !disabled.includes(harness.id);
        return <li key={harness.id} className="provider-row" data-enabled={enabled || undefined} style={{ "--provider-stagger": index } as CSSProperties}>
          <HarnessArt mark={session?.icon} size={26} className="is-large" />
          <div className="provider-copy">
            <span className="provider-name">{harness.label}</span>
            <span className="provider-help">{harness.available ? `${session?.description ? `${session.description}. ` : ""}${enabled ? "Offered when you start a session." : "Turned off: not offered for new sessions."}` : harness.reason ?? "Its CLI was not found on this computer."}</span>
          </div>
          <span className={`provider-status ${harness.available ? "is-ready" : "is-missing"}`}><span className="provider-status-dot" aria-hidden="true" />{harness.available ? "Ready" : "Not installed"}</span>
          <Switch className="provider-switch" aria-label={`Use ${harness.label}`} isSelected={enabled} onChange={(value) => setEnabled(harness.id, value)}>
            <span className="switch-track" aria-hidden="true"><span className="switch-thumb" /></span>
          </Switch>
        </li>;
      })}
    </ul>
    <p className="provider-footnote">Turning a harness off leaves it out of the session launcher and the Default CLI for built-in AI. Saved conversations still resume in the harness they ran in.</p>
  </div>;
}
