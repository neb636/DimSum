import { useMemo, useState, type ReactNode } from "react";
import { Button as AriaButton, Dialog, DialogTrigger, Popover } from "react-aria-components";
import type { AgentTurn } from "../../../shared/models";
import type { AgentRuntime } from "../../core/agent-runtimes";
import { services } from "../../core/services";
import { usageSummary } from "../session-usage/usage-summary";
import { clock, duration, lineTotals, nameAndFolder, plural, sessionChanges, type FeedGroup } from "./activity-feed";
import { modelLabel } from "./agent-models";
import { Lines } from "./SessionOverview";
import type { SessionScope } from "./session-scope";

/** The whole session in one line, under its overview or terminal: its figures, and the files it changed and its prompts, each opening a list. */
export function SessionStatusline({ turns, groups, runtime, scope, onJump }: {
  turns: AgentTurn[];
  groups: FeedGroup[];
  runtime: AgentRuntime;
  scope: SessionScope;
  /** Shows a stretch of the session in the overview. */
  onJump: (groupId: string) => void;
}) {
  const finished = turns.filter((turn) => turn.outcome);
  const files = useMemo(() => sessionChanges(turns), [turns]);
  const lines = lineTotals(files);
  // Only the latest turns are kept: the count comes from the newest one's number, the sums from those kept.
  const total = turns.at(-1)?.index ?? 0;
  const partial = turns.length < total ? `Covers the last ${turns.length} turns.` : undefined;
  const usage = runtime.usage && usageSummary(runtime.usage);
  const prompts = groups.filter((group) => group.prompt);
  const model = runtime.settings === undefined ? runtime.provider.label : modelLabel(runtime.providerId, runtime.settings);
  return <div className="session-statusline" role="group" aria-label="Session details">
    <span className="session-statusline-model" title={model === runtime.provider.label ? model : `${runtime.provider.label}: ${model}`}>{model}</span>
    {total > 0 && <span>{plural(total, "turn")}</span>}
    {finished.length > 0 && <span className="is-extra" title={["Working time.", partial].filter(Boolean).join(" ")}>
      {duration(finished.reduce((sum, turn) => sum + ((turn.endedAt ?? turn.startedAt) - turn.startedAt), 0))}
    </span>}
    {usage && <span className="is-extra">{usage}</span>}
    {files.length > 0 && <StatuslineList title="Changed files" label={<>{plural(files.length, "file")}{lines && <> <Lines {...lines} /></>}</>}>
      {(close) => <>
        {partial && <p className="activity-fine">{partial}</p>}
        <ul className="session-files">
          {files.map((change) => {
            const [name, folder] = nameAndFolder(change.path);
            return <li key={change.path}>
              <AriaButton className={`session-file is-${change.kind}`} isDisabled={change.kind === "deleted"} aria-label={`${change.path}, ${change.kind}`} onPress={() => {
                close();
                void services.commands.execute("file.open", { workspaceId: scope.workspaceId, root: scope.root, path: change.path, preview: true });
              }}>
                <span className="session-file-name" title={change.path}><span>{name}</span>{folder && <small>{folder}</small>}</span>
                {change.kind === "modified" ? <Lines added={change.additions} removed={change.deletions} /> : <span className="session-file-kind">{change.kind === "added" ? "New" : "Deleted"}</span>}
              </AriaButton>
            </li>;
          })}
        </ul>
      </>}
    </StatuslineList>}
    {prompts.length > 0 && <StatuslineList title="Your prompts" label={plural(prompts.length, "prompt")}>
      {(close) => <ol className="session-prompts">
        {prompts.map((group) => <li key={group.id}>
          <AriaButton className="session-prompt" onPress={() => { close(); onJump(group.id); }}>
            <span title={group.prompt!.text}>{group.prompt!.text}</span><time dateTime={new Date(group.at).toISOString()}>{clock(group.at)}</time>
          </AriaButton>
        </li>)}
      </ol>}
    </StatuslineList>}
  </div>;
}

/** A figure in the line that opens the list behind it. */
function StatuslineList({ title, label, children }: { title: string; label: ReactNode; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  return <span>
    <DialogTrigger isOpen={open} onOpenChange={setOpen}>
      <AriaButton className="session-statusline-button">{label}</AriaButton>
      <Popover className="wb-popover session-details-popover" placement="top start">
        <Dialog aria-label={title} className="session-details"><h3>{title}</h3>{children(() => setOpen(false))}</Dialog>
      </Popover>
    </DialogTrigger>
  </span>;
}
