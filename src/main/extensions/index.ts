import { BrowserWindow } from "electron";
import { EXTENSIONS_DIR } from "../../shared/app-identity";
import { DIMSUM_IPC, configReadSchema, configWriteSchema, extensionDevelopSchema, extensionLoadSchema, extensionScaffoldSchema, extensionStatusSchema, extensionsListSchema, userExtensionSchema } from "../../shared/dimsum";
import { readLayers, watchDimsumHome, writeLayer } from "../config-layers";
import { handle } from "../ipc";
import type { WorkspaceRoots } from "../workspace-files";
import { authorizeWorkspaceExecution, isWorkspaceTrusted, onWorkspaceTrustChanged } from "../workspace-trust";
import { dimsumHome } from "../dimsum-home";
import { registerExtensionPackages, type ExtensionPackages } from "../extension-packages";
import { bundleExtension, definingScript } from "./bundler";
import { newBundleToken, storeBundle } from "./bundles";
import { writeExtensionStatus } from "./status";
import { findExtension, listExtensions, layerFolder } from "./catalog";
import type { PageApprovals } from "./page-approvals";
import path from "node:path";

/**
 * Layered `.dimsum` configuration and extensions. A workspace path from the window is used only once it is a granted
 * workspace root; a workspace extension is bundled only for a workspace the person trusts to run its programs, and a
 * user extension's script is handed out only as the version the person allowed.
 */
export function registerDimsum(roots: WorkspaceRoots, packages: ExtensionPackages, approvals: PageApprovals): void {
  const granted = async (root: string | undefined) => { if (root !== undefined) await roots.resolve(root); return root; };
  // `trusted` below is part of what a window reads, so windows read again when it changes, wherever trust was given.
  onWorkspaceTrustChanged(() => { for (const window of BrowserWindow.getAllWindows()) if (!window.webContents.isDestroyed()) window.webContents.send(DIMSUM_IPC.trustChanged); });
  handle(DIMSUM_IPC.configRead, async (_event, input) => {
    const { name, root } = configReadSchema.parse(input);
    const workspaceRoot = await granted(root);
    const layers = await readLayers(name, workspaceRoot, workspaceRoot === undefined ? undefined : roots.personalRoot(workspaceRoot));
    return workspaceRoot === undefined ? layers : { ...layers, trusted: isWorkspaceTrusted(workspaceRoot) };
  });
  handle(DIMSUM_IPC.configWrite, async (_event, input) => {
    const { name, scope, root, value, expectedHash } = configWriteSchema.parse(input);
    if (scope !== "user" && !root) throw new Error(`The ${scope} layer belongs to a workspace.`);
    // A worktree's personal layer is its repository's (see WorkspaceRoots.personalRoot).
    const layerRoot = scope === "user" ? undefined : await granted(scope === "local" && root ? roots.personalRoot(root) : root);
    const result = await writeLayer(name, scope, layerRoot, value, expectedHash);
    if (name === "settings" && scope === "user") void packages.refresh();
    return result;
  });
  handle(DIMSUM_IPC.extensionsList, async (_event, input) => {
    const { root } = extensionsListSchema.parse(input ?? {});
    return (await listExtensions(await granted(root))).map((item) => (item.layer === "user" && approvals.isDeveloping(item.name) ? { ...item, developing: true as const } : item));
  });
  handle(DIMSUM_IPC.extensionsLoad, async (_event, input) => {
    const { id, root } = extensionLoadSchema.parse(input);
    const workspace = id.startsWith("workspace:");
    if (workspace && !root) throw new Error("Workspace extensions belong to a workspace.");
    if (workspace) await granted(root);
    if (workspace && root && !isWorkspaceTrusted(root)) return { ok: false, error: "Trust this workspace to run its extensions." };
    const listing = await findExtension(id, root);
    if (!listing) return { ok: false, error: `${id} is not installed.` };
    const built = await bundleExtension(path.join(layerFolder(listing.layer, listing.root), listing.entry), workspace && root ? root : dimsumHome());
    if (!built.ok) return built;
    if (!workspace) {
      const approval = await approvals.needed(listing.name, built.bundle);
      if (approval) return { ok: false, approval, error: approval === "new" ? "Allow this extension to run it." : "This extension changed since you allowed it." };
    }
    const token = newBundleToken();
    return { ok: true, url: storeBundle(`${root ?? ""}|${id}`, token, definingScript(built.bundle, token)), inputs: built.bundle.inputs };
  });
  const userExtension = async (id: string) => {
    const listing = await findExtension(id);
    if (!listing) throw new Error(`${id} is not installed.`);
    return listing;
  };
  handle(DIMSUM_IPC.extensionsRequestApproval, async (_event, input) => {
    const listing = await userExtension(userExtensionSchema.parse(input).id);
    const built = await bundleExtension(path.join(dimsumHome(), listing.entry), dimsumHome());
    if (!built.ok) throw new Error(`This extension can't be built: ${built.error}`);
    return approvals.request(listing, built.bundle);
  });
  handle(DIMSUM_IPC.extensionsDevelop, async (_event, input) => {
    const { id, on } = extensionDevelopSchema.parse(input);
    return approvals.develop(await userExtension(id), on);
  });
  handle(DIMSUM_IPC.extensionsTrust, async (_event, input) => {
    const { root } = extensionsListSchema.parse(input);
    if (!root) throw new Error("Choose a workspace to trust.");
    await authorizeWorkspaceExecution(await roots.resolve(root));
  });
  handle(DIMSUM_IPC.extensionsScaffold, async (_event, input) => {
    const { root, name } = extensionScaffoldSchema.parse(input);
    const { scaffoldExtension } = await import("./scaffold");
    return scaffoldExtension(await roots.resolve(root), name);
  });
  handle(DIMSUM_IPC.extensionsStatus, async (_event, input) => {
    const { id, root, ...report } = extensionStatusSchema.parse(input);
    if (id.startsWith("workspace:") && !root) throw new Error("Workspace extensions belong to a workspace.");
    await writeExtensionStatus(id, id.startsWith("workspace:") ? await granted(root) : undefined, report);
  });
  registerExtensionPackages(packages, (folder) => roots.add(folder));
  watchDimsumHome(() => void packages.refresh(), (changed) => {
    const [folder, name] = changed.split(path.sep);
    return folder === EXTENSIONS_DIR && name !== undefined && packages.owns(name);
  });
}
