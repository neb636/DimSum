import { useMemo, useState } from "react";
import { Button as AriaButton } from "react-aria-components";
import type { AgentTurn } from "../../../shared/models";
import type { AgentRuntime } from "../../core/agent-runtimes";
import { services } from "../../core/services";
import { usageSummary } from "../session-usage/usage-summary";
import { clock, duration, nameAndFolder, sessionChanges, type FeedGroup } from "./activity-feed";
import { modelLabel } from "./agent-models";
import { Lines } from "./SessionOverview";
import type { SessionScope } from "./session-scope";

/** Files listed before "Show all". */
const FILES_SHOWN = 12;

/** How long the agent has worked, in finished turns. */
export function WorkedTime({ turns }: { turns: AgentTurn[] }) {
  return duration(turns.reduce((sum, turn) => sum + ((turn.endedAt ?? turn.startedAt) - turn.startedAt), 0));
}

/** The whole session at a glance: its figures, every file it changed, and its prompts to jump to. */
export function SessionDetails({ turns, groups, runtime, scope, onJump, onOpenFile }: {
  turns: AgentTurn[];
  groups: FeedGroup[];
  runtime: AgentRuntime;
  scope: SessionScope;
  /** Shows a stretch of the session in the overview. */
  onJump: (groupId: string) => void;
  /** A file was opened from here: what holds the details may close. */
  onOpenFile?: () => void;
}) {
  const [allFiles, setAllFiles] = useState(false);
  const finished = turns.filter((turn) => turn.outcome);
  const files = useMemo(() => sessionChanges(turns), [turns]);
  // Only the latest turns are kept: the count comes from the newest one's number, the sums from those kept.
  const total = turns.at(-1)?.index ?? 0;
  const usage = runtime.usage && usageSummary(runtime.usage);
  const prompts = groups.filter((group) => group.prompt);
  return <div className="session-details">
    <section aria-label="Session figures">
      <dl className="activity-stats">
        <div><dt>Turns</dt><dd>{total}</dd></div>
        <div><dt>Working time</dt><dd>{finished.length ? <WorkedTime turns={finished} /> : "—"}</dd></div>
        {usage && <div><dt>{runtime.usage?.cost ? "Cost" : "Used"}</dt><dd>{usage}</dd></div>}
        <div><dt>{runtime.settings === undefined ? "Harness" : "Model"}</dt><dd title={runtime.provider.label}>{runtime.settings === undefined ? runtime.provider.label : modelLabel(runtime.providerId, runtime.settings)}</dd></div>
      </dl>
      {turns.length < total && <p className="activity-fine">Files and working time cover the last {turns.length} turns.</p>}
    </section>
    <section aria-label="Changed files">
      <h3>Changed files{files.length > 0 && <span>{files.length}</span>}</h3>
      {files.length === 0 ? <p className="activity-fine">None yet.</p> : <ul className="session-files">
        {(allFiles ? files : files.slice(0, FILES_SHOWN)).map((change) => {
          const [name, folder] = nameAndFolder(change.path);
          return <li key={change.path}>
            <AriaButton className={`session-file is-${change.kind}`} isDisabled={change.kind === "deleted"} aria-label={`${change.path}, ${change.kind}`} onPress={() => {
              onOpenFile?.();
              void services.commands.execute("file.open", { workspaceId: scope.workspaceId, root: scope.root, path: change.path, preview: true });
            }}>
              <span className="session-file-name" title={change.path}><span>{name}</span>{folder && <small>{folder}</small>}</span>
              {change.kind === "modified" ? <Lines added={change.additions} removed={change.deletions} /> : <span className="session-file-kind">{change.kind === "added" ? "New" : "Deleted"}</span>}
            </AriaButton>
          </li>;
        })}
      </ul>}
      {files.length > FILES_SHOWN && <AriaButton className="activity-more" aria-expanded={allFiles} onPress={() => setAllFiles(!allFiles)}>{allFiles ? "Show fewer" : `Show all ${files.length}`}</AriaButton>}
    </section>
    <section aria-label="Your prompts">
      <h3>Your prompts{prompts.length > 0 && <span>{prompts.length}</span>}</h3>
      {prompts.length === 0 ? <p className="activity-fine">None yet.</p> : <ol className="session-prompts">
        {prompts.map((group) => <li key={group.id}>
          <AriaButton className="session-prompt" onPress={() => onJump(group.id)}>
            <span title={group.prompt!.text}>{group.prompt!.text}</span><time dateTime={new Date(group.at).toISOString()}>{clock(group.at)}</time>
          </AriaButton>
        </li>)}
      </ol>}
    </section>
  </div>;
}
