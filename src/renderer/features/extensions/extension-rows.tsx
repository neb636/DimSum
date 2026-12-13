import type { ReactNode } from "react";
import { Switch } from "react-aria-components";
import { APP_DIR, EXTENSIONS_DIR } from "../../../shared/app-identity";
import type { Workspace } from "../../../shared/models";
import { errorMessage } from "../../core/errors";
import { useActiveExtensions, type ExtensionRecord } from "../../extensions/host";
import { setExtensionEnabled, trustWorkspaceExtensions, type InstalledExtension } from "../../extensions/workspace-extensions";
import { Button } from "../../ui/controls";

const STATE_LABEL: Record<InstalledExtension["state"], string> = {
  "needs-trust": "Waiting for trust", disabled: "Off", loading: "Starting…", active: "Running", failed: "Failed",
};

/** One installed extension: its name, what it is doing, and its switch. `onProblem` hears why a switch couldn't be saved. */
export function ExtensionRow({ item, icon, onProblem }: { item: InstalledExtension; icon?: ReactNode; onProblem: (problem: string) => void }) {
  const title = useActiveExtensions((state) => state.records[item.key]?.title) ?? item.name;
  const toggle = (on: boolean) => void setExtensionEnabled(item, on).then((failure) => onProblem(failure ?? ""), (error: unknown) => onProblem(errorMessage(error)));
  return <li className="extension-row">
    {icon}
    <div className="extension-row-copy">
      <span className="extension-row-title">{title}</span>
      <small className={`extension-state is-${item.state}`}>{STATE_LABEL[item.state]} · {item.entry}</small>
      {item.error && <pre className="extension-error-text" role="alert">{item.error}</pre>}
    </div>
    {item.state !== "needs-trust" && <Switch className="instruction-row-switch" aria-label={`${title} on`} isSelected={!item.disabled} onChange={toggle}>
      <span className="switch-track" aria-hidden="true"><span className="switch-thumb" /></span>
    </Switch>}
  </li>;
}

/** A built-in extension: always on, so it has no switch. */
export function BuiltinRow({ record, icon }: { record: ExtensionRecord; icon?: ReactNode }) {
  return <li className="extension-row">
    {icon}
    <div className="extension-row-copy"><span className="extension-row-title">{record.title}</span><small>{record.description}</small></div>
  </li>;
}

/** Asks for trust when the workspace's own extensions wait for it. */
export function TrustNotice({ workspace, own, onProblem }: { workspace: Workspace; own: InstalledExtension[]; onProblem: (problem: string) => void }) {
  const waiting = own.filter((item) => item.state === "needs-trust");
  if (!waiting.length) return null;
  return <div className="extension-trust" role="note">
    <p>{workspace.name} has {waiting.length === 1 ? "an extension" : `${waiting.length} extensions`} in {APP_DIR}/{EXTENSIONS_DIR}. Extensions run inside this app with the same access it has, so only trust workspaces you know.</p>
    <Button className="primary-button" onPress={() => void trustWorkspaceExtensions(workspace).catch((error: unknown) => onProblem(errorMessage(error)))}>Trust workspace</Button>
  </div>;
}
