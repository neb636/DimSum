import type { ProgramStatus } from "../../shared/program-status";
import type { ViewStatus } from "./view-status";

/** A program's own report of what it is doing (OSC 7501), as the status on its tab and sidebar row. */
export function programViewStatus(status: ProgramStatus | undefined): ViewStatus | undefined {
  if (!status) return undefined;
  const percent = status.progress !== undefined ? { detail: `${status.progress}%` } : {};
  switch (status.state) {
    case "working": return { label: status.message ?? "Working", tone: "working", ...percent };
    case "blocked": return { label: status.message ?? (status.kind === "permission" ? "Asks for permission" : status.kind === "auth" ? "Asks you to sign in" : "Waiting for you"), tone: "attention" };
    case "done": return { label: status.message ?? "Done", tone: "ready" };
    case "error": return { label: status.message ?? "Failed", tone: "error" };
    case "idle": return { label: status.message ?? "Idle", tone: "idle" };
  }
}
