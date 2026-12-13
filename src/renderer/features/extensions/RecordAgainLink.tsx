import { useState } from "react";
import { Button as AriaButton } from "react-aria-components";
import { errorMessage } from "../../core/errors";

/** Beside a note about a CLI version an extension wasn't tested with: records the CLI again, which settles the note. */
export function RecordAgainLink({ folder }: { folder: string }) {
  const [problem, setProblem] = useState("");
  const record = () => { setProblem(""); void window.workbench.packages.record(folder).catch((error: unknown) => setProblem(errorMessage(error))); };
  return <> <AriaButton className="launcher-link" onPress={record}>Record it again…</AriaButton>{problem && <span role="alert"> {problem}</span>}</>;
}
