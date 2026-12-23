import { copyPath, terminalAt, revealFile, registerFileActionContributions } from "../features/files/file-actions";
import { services } from "../core/services";
import { tabsOf, useWorkbenchStore } from "../state/workbench-store";
import type { FileViewState } from "../../shared/models";
import { isFilesWorkspace } from "../../shared/files-workspace";
import { AgentView } from "../features/agent/AgentView";
import { AgentViewIcon } from "../features/agent/AgentViewIcon";
import { ClaudeCodeMark, CodexMark, CopilotMark, OpenCodeMark } from "../features/agent/harness-marks";
import { startAgentProviders } from "../features/agent/agent-providers";
import { cliAgentProvider } from "../features/agent/cli-agent-provider";
import { closeAgentRuntime } from "../core/agent-runtimes";
import { closeTerminalRuntime } from "../core/terminal-runtimes";
import { fileBuffers, isViewDirty, setViewDirty } from "../core/dirty-views";
import { TerminalView } from "../features/terminal/TerminalView";
import { localTerminalProvider } from "../features/terminal/terminal-provider";
import { clearComposerRuntime, registerComposerContributions } from "../features/agent/composer-state";
import { registerSendSelection } from "../features/agent/send-selection";
import { serveAgentCommands } from "../features/agent/agent-commands";
import { agentIdleStatus, publishAgentStatuses } from "../features/agent/session-status";
import { agentCloseConfirmation } from "../features/agent/close-confirmation";
import { confirmDestructive, confirmDestructiveWithOption } from "../ui/confirm";
import { workspaceRemoveConfirmation } from "../features/views/workspace-confirmation";
import { personaMenu } from "../features/personas/persona-menu";
import { ReviewDefaults } from "../features/adversarial-review/ReviewFields";
import { ReviewStatus } from "../features/adversarial-review/ReviewStatus";
import "../features/adversarial-review/review.css";
import { instructionsMenu } from "../features/instructions/instructions-menu";
import { startRepoInstructions } from "../features/instructions/repo-instructions";
import { FileView } from "../features/files/FileView";
import { FilesPanel } from "../features/files/FilesPanel";
import { offerActivityPanel } from "../features/agent/activity-panel";
import { registerFileCommands } from "../features/files/file-commands";
import { CommitFileView } from "../features/source-control/CommitFileView";
import { registerSourceControlCommands } from "../features/source-control/source-control-commands";
import { SourceControlBadge, SourceControlPanel, StatusBranch, WorkspaceBranch } from "../features/source-control/SourceControlPanel";
import { WorkspacePullRequest } from "../features/review/PullRequest";
import { SessionSummary } from "../features/status/StatusItems";
import { ResourceManager } from "../features/resources/ResourceManager";
import { SettingsButton } from "../features/settings/SettingsButton";
import { aiUsage } from "../features/ai-usage/register-ai-usage";
import { sessionUsage } from "../features/session-usage/register-session-usage";
import { quickCommands } from "../features/quick-commands/register-quick-commands";
import { tasks } from "../features/tasks/register-tasks";
import { secrets as secretsSettings } from "../features/secrets/register-secrets";
import { openSettings } from "../features/settings/settings-dialog";
import { extensions } from "../features/extensions/register-extensions";
import { keybindings } from "../features/keybindings/register-keybindings";
import { activateExtension } from "../extensions/host";
import { publishWorkbenchEvents } from "./workbench-events";
import { registerWorkbenchCommands } from "./workbench-commands";
import { PendingKeys } from "../features/palette/CommandPalette";
import { closeViews, closeWorkspace, registerWorktrees, supportsWorktrees } from "../features/worktrees/worktrees";
import { defineExtension, guard, maxLength, nativeCommand, secrets, type ExtensionDefinition } from "@dimsum/sdk";
import { BranchIcon, CommitIcon, FileIcon, FilesIcon, TerminalIcon } from "../ui/icons";


