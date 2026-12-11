import { createElement } from "react";
import type { AgentTurn } from "../../../shared/models";
import { errorMessage } from "../../core/errors";
import { showNotification } from "../../core/notifications";
import { confirmDestructive } from "../../ui/confirm";
import { UndoIcon } from "../../ui/icons";

const listed = (paths: string[]) => paths.length <= 5 ? paths.join(", ") : `${paths.slice(0, 5).join(", ")} and ${paths.length - 5} more`;
const files = (count: number) => `${count} file${count === 1 ? "" : "s"}`;

/**
 * Undo for an agent turn, always through the app's own questions: puts the files the turn changed back as they were at
 * its start. A file edited since the turn ended is overwritten only if the person says so. Resolves whether anything
 * was put back.
 */
export async function revertAgentTurn(turn: AgentTurn): Promise<boolean> {
  const changed = turn.changedFiles ?? [];
  if (!turn.outcome || !changed.length || turn.reverted) return false;
  const paths = changed.map((change) => change.path);
  const subject = { icon: createElement(UndoIcon, { size: 16 }), name: `Turn ${turn.index}`, detail: listed(paths) };
  const confirmed = await confirmDestructive({
    title: `Undo turn ${turn.index}?`,
    message: `Puts the ${files(paths.length)} this turn changed back as they were before it.`,
    warning: "What the turn wrote to them is lost. Files it created are deleted. Nothing else in the folder changes.",
    subject, confirmLabel: "Undo turn",
  });
  if (!confirmed) return false;
  try {
    let result = await window.workbench.agent.revertTurn(turn.id, false);
    if (result.conflicts.length) {
      const overwrite = await confirmDestructive({
        title: "Overwrite later edits?",
        message: `${files(result.conflicts.length)} changed again after the turn: ${listed(result.conflicts)}.`,
        warning: "Undoing the turn now also throws away those later edits. Cancel keeps every file as it is.",
        subject, confirmLabel: "Undo anyway",
      });
      if (!overwrite) return false;
      result = await window.workbench.agent.revertTurn(turn.id, true);
    }
    showNotification({ title: `Turn ${turn.index} undone`, body: `${files(result.restored.length)} put back.`, tone: "success" });
    return result.restored.length > 0;
  } catch (error) {
    showNotification({ title: `Couldn't undo turn ${turn.index}`, body: errorMessage(error), tone: "error" });
    return false;
  }
}
