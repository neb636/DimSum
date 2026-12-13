import { useShallow } from "zustand/react/shallow";
import { isFilesWorkspace } from "../../../shared/files-workspace";
import type { Workspace } from "../../../shared/models";
import { useConfigLayers } from "../../core/config-layers";
import { useActiveExtensions, type ExtensionRecord } from "../../extensions/host";
import { installedFor, useInstalledExtensions, type InstalledExtension } from "../../extensions/workspace-extensions";

/** The extensions that apply to this workspace, by where they come from; re-renders as they change. `own` is undefined where there is no folder to hold any. */
export function useExtensionGroups(workspace: Workspace | undefined): { user: InstalledExtension[]; own?: InstalledExtension[]; builtins: ExtensionRecord[] } {
  useInstalledExtensions();
  useActiveExtensions();
  useConfigLayers();
  const builtins = useActiveExtensions(useShallow((state) => Object.values(state.records).filter((record) => record.info.layer === "builtin")));
  const installed = installedFor(workspace);
  return {
    user: installed.filter((item) => item.layer === "user"),
    own: workspace && !isFilesWorkspace(workspace) ? installed.filter((item) => item.layer === "workspace") : undefined,
    builtins,
  };
}
