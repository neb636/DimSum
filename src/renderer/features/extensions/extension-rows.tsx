import { useMemo, type ReactNode } from "react";
import { Switch } from "react-aria-components";
import { APP_DIR, APP_NAME, EXTENSIONS_DIR } from "../../../shared/app-identity";
import type { PackageListing } from "../../../shared/extension-packages";
import type { Workspace } from "../../../shared/models";
import { errorMessage } from "../../core/errors";
import { useContextMenu, type ContextAction } from "../../ui/ContextMenu";
import { useActiveExtensions, type ExtensionRecord } from "../../extensions/host";
import { allowExtension, developExtension, setExtensionEnabled, trustWorkspaceExtensions, type InstalledExtension } from "../../extensions/workspace-extensions";
import { Button } from "../../ui/controls";
import { PuzzleIcon } from "../../ui/icons";
import { providerMark } from "../agent/provider-mark";
import { continueBuilding, removePackage } from "./build-session";
import { openRecordings } from "./recording-store";
import { findingText, hasReview, openReview } from "./review-store";

const STATE_LABEL: Record<InstalledExtension["state"], string> = {
  "needs-trust": "Waiting for trust", "needs-approval": "Waiting for you to allow it", disabled: "Off", loading: "Starting…", active: "Running", failed: "Failed",
};
const stateLabel = ({ state, approval }: InstalledExtension) => approval !== "changed" ? STATE_LABEL[state]
  : state === "active" ? "Running the version you allowed. It has changed since" : "Changed. Waiting for you to allow it";

/** Runs an action on an extension and tells `onProblem` why it failed, or that the last problem is over. */
const attempt = (run: () => Promise<string | undefined | void>, onProblem: (problem: string) => void) =>
  void run().then((failure) => onProblem(failure || ""), (error: unknown) => onProblem(errorMessage(error)));

