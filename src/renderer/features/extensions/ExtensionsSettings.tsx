import { useEffect, useState } from "react";
import { Menu, MenuItem, MenuTrigger, Popover } from "react-aria-components";
import { APP_DIR, EXTENSIONS_DIR } from "../../../shared/app-identity";
import { useWorkbenchStore } from "../../state/workbench-store";
import { Button } from "../../ui/controls";
import { ChevronDownIcon, FolderIcon, LayersIcon, PuzzleIcon } from "../../ui/icons";
import { useSettingsDialog } from "../settings/settings-dialog";
import { SettingsCard } from "../settings/settings-ui";
import { AddCliDialog } from "./AddCliDialog";
import { useExtensionGroups } from "./extension-groups";
import { BuiltinRow, ExtensionRow, PackageRow, TrustNotice } from "./extension-rows";
import { useReviewPage } from "./review-store";
import { ReviewPage } from "./ReviewPage";

const back = () => useReviewPage.setState({ folder: undefined });

/** Settings › Extensions: everything that adds to DimSum, wherever it comes from, with a switch for what can be turned off. */
export function ExtensionsSettings({ workspaceId }: { workspaceId: string }) {
  const workspace = useWorkbenchStore((state) => state.workspaces.find((item) => item.id === workspaceId));
  const { user, packages, own, builtins } = useExtensionGroups(workspace);
  const [problem, setProblem] = useState("");
  const [adding, setAdding] = useState(false);
  const reviewed = useReviewPage((state) => packages.find((item) => item.folder === state.folder));
  const icon = <PuzzleIcon size={15} />;
  // Opened again later, Settings starts with the list.
  useEffect(() => () => { if (!useSettingsDialog.getState().open) back(); }, []);
  if (reviewed) return <ReviewPage key={reviewed.folder} item={reviewed} onBack={back} />;
  return <div className="settings-stack extension-settings">
    {problem && <p className="agent-error" role="alert">{problem}</p>}
    {adding && <AddCliDialog close={() => setAdding(false)} />}
    <SettingsCard title="Yours, everywhere" description={`From ~/${APP_DIR}/${EXTENSIONS_DIR}. They run in every workspace, once you allow them, and ask again when they change.`} icon={<PuzzleIcon size={15} />}
      action={<MenuTrigger>
        <Button>New<ChevronDownIcon size={13} /></Button>
        <Popover className="wb-popover" placement="bottom end"><Menu aria-label="New extension" onAction={() => setAdding(true)}>
          <MenuItem id="agent-cli" textValue="Agent CLI"><div><span>Agent CLI…</span><small>Connects a CLI so that sessions can run in it</small></div></MenuItem>
        </Menu></Popover>
      </MenuTrigger>}>
      {user.length || packages.length ? <ul className="extension-list" aria-label="Yours, everywhere">
        {packages.map((item) => <PackageRow key={item.id} item={item} icon={icon} onProblem={setProblem} />)}
        {user.map((item) => <ExtensionRow key={item.key} item={item} icon={icon} onProblem={setProblem} />)}
      </ul>
        : <p className="settings-row-help">You have none yet.</p>}
    </SettingsCard>
    {workspace && own && <SettingsCard title={`In ${workspace.name}`} description={`From this workspace's ${APP_DIR}/${EXTENSIONS_DIR}. They run only here, once you trust the workspace.`} icon={<FolderIcon size={15} />}>
      <TrustNotice workspace={workspace} own={own} onProblem={setProblem} />
      {own.length ? <ul className="extension-list" aria-label={`In ${workspace.name}`}>{own.map((item) => <ExtensionRow key={item.key} item={item} icon={icon} onProblem={setProblem} />)}</ul>
        : <p className="settings-row-help">This workspace has none. Create one from the Extensions side panel.</p>}
    </SettingsCard>}
    <SettingsCard title="Built in" description="DimSum's own features. They are always on." icon={<LayersIcon size={15} />}>
      <ul className="extension-list" aria-label="Built in">{builtins.map((record) => <BuiltinRow key={record.key} record={record} icon={icon} />)}</ul>
    </SettingsCard>
    <p className="provider-footnote">Off here means the extension isn't loaded. The switches in AI providers are different: off there means a harness isn't offered for new sessions.</p>
  </div>;
}
