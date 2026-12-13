import type { AgentProviderInfo } from "../../../shared/models";
import { services } from "../../core/services";
import { Button } from "../../ui/controls";
import { openSettings } from "../settings/settings-dialog";
import { RecordAgainLink } from "../extensions/RecordAgainLink";
import { agentProviderName, missingProviderReason } from "./agent-providers";
import { emptyComposerRuntime, useComposerState } from "./composer-state";
import { ExtensionTag } from "./ExtensionTag";

/** Stands in for the terminal of a saved conversation until the person brings it back. */
export function SessionResume({ workspaceId, viewId, location, providerId, provider, discovered }: {
  workspaceId: string;
  viewId: string;
  location: string;
  /** The harness the conversation ran in. */
  providerId: string;
  /** Undefined while the installed CLIs are still being checked, or when an extension added it and no longer does. */
  provider?: AgentProviderInfo;
  /** The installed CLIs have been checked. */
  discovered: boolean;
}) {
  const { launching, resumeError } = useComposerState((s) => s.views[viewId] ?? emptyComposerRuntime);
  const target = { workspaceId, viewId };
  const missing = discovered && !provider;
  return <section className="session-launcher" aria-label="Resume agent session">
    <div className="launcher-heading">
      <h2>Resume this session</h2>
      <p>{missing ? "The conversation is kept. It can be resumed once its harness is back." : "The CLI closed with the app. Resume to pick the conversation up where it left off."}</p>
    </div>
    <dl className="launcher-fields">
      <dt>Harness</dt>
      <dd className="launcher-harness"><span>{discovered ? provider?.label ?? agentProviderName(providerId) : "Checking…"}</span>{(missing || provider?.source === "extension") && <ExtensionTag />}</dd>
      <dt>Location</dt>
      <dd><code className="launcher-location">{location}</code></dd>
    </dl>
    {missing && <p className="launcher-note" role="status">{missingProviderReason(providerId)}</p>}
    {provider && !provider.available && <p className="launcher-note">{provider.reason}</p>}
    {provider?.available && provider.note && <p className="launcher-note" role="status">{provider.note}{provider.recordAgain && <RecordAgainLink folder={provider.recordAgain} />}</p>}
    {resumeError && <p role="alert" className="agent-error">{resumeError}</p>}
    <div className="launcher-actions">
      <Button isDisabled={launching} onPress={() => void services.commands.execute("agent.session.forget", target)}>Start new session</Button>
      {missing ? <Button className="primary-button" onPress={() => openSettings("extensions")}>Open Extensions</Button>
        : <Button className="primary-button" isDisabled={launching || !provider?.available} onPress={() => void services.commands.execute("agent.session.resume", target)}>{launching ? "Resuming…" : "Resume session"}</Button>}
    </div>
  </section>;
}