function OnSwitch({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return <Switch className="instruction-row-switch" aria-label={`${label} on`} isSelected={on} onChange={onChange}>
    <span className="switch-track" aria-hidden="true"><span className="switch-thumb" /></span>
  </Switch>;
}

/** One installed extension: its name, what it is doing, and its switch. `onProblem` hears why an action failed. */
export function ExtensionRow({ item, icon, onProblem }: { item: InstalledExtension; icon?: ReactNode; onProblem: (problem: string) => void }) {
  const title = useActiveExtensions((state) => state.records[item.key]?.title) ?? item.name;
  return <li className="extension-row">
    {icon}
    <div className="extension-row-copy">
      <span className="extension-row-title">{title}</span>
      <small className={`extension-state is-${item.approval ? "waiting" : item.state}`}>{stateLabel(item)} · {item.entry}</small>
      {item.error && <pre className="extension-error-text" role="alert">{item.error}</pre>}
      {item.layer === "user" && !item.disabled && <Switch className="extension-develop" isSelected={Boolean(item.developing)}
        onChange={(on) => attempt(() => developExtension(item, on), onProblem)}>
        <span className="switch-track" aria-hidden="true"><span className="switch-thumb" /></span>
        <span>Develop<small>{item.developing ? `Every edit runs without asking until ${APP_NAME} closes` : "Run edits without asking, for now"}</small></span>
      </Switch>}
    </div>
    {item.approval && <Button className="extension-allow" aria-label={`Allow ${title}`} onPress={() => attempt(() => allowExtension(item), onProblem)}>Allow…</Button>}
    {item.state !== "needs-trust" && <OnSwitch label={title} on={!item.disabled} onChange={(on) => attempt(() => setExtensionEnabled(item, on), onProblem)} />}
  </li>;
}

const PACKAGE_LABEL: Record<PackageListing["state"], string> = {
  draft: "Draft", "needs-recordings": "Checked. Needs recordings of its program", "needs-tests": "Recorded. Hasn't passed its tests", tested: "Tested. Not finished yet",
  "ready-for-review": "Ready for review", reviewing: "Being reviewed", "review-failed": "Failed its review", "needs-review": "Checked. Can't be reviewed", "waiting-for-approval": "Waiting for you to allow it", on: "On", off: "Off", failed: "Failed", stopped: "Stopped",
};
const NEXT_LABEL: Record<NonNullable<PackageListing["next"]>, string> = {
  draft: "The approved version is kept. The folder has a newer draft", "needs-recordings": "The approved version is kept. The newer one needs recordings",
  "needs-tests": "The approved version is kept. The newer one hasn't passed its tests", tested: "The approved version is kept. The newer one passed its tests",
  "ready-for-review": "The approved version is kept. The newer one is ready for review", reviewing: "The approved version is kept. The newer one is being reviewed",
  "review-failed": "The approved version is kept. The newer one failed its review", "needs-review": "The approved version is kept. The newer one can't be reviewed",
  "waiting-for-approval": "The approved version is kept. The newer one waits for you",
};

/** Where the agent that builds it has something to do, and nobody else has. */
const BUILDING: readonly PackageListing["state"][] = ["draft", "needs-recordings", "needs-tests", "tested", "review-failed"];

/** One extension package. The main process decided everything this shows. */
export function PackageRow({ item, icon, onProblem }: { item: PackageListing; icon?: ReactNode; onProblem: (problem: string) => void }) {
  const Mark = useMemo(() => item.icon && providerMark(item.icon), [item.icon]);
  const waiting = item.state === "waiting-for-approval" || item.next === "waiting-for-approval";
  const approved = item.state === "on" || item.state === "off" || item.state === "failed" || item.state === "stopped";
  const reviewable = (item.next ?? item.state) === "ready-for-review";
  const menu = useContextMenu(item.title);
  const actions: ContextAction[] = [
    { id: "continue", label: "Continue building", section: "build", run: () => attempt(() => continueBuilding(item.folder), onProblem) },
    { id: "reveal", label: window.workbench.platform === "darwin" ? "Show in Finder" : "Show in file manager", section: "build", run: () => attempt(() => window.workbench.packages.reveal(item.folder), onProblem) },
    { id: "remove", label: "Remove…", section: "remove", destructive: true, run: () => attempt(() => removePackage(item, Mark ? <Mark size={16} /> : <PuzzleIcon size={16} />), onProblem) },
  ];
  const look = item.state === "on" ? "active" : item.state === "failed" || item.state === "stopped" || item.state === "review-failed" ? "failed" : waiting || reviewable ? "waiting" : item.state;
  return <li className="extension-row">
    {Mark ? <Mark size={15} /> : icon}
    <div className="extension-row-copy">
      <span className="extension-row-title">{item.title}</span>
      <small className={`extension-state is-${look}`}>{[item.kind, PACKAGE_LABEL[item.state], `${EXTENSIONS_DIR}/${item.folder}`].filter(Boolean).join(" · ")}</small>
      {item.next && <small>{NEXT_LABEL[item.next]}.</small>}
      {(item.next ?? item.state) === "needs-review" && <small>This version of {APP_NAME} has no review for this kind of extension, so it can't be turned on.</small>}
      {item.state === "stopped" && <small>It gave no usable answers, so {APP_NAME} stopped using it. Sessions still running in it go on in the terminal. Turn it off and on to try again.</small>}
      {item.error && <pre className="extension-error-text" role="alert">{item.error}</pre>}
      {item.findings.length > 0 && <ul className="extension-findings" aria-label={`What to fix in ${item.title}`}>{item.findings.map((finding, index) => <li key={index}>{findingText(finding)}</li>)}</ul>}
    </div>
    {BUILDING.includes(item.next ?? item.state) && <Button className="extension-allow" aria-label={`Continue building ${item.title}`} onPress={() => attempt(() => continueBuilding(item.folder), onProblem)}>Continue building</Button>}
    {item.records && <Button className="extension-allow" aria-label={`Recordings of ${item.title}`} onPress={() => attempt(() => Promise.resolve().then(() => openRecordings(item.folder, item.title)), onProblem)}>Recordings</Button>}
    {hasReview(item) && <Button className="extension-allow" aria-label={`Review of ${item.title}`} onPress={() => openReview(item.folder)}>{reviewable ? "Review…" : "Review"}</Button>}
    {waiting && <Button className="extension-allow" aria-label={`Allow ${item.title}`} onPress={() => attempt(async () => { await window.workbench.packages.requestApproval(item.folder); }, onProblem)}>Allow…</Button>}
    {approved && <OnSwitch label={item.title} on={item.state !== "off"} onChange={(on) => attempt(() => setExtensionEnabled({ id: item.id, layer: "user" }, on), onProblem)} />}
    {menu.overflow(actions, item.title, "wb-icon-button extension-more")}
    {menu.overlay}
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
