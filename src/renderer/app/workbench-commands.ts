import type { ExtensionContext } from "@dimsum/sdk";
import type { KeybindingsFile } from "../../shared/keybindings";
import { isFilesWorkspace } from "../../shared/files-workspace";
import { layersOf, saveConfig } from "../core/config-layers";
import { services } from "../core/services";
import { openPanel } from "../features/explorer/explorer-store";
import { usePalette } from "../features/palette/palette-store";
import { openSettings } from "../features/settings/settings-dialog";
import { tabsOf, useWorkbenchStore } from "../state/workbench-store";

/** What a command run from the palette or a key is told: the workspace on screen. */
type Shown = { workspaceId?: string };

/**
 * The workbench's commands for people: each has a title, so it is listed in the command palette and can be given a
 * key, and the few defaults are bound here the way an extension binds its own. They act on the workspace on screen.
 */
export function registerWorkbenchCommands(ctx: ExtensionContext): void {
  const store = () => useWorkbenchStore.getState();
  const workspaceOf = (workspaceId?: string) => store().workspaces.find((item) => item.id === workspaceId);
  const folderOf = (workspaceId?: string) => {
    const workspace = workspaceOf(workspaceId);
    if (!workspace || isFilesWorkspace(workspace)) throw new Error("Open a workspace folder first.");
    return workspace;
  };
  const activate = (workspaceId: string, viewId: string) => services.commands.execute("view.activate", { workspaceId, viewId });

  ctx.commands.register("commandPalette.open", () => usePalette.setState({ open: true }), { title: "Show All Commands", category: "View", palette: false });
  ctx.commands.register("files.findInFiles", () => openPanel("files", { search: "contents" }), { title: "Find in Files", category: "Files", keywords: ["search", "grep"] });
  ctx.keybindings.register({ key: "mod+shift+p", command: "commandPalette.open" });
  ctx.keybindings.register({ key: "mod+p", command: "file.quickOpen" });
  ctx.keybindings.register({ key: "mod+shift+f", command: "files.findInFiles" });
  ctx.keybindings.register({ key: "mod+,", command: "settings.open" });
  ctx.keybindings.register({ key: "ctrl+tab", command: "view.next" });
  ctx.keybindings.register({ key: "ctrl+shift+tab", command: "view.previous" });

  ctx.commands.register<Shown & { viewType?: string }>("view.new", async ({ workspaceId, viewType }) => {
    const workspace = folderOf(workspaceId);
    const types = services.views.list(workspace.id).filter((definition) => definition.creatable !== false);
    const chosen = viewType ?? (await ctx.prompts.pick({ title: "New view", placeholder: "Choose what to open…", items: types.map((definition) => ({ id: definition.id, title: definition.label, detail: definition.description })) }))?.id;
    if (chosen) await services.commands.execute("view.create", { workspaceId: workspace.id, viewType: chosen });
  }, { title: "New View…", category: "View", description: "An agent session, a terminal, or a view an extension adds.", keywords: ["tab", "open", "create"] });
  ctx.commands.register<Shown>("view.newAgent", ({ workspaceId }) => services.commands.execute("view.create", { workspaceId: folderOf(workspaceId).id, viewType: "agent" }),
    { title: "New Agent Session", category: "View", keywords: ["chat", "cli"] });
  ctx.commands.register<Shown>("view.newTerminal", ({ workspaceId }) => services.commands.execute("view.create", { workspaceId: folderOf(workspaceId).id, viewType: "terminal" }),
    { title: "New Terminal", category: "View", keywords: ["shell"] });
  // The composer's own commands name a view; this one is for a person, who means the one on screen.
  ctx.commands.register<Shown>("agent.focusPrompt", async ({ workspaceId }) => {
    const workspace = workspaceOf(workspaceId);
    const view = workspace?.views.find((item) => item.id === workspace.activeViewId);
    if (!workspace || view?.type !== "agent") throw new Error("The view on screen isn't an agent session.");
    await services.commands.execute("agent.composer.focus", { workspaceId: workspace.id, viewId: view.id });
  }, { title: "Focus Prompt", category: "Agent", description: "Puts the keyboard in the agent session's prompt.", keywords: ["composer", "type", "write"] });
  ctx.commands.register<Shown>("view.closeActive", async ({ workspaceId }) => {
    const workspace = workspaceOf(workspaceId);
    if (workspace?.activeViewId) await services.commands.execute("view.close", { workspaceId: workspace.id, viewId: workspace.activeViewId });
  }, { title: "Close View", category: "View", keywords: ["tab"] });
  const step = (by: number) => ({ workspaceId }: Shown) => {
    const workspace = workspaceOf(workspaceId);
    const tabs = tabsOf(workspace);
    if (!workspace || tabs.length < 2) return;
    const index = tabs.findIndex((view) => view.id === workspace.activeViewId);
    return activate(workspace.id, tabs[(index + by + tabs.length) % tabs.length]!.id);
  };
  ctx.commands.register<Shown>("view.next", step(1), { title: "Next View", category: "View", keywords: ["tab"] });
  ctx.commands.register<Shown>("view.previous", step(-1), { title: "Previous View", category: "View", keywords: ["tab"] });
  ctx.commands.register<Shown & { viewId?: string }>("view.goTo", async ({ workspaceId, viewId }) => {
    const workspace = workspaceOf(workspaceId);
    if (!workspace) return;
    const chosen = viewId ?? (await ctx.prompts.pick({ title: "Go to view", items: tabsOf(workspace).map((view) => ({ id: view.id, title: view.title, subtitle: services.views.of(view)?.label })) }))?.id;
    if (chosen) await activate(workspace.id, chosen);
  }, { title: "Go to View…", category: "View", keywords: ["tab", "switch"] });

  ctx.commands.register<Shown & { target?: string }>("workspace.switch", async ({ target }) => {
    const { workspaces } = store();
    const chosen = target ?? (await ctx.prompts.pick({ title: "Switch workspace", items: workspaces.map((workspace) => ({ id: workspace.id, title: workspace.name, detail: workspace.path })) }))?.id;
    if (chosen && workspaces.some((workspace) => workspace.id === chosen)) store().selectWorkspace(chosen);
  }, { title: "Switch Workspace…", category: "Workspace", keywords: ["project", "repository", "worktree"] });

  ctx.commands.register("layout.toggleSidebar", () => store().updateLayout({ leftCollapsed: !store().layout.leftCollapsed }), { title: "Toggle Sidebar", category: "View", keywords: ["workspaces", "left"] });
  ctx.commands.register("layout.toggleSidePanel", () => store().updateLayout({ rightCollapsed: !store().layout.rightCollapsed }), { title: "Toggle Side Panel", category: "View", keywords: ["right", "files", "source control"] });
  ctx.commands.register<Shown & { panel?: string }>("layout.showPanel", async ({ workspaceId, panel }) => {
    const chosen = panel ?? (await ctx.prompts.pick({ title: "Show panel", items: services.panels.list(workspaceId).map((definition) => ({ id: definition.id, title: definition.label })) }))?.id;
    if (chosen) openPanel(chosen);
  }, { title: "Show Panel…", category: "View", keywords: ["files", "source control", "extensions"] });

  ctx.commands.register("keybindings.open", () => openSettings("keybindings"), { title: "Keyboard Shortcuts", category: "Settings", keywords: ["keys", "keybindings", "rebind"] });
  ctx.commands.register("keybindings.openFile", async () => {
    // The file is made on first use, so there is something to open and a shape to follow.
    if (!layersOf("keybindings")?.user) {
      const problem = await saveConfig<KeybindingsFile>("keybindings", "user", undefined, (current) => current ?? { version: 1, bindings: [] });
      if (problem) throw new Error(problem);
    }
    const path = layersOf("keybindings")?.user?.path;
    if (!path) throw new Error("Your keybindings.json couldn't be found.");
    await services.commands.execute("file.openFromSystem", [path]);
  }, { title: "Open Keyboard Shortcuts File", category: "Settings", description: "Your own keybindings.json, for every workspace.", keywords: ["keys", "json"] });
}