/** The workbench's own views, panels, menus and commands: an extension like any other, with the same context. */
const workbench = defineExtension({
  name: "Workbench",
  description: "Agent sessions, terminals, files, source control and the composer.",
  activate(ctx) {
    ctx.subscriptions.push({ dispose: publishWorkbenchEvents() }, { dispose: serveAgentCommands() });
    ctx.views.register({
      id: "agent",
      label: "Agent session",
      description: "A native coding CLI with a prompt composer below it.",
      icon: AgentViewIcon,
      component: AgentView,
      defaultTitle: "Untitled",
      listInSidebar: true,
      idleStatus: agentIdleStatus,
      confirmClose: agentCloseConfirmation,
      onActivate: (view) => void services.commands.execute("agent.session.resume", { workspaceId: view.workspaceId, viewId: view.id }),
      createState: () => ({ autoTitle: true }),
    });
    ctx.views.register({
      id: "terminal",
      label: "Terminal",
      description: "A local PTY-backed terminal session.",
      icon: TerminalIcon,
      component: TerminalView,
      createState: () => ({ providerId: "terminal.local" }),
    });
    ctx.views.register({
      id: "commit-file",
      label: "Commit file",
      description: "One file as a past commit changed it.",
      icon: CommitIcon,
      component: CommitFileView,
      creatable: false,
      isPreview: () => true,
    });
    ctx.views.register({
      id: "file",
      label: "File",
      description: "A file from the workspace.",
      icon: FileIcon,
      component: FileView,
      creatable: false,
      isPreview: (view) => Boolean((view.state as FileViewState | undefined)?.preview),
      tabMenu: (view) => {
        const { root, path, preview } = (view.state ?? {}) as FileViewState;
        const keep = preview ? [{ id: "keep", label: "Keep open", run: () => useWorkbenchStore.getState().updateViewState(view.workspaceId, view.id, { preview: false }) }] : [];
        const workspace = useWorkbenchStore.getState().workspaces.find((w) => w.id === view.workspaceId);
        // A file opened on its own has no workspace folder to show it in; its own folder can become one.
        const inFolder = workspace && !isFilesWorkspace(workspace)
          ? [{ id: "copy-relative-path", label: "Copy Relative Path", run: () => copyPath({ root, path }, true) },
            { id: "reveal", label: "Reveal in files", run: () => revealFile(workspace, { root, path }) }]
          : [{ id: "open-folder", label: "Open Folder as Workspace…", run: () => services.commands.execute("file.openFolderAsWorkspace", { viewId: view.id }) }];
        return [
          ...keep,
          ...inFolder,
          { id: "copy-path", label: "Copy Path", run: () => copyPath({ root, path }) },
          { id: "reveal-system", label: "Reveal in system file manager", run: () => window.workbench.files.reveal(root, path) },
        ];
      },
    });

    services.sessions.register(cliAgentProvider("claude.cli", "Claude Code", ClaudeCodeMark));
    services.sessions.register(cliAgentProvider("codex.cli", "Codex", CodexMark));
    services.sessions.register(cliAgentProvider("copilot.cli", "GitHub Copilot CLI", CopilotMark));
    services.sessions.register(cliAgentProvider("opencode.cli", "OpenCode", OpenCodeMark));
    services.sessions.register(localTerminalProvider);
    startAgentProviders();

    ctx.panels.register({ id: "files", label: "Files", icon: FilesIcon, order: 20, component: FilesPanel });
    ctx.panels.register({ id: "source-control", label: "Source control", icon: BranchIcon, order: 30, component: SourceControlPanel, badge: SourceControlBadge });
    offerActivityPanel(ctx);

    ctx.promptMenus.register(personaMenu);
    ctx.promptMenus.register(instructionsMenu);
    ctx.widgets.register({ id: "review-defaults", slot: "settings.general", order: 10, component: ReviewDefaults });
    ctx.widgets.register({ id: "review-status", slot: "agent.session.strip", order: 5, component: ReviewStatus });
    startRepoInstructions();
    registerComposerContributions();
    registerSendSelection();
    publishAgentStatuses();

    ctx.widgets.register({ id: "settings", slot: "sidebar.footer", order: 100, component: SettingsButton });
    ctx.commands.register<{ section?: string } | undefined>("settings.open", (args) => openSettings(args?.section), { title: "Open Settings", category: "Settings", keywords: ["preferences"] });
    ctx.widgets.register({ id: "pending-keys", slot: "statusbar.start", order: 90, component: PendingKeys });
    registerWorkbenchCommands(ctx);
    ctx.widgets.register({ id: "workspace-branch", slot: "sidebar.workspace.meta", component: WorkspaceBranch });
    ctx.widgets.register({ id: "workspace-pull-request", slot: "sidebar.workspace.meta", order: 10, component: WorkspacePullRequest });
    ctx.widgets.register({ id: "sessions", slot: "statusbar.start", order: 10, component: SessionSummary });
    ctx.widgets.register({ id: "branch", slot: "statusbar.end", order: 10, component: StatusBranch });
    ctx.widgets.register({ id: "resources", slot: "statusbar.end", order: 20, component: ResourceManager });

    ctx.commands.register<{ workspaceId: string }>("workspace.reveal", ({ workspaceId }) => {
      const workspace = useWorkbenchStore.getState().workspaces.find((w) => w.id === workspaceId);
      if (workspace) window.workbench.files.reveal(workspace.path, "");
    }, { title: "Reveal Folder", category: "Workspace", keywords: ["finder", "explorer"] });
    ctx.commands.register<{ workspaceId: string }>("workspace.copyPath", async ({ workspaceId }) => {
      const workspace = useWorkbenchStore.getState().workspaces.find((w) => w.id === workspaceId);
      if (workspace) await copyPath({ root: workspace.path, path: "" });
    }, { title: "Copy Path", category: "Workspace" });
    ctx.commands.register<{ workspaceId: string }>("workspace.terminal", async ({ workspaceId }) => {
      const workspace = useWorkbenchStore.getState().workspaces.find((w) => w.id === workspaceId);
      if (workspace) await terminalAt(workspace, { root: workspace.path, path: "" });
    }, { title: "Open in Terminal", category: "Workspace", palette: false });
    ctx.commands.register<{ workspaceId: string }>("workspace.chooseIcon", async ({ workspaceId }) => {
      const icon = await window.workbench.workspace.chooseIcon();
      if (icon) useWorkbenchStore.getState().setWorkspaceIcon(workspaceId, icon);
    });
    ctx.commands.register<{ workspaceId: string }>("workspace.removeIcon", ({ workspaceId }) => {
      useWorkbenchStore.getState().setWorkspaceIcon(workspaceId, undefined);
    });
    registerWorktrees(ctx);
    ctx.contextMenus.register({ id: "workspace.actions", kind: "workspace", items: (context) => {
      if (context.kind !== "workspace") return [];
      const { workspace } = context;
      if (isFilesWorkspace(workspace)) return [{ id: "remove", label: "Close All Files", destructive: true, section: "remove", run: () => services.commands.execute("workspace.remove", workspace.id) }];
      const worktree = Boolean(workspace.parentId);
      // Local sits among the worktree rows, where the last item closes just that checkout. There it would remove the
      // repository with every worktree, so the icon and removal stay on the repository's own row.
      const whole = !worktree && !context.local;
      return [
        ...services.views.list(workspace.id).filter((d) => d.creatable !== false).map((d) => ({ id: `new-${d.id}`, label: `New ${d.label}`, section: "create", run: () => services.commands.execute("view.create", { workspaceId: workspace.id, viewType: d.id }) })),
        ...(supportsWorktrees(workspace) ? [
          { id: "new-worktree", label: "New Worktree…", section: "create", run: () => services.commands.execute("worktree.new", { workspaceId: workspace.id }) },
          { id: "manage-worktrees", label: "Manage Worktrees…", section: "create", run: () => services.commands.execute("worktree.manage", { workspaceId: workspace.id }) },
        ] : []),
        ...[{ id: "reveal", label: "Reveal Folder", command: "workspace.reveal" }, { id: "terminal", label: "Open in Terminal", command: "workspace.terminal" }, { id: "copy", label: "Copy Path", command: "workspace.copyPath" }].map((item) => ({ ...item, section: "workspace", run: () => services.commands.execute(item.command, { workspaceId: workspace.id }) })),
        // A worktree is shown with its repository's icon row above it, so only the repository has one.
        ...(whole ? [
          { id: "choose-icon", label: workspace.icon ? "Change Custom Icon…" : "Set Custom Icon…", section: "icon", run: () => services.commands.execute("workspace.chooseIcon", { workspaceId: workspace.id }) },
          ...(workspace.icon ? [{ id: "remove-icon", label: "Remove Custom Icon", section: "icon", run: () => services.commands.execute("workspace.removeIcon", { workspaceId: workspace.id }) }] : []),
        ] : []),
        ...(worktree || whole ? [{ id: "remove", label: worktree ? "Close Worktree" : "Remove Workspace", destructive: true, section: "remove", run: () => services.commands.execute("workspace.remove", workspace.id) }] : []),
      ];
    } });
    registerFileActionContributions();
    registerFileCommands();
    registerSourceControlCommands();
    ctx.commands.register("workspace.add", async () => {
      const chosen = await window.workbench.workspace.chooseDirectory();
      if (chosen) useWorkbenchStore.getState().addWorkspace(chosen.path, { repositoryPath: chosen.repository });
    }, { title: "Add Workspace…", category: "Workspace", keywords: ["open", "folder", "project", "repository"] });
    // A file opened on its own: its folder (or one above it) becomes a workspace, and the tab moves into it.
    ctx.commands.register<{ viewId: string }>("file.openFolderAsWorkspace", async ({ viewId }) => {
      const view = useWorkbenchStore.getState().workspaces.flatMap((w) => w.views).find((v) => v.id === viewId);
      const { root, path } = (view?.state ?? {}) as Partial<FileViewState>;
      if (!view || !root || !path) return;
      const chosen = await window.workbench.workspace.chooseDirectory(root);
      if (!chosen) return;
      const folder = chosen.path;
      const store = useWorkbenchStore.getState();
      const workspaceId = store.addWorkspace(folder, { repositoryPath: chosen.repository });
      const base = folder.replace(/[\\/]+$/, "");
      const absolute = `${root}/${path}`;
      if (absolute.startsWith(`${base}/`)) store.transferView(viewId, workspaceId, { root: base, path: absolute.slice(base.length + 1), preview: false });
    });
    ctx.commands.register<string>("workspace.select", (workspaceId) => {
      useWorkbenchStore.getState().selectWorkspace(workspaceId);
    });
    // Removing a repository's workspace removes its worktrees too; closing a worktree leaves the rest.
    ctx.commands.register<string>("workspace.remove", async (workspaceId) => {
      const { workspaces } = useWorkbenchStore.getState();
      const workspace = workspaces.find((item) => item.id === workspaceId);
      if (!workspace) return;
      const worktrees = workspaces.filter((item) => item.parentId === workspaceId);
      if (!await confirmDestructive(workspaceRemoveConfirmation(workspace, worktrees))) return;
      // A tab kept open (unsaved edits the person chose not to lose) keeps the workspace too.
      if (await closeViews(workspaceId)) return;
      closeWorkspace(workspaceId);
    });
    ctx.commands.register<{ workspaceId: string; viewType: string }>("view.create", ({ workspaceId, viewType }) => {
      const definition = services.views.get(viewType, workspaceId);
      if (!definition) throw new Error(`Unknown view type: ${viewType}`);
      const workspace = useWorkbenchStore.getState().workspaces.find((item) => item.id === workspaceId);
      if (workspace && isFilesWorkspace(workspace)) throw new Error("Files opened on their own have no folder for a session. Open the folder as a workspace first.");
      return useWorkbenchStore.getState().createView(workspaceId, definition.id, definition.defaultTitle ?? definition.label, definition.createState?.());
    });
    ctx.commands.register<{ workspaceId: string; viewId: string }>("view.activate", ({ workspaceId, viewId }) => {
      useWorkbenchStore.getState().selectView(workspaceId, viewId);
      const view = useWorkbenchStore.getState().workspaces.find((item) => item.id === workspaceId)?.views.find((item) => item.id === viewId);
      if (view) services.views.of(view)?.onActivate?.(view);
    });
    /** `confirmed`: the person already agreed to lose this view (removing its workspace), so its own question is skipped. */
    ctx.commands.register<{ workspaceId: string; viewId: string; confirmed?: boolean }>("view.close", async ({ workspaceId, viewId, confirmed }) => {
      const workspace = useWorkbenchStore.getState().workspaces.find((item) => item.id === workspaceId);
      const view = workspace?.views.find((item) => item.id === viewId);
      const confirmation = !confirmed && view ? services.views.of(view)?.confirmClose?.(view) : undefined;
      // The last tab of a worktree: the question also offers to close the worktree, which would be left empty.
      const last = workspace?.parentId && tabsOf(workspace).length === 1 && !view?.parentViewId ? workspace : undefined;
      let closeWorktree = false;
      if (confirmation && last) {
        const answer = await confirmDestructiveWithOption(confirmation, {
          label: `Also close the worktree ${last.name}`,
          detail: last.unused ? "Takes it out of the sidebar. If nothing was done in it, its folder and branch are deleted." : "Takes it out of the sidebar. Its folder and branch stay on disk.",
          selected: closeEmptiedWorktree,
        });
        if (answer === undefined) return false;
        closeWorktree = closeEmptiedWorktree = answer;
      } else if (confirmation && !await confirmDestructive(confirmation)) return false;
      if (isViewDirty(viewId) && !window.confirm(`${view?.title ?? "This tab"} has unsaved changes. Close it and lose them?`)) return false;
      // Its child views go with it; each still asks about what closing it loses (a running agent, say).
      for (const child of workspace?.views.filter((item) => item.parentViewId === viewId) ?? []) {
        if (!await services.commands.execute<boolean>("view.close", { workspaceId, viewId: child.id, confirmed })) return false;
      }
      setViewDirty(viewId, false);
      fileBuffers.delete(viewId);
      closeAgentRuntime(viewId);
      closeTerminalRuntime(viewId);
      clearComposerRuntime(viewId);
      useWorkbenchStore.getState().closeView(workspaceId, viewId);
      if (closeWorktree && useWorkbenchStore.getState().workspaces.find((item) => item.id === workspaceId)?.views.length === 0) {
        closeWorkspace(workspaceId);
      }
      return true;
    });
  },
});

