import { useState, type CSSProperties } from "react";
import { Switch } from "react-aria-components";
import { services } from "../../core/services";
import { Button } from "../../ui/controls";
import { PlusIcon } from "../../ui/icons";
import { useContributions } from "../../core/registry";
import { updatePreferences, usePreferences } from "../../state/preferences";
import { useAgentProviders } from "../agent/agent-providers";
import { ExtensionTag } from "../agent/ExtensionTag";
import { HarnessArt } from "../agent/HarnessArt";
import { AddCliDialog } from "../extensions/AddCliDialog";
import { RecordAgainLink } from "../extensions/RecordAgainLink";

/** One row per harness: its mark, whether its CLI is installed, and a switch that offers it for new sessions. */
export function AiProvidersSettings() {
  useContributions();
  const [adding, setAdding] = useState(false);
  const harnesses = useAgentProviders().items?.filter((provider) => services.sessions.get(provider.id)?.kind === "agent");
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
            <span className="provider-name">{harness.label}{harness.source === "extension" && <ExtensionTag />}</span>
            <span className="provider-help">{harness.available ? `${harness.vendor}. ${enabled ? "Offered when you start a session." : "Turned off: not offered for new sessions."}` : harness.reason ?? "Its CLI was not found on this computer."}</span>
            {harness.available && harness.note && <span className="provider-help">{harness.note}{harness.recordAgain && <RecordAgainLink folder={harness.recordAgain} />}</span>}
          </div>
          <span className={`provider-status ${harness.available ? "is-ready" : "is-missing"}`}><span className="provider-status-dot" aria-hidden="true" />{harness.available ? "Ready" : "Not installed"}</span>
          <Switch className="provider-switch" aria-label={`Use ${harness.label}`} isSelected={enabled} onChange={(value) => setEnabled(harness.id, value)}>
            <span className="switch-track" aria-hidden="true"><span className="switch-thumb" /></span>
          </Switch>
        </li>;
      })}
    </ul>
    <div className="provider-add">
      <p>Another agent CLI can be connected as an extension, which an agent builds for you.</p>
      <Button onPress={() => setAdding(true)}><PlusIcon size={14} />Add a CLI…</Button>
    </div>
    {adding && <AddCliDialog close={() => setAdding(false)} />}
    <p className="provider-footnote">Turning a harness off leaves it out of the session launcher and the Default CLI for built-in AI. Saved conversations still resume in the harness they ran in.{harnesses.some((harness) => harness.source === "extension") && " To stop loading one that an extension adds, use Extensions."}</p>
  </div>;
}
