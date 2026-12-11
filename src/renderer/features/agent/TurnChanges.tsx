import { Dialog, DialogTrigger, Popover } from "react-aria-components";
import type { AgentTurn } from "../../../shared/models";
import { useAgentTurns } from "../../core/agent-turns";
import { services } from "../../core/services";
import { Button } from "../../ui/controls";
import { FileIcon, UndoIcon } from "../../ui/icons";
import { revertAgentTurn } from "./turn-actions";

const NONE: AgentTurn[] = [];
const KIND = { added: "Added", modified: "Changed", deleted: "Deleted" } as const;

/** What the session's last finished turn changed, with Undo: the agent view's own use of turns and checkpoints. */
export function TurnChanges({ workspaceId, viewId, root }: { workspaceId: string; viewId: string; root: string }) {
  const turns = useAgentTurns((state) => state.views[viewId] ?? NONE);
  const turn = [...turns].reverse().find((item) => item.outcome);
  const changed = turn?.changedFiles ?? [];
  if (!turn || !changed.length) return null;
  const label = `${changed.length} file${changed.length === 1 ? "" : "s"} changed`;
  return <DialogTrigger>
    <Button className="strip-button turn-changes" aria-label={`Turn ${turn.index}: ${label}${turn.reverted ? ", undone" : ""}`}>
      <FileIcon size={13} />{turn.reverted ? `Turn ${turn.index} undone` : label}
    </Button>
    <Popover className="wb-popover turn-changes-popover" placement="top end">
      <Dialog aria-label={`Changes in turn ${turn.index}`}>
        {({ close }) => <>
          <h3>Changes in turn {turn.index}</h3>
          <ul className="turn-changes-list">
            {changed.map((change) => <li key={change.path}>
              <Button className="turn-change" isDisabled={change.kind === "deleted"} onPress={() => {
                close();
                void services.commands.execute("file.open", { workspaceId, root, path: change.path, preview: true });
              }}><span className={`turn-change-kind is-${change.kind}`}>{KIND[change.kind]}</span><span className="turn-change-path">{change.path}</span></Button>
            </li>)}
          </ul>
          {!turn.reverted && <Button onPress={() => { close(); void revertAgentTurn(turn); }}><UndoIcon size={13} />Undo turn</Button>}
        </>}
      </Dialog>
    </Popover>
  </DialogTrigger>;
}