/** Whether closing a worktree's last tab also closes the worktree; the last answer, kept while the app runs. */
let closeEmptiedWorktree = true;

/** Built-in send guards: the limits every prompt is held to, expressed the same way an extension adds its own. */
const sendGuards = defineExtension({
  name: "Send guards",
  description: "Refuses oversized prompts and CLI-native commands, and asks before sending what looks like a credential.",
  activate(ctx) {
    ctx.beforeSend([
      guard("core.prompt-length", maxLength(500_000), { onMatch: "block", order: 0 }),
      guard("core.native-commands", nativeCommand(), { onMatch: "block", order: 1 }),
      guard("core.secrets", secrets(), { onMatch: "warn", order: 100 }),
    ]);
  },
});

const builtins: [string, ExtensionDefinition][] = [["workbench", workbench], ["send-guards", sendGuards], ["ai-usage", aiUsage], ["session-usage", sessionUsage], ["quick-commands", quickCommands], ["tasks", tasks], ["secrets", secretsSettings], ["keybindings", keybindings], ["extensions", extensions]];
let registered = false;

/** Activates every built-in feature. Their registrations happen synchronously, before the shell first renders. */
export function registerFirstPartyContributions(): void {
  if (registered) return;
  registered = true;
  for (const [name, definition] of builtins) {
    void activateExtension(definition, { id: `builtin:${name}`, name, layer: "builtin" }).catch((error: unknown) => console.error(`Built-in ${name} failed to start:`, error));
  }
}
