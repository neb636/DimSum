import { create } from "zustand";
import type {
  CodeReview,
  LayoutState,
  PersistedState,
  Persona,
  WorkbenchView,
  Workspace,
} from "../../shared/models";
import { FILES_WORKSPACE_ID, isFilesWorkspace } from "../../shared/files-workspace";
import { createId } from "../core/id";
import { repositoryOf, worktreeNameIn } from "../../shared/workspace-tree";

interface WorkbenchStore extends PersistedState {
  isHydrated: boolean;
  persistenceError?: string;
  hydrate: () => Promise<void>;
  /**
   * Adds a folder (or selects it when it's already open). A folder that is a worktree of an open workspace is listed
   * under it; `parentId` says so outright. `initialView` is the tab it opens with: an agent session unless told otherwise.
   */
  addWorkspace: (path: string, options?: { parentId?: string; /** The repository main found this folder to be a worktree of. */ repositoryPath?: string; name?: string; initialView?: "agent" | "terminal" | null; /** A worktree just made here: see `Workspace.unused`. */ unused?: boolean }) => string;
  /** The built-in Files workspace (files opened from outside every workspace), created the first time it's needed. */
  ensureFilesWorkspace: () => string;
  /** Moves a view to another workspace, as its active tab. */
  transferView: (viewId: string, toWorkspaceId: string, patch?: Record<string, unknown>) => void;
  /**
   * Makes a workspace open on its own a worktree of `repositoryId`. Its worktrees come along, and what it kept for itself
   * (workspace personas, stored instructions, instructions turned off) goes to the repository, which worktrees share.
   */
  adoptWorktree: (workspaceId: string, repositoryId: string) => void;
  /** Removes a workspace and its worktrees. */
  removeWorkspace: (workspaceId: string) => void;
  selectWorkspace: (workspaceId: string) => void;
  setWorkspaceIcon: (workspaceId: string, icon: string | undefined) => void;
  /** What the checkout's code host last said its pull request is; undefined when it has none. */
  setWorkspaceReview: (workspaceId: string, review: CodeReview | undefined) => void;
  /** Web links clicked in this workspace's terminals open from now on without asking. */
  allowWebLinks: (workspaceId: string) => void;
  /** An agent session has worked in this worktree, so closing it keeps its checkout. */
  markWorktreeUsed: (workspaceId: string) => void;
  /** With `parentViewId`, a child view drawn inside that one: not a tab, and not shown. */
  createView: (workspaceId: string, type: string, title: string, state?: unknown, parentViewId?: string) => string;
  /** A child view becomes a tab of its own (and stays one). */
  promoteView: (workspaceId: string, viewId: string) => void;
  selectView: (workspaceId: string, viewId: string) => void;
  closeView: (workspaceId: string, viewId: string) => void;
  /** Moves a tab before another one (or to the end). */
  moveView: (workspaceId: string, viewId: string, beforeViewId: string | undefined) => void;
  renameView: (workspaceId: string, viewId: string, title: string) => void;
  updateViewState: (workspaceId: string, viewId: string, patch: Record<string, unknown>) => void;
  upsertPersona: (persona: Persona) => void;
  deletePersona: (personaId: string) => void;
  /** The instruction is gone: forget every workspace where it was turned off. */
  forgetInstructionSettings: (optionId: string) => void;
  /** Turns a global or shared instruction off (or back on) in one workspace only. */
  setInstructionDisabled: (workspaceId: string, optionId: string, disabled: boolean) => void;
  /** Removes an instruction still kept in the saved state (one that couldn't move to its file). */
  dropStoredInstruction: (layer: "global" | "personal", workspaceId: string, optionId: string) => void;
  updateLayout: (patch: Partial<LayoutState>) => void;
  setDefaultAgentProvider: (providerId: string) => void;
  /** Remembers the harness chosen for a session, on the workspace's repository so its worktrees share it. */
  rememberAgentProvider: (workspaceId: string, providerId: string) => void;
  /** Replaces one feature's settings; the feature owns their shape. */
  setFeatureSettings: (featureId: string, settings: unknown) => void;
}

const initialState: PersistedState = {
  workspaces: [],
  personas: [],
  instructionOptions: [],
  layout: { leftCollapsed: false, rightCollapsed: false },
};

function workspaceName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

/** The Files workspace exists only while it holds a file: closing its last tab removes it from the sidebar. */
function dropEmptyFiles(workspaces: Workspace[]): Workspace[] {
  return workspaces.filter((workspace) => !isFilesWorkspace(workspace) || workspace.views.length > 0);
}

/** The views shown as tabs: child views are drawn inside their parent instead. */
export function tabsOf(workspace: Workspace | undefined): WorkbenchView[] {
  return workspace?.views.filter((view) => !view.parentViewId) ?? [];
}

/** A child view whose parent is gone (its extension stopped drawing it long ago) becomes a tab again, so it can be found. */
function adoptOrphans(workspaces: Workspace[]): Workspace[] {
  return workspaces.map((workspace) => {
    const ids = new Set(workspace.views.map((view) => view.id));
    if (!workspace.views.some((view) => view.parentViewId && !ids.has(view.parentViewId))) return workspace;
    return { ...workspace, views: workspace.views.map((view) => {
      if (!view.parentViewId || ids.has(view.parentViewId)) return view;
      const adopted = { ...view };
      delete adopted.parentViewId;
      return adopted;
    }) };
  });
}

function mapWorkspace(workspaces: Workspace[], workspaceId: string, update: (workspace: Workspace) => Workspace): Workspace[] {
  return workspaces.map((workspace) => (workspace.id === workspaceId ? update(workspace) : workspace));
}

export const useWorkbenchStore = create<WorkbenchStore>((set, get) => ({
  ...initialState,
  isHydrated: false,
  hydrate: async () => {
    const persisted = await window.workbench.persistence.load();
    set({ ...persisted, workspaces: adoptOrphans(persisted.workspaces), isHydrated: true });
  },
  addWorkspace: (path, options = {}) => {
    const folders = get().workspaces.filter((workspace) => !isFilesWorkspace(workspace));
    const existing = folders.find((workspace) => workspace.path === path);
    if (existing) {
      set({ activeWorkspaceId: existing.id });
      return existing.id;
    }
    const workspaceId = createId("workspace");
    const parent = options.parentId !== undefined
      ? folders.find((workspace) => workspace.id === options.parentId)
      // Main knows a worktree's repository from where it sits; the older layout is also recognizable by name.
      : folders.find((workspace) => (options.repositoryPath !== undefined && workspace.path === options.repositoryPath) || worktreeNameIn(workspace.path, path));
    const repository = parent?.parentId ? folders.find((workspace) => workspace.id === parent.parentId) : parent;
    const kind = options.initialView === undefined ? "agent" : options.initialView;
    const initialView: WorkbenchView | undefined = kind === "agent"
      ? { id: createId("view"), type: "agent", workspaceId, title: "Untitled", state: { autoTitle: true } }
      : kind === "terminal" ? { id: createId("view"), type: "terminal", workspaceId, title: "Terminal", state: { providerId: "terminal.local" } } : undefined;
    const workspace: Workspace = {
      id: workspaceId,
      name: options.name ?? workspaceName(path),
      path,
      ...(repository ? { parentId: repository.id } : {}),
      ...(repository && options.unused ? { unused: true } : {}),
      views: initialView ? [initialView] : [],
      activeViewId: initialView?.id,
    };
    set((state) => ({
      workspaces: [...state.workspaces, workspace],
      activeWorkspaceId: workspaceId,
    }));
    return workspaceId;
  },
  ensureFilesWorkspace: () => {
    if (get().workspaces.some((workspace) => workspace.id === FILES_WORKSPACE_ID)) return FILES_WORKSPACE_ID;
    const workspace: Workspace = { id: FILES_WORKSPACE_ID, kind: "files", name: "Files", path: "", views: [] };
    set((state) => ({ workspaces: [...state.workspaces, workspace] }));
    return FILES_WORKSPACE_ID;
  },
  transferView: (viewId, toWorkspaceId, patch) =>
    set((state) => {
      const from = state.workspaces.find((workspace) => workspace.views.some((view) => view.id === viewId));
      const moving = from?.views.find((view) => view.id === viewId);
      if (!from || !moving || from.id === toWorkspaceId) return {};
      const moved: WorkbenchView = { ...moving, workspaceId: toWorkspaceId, state: patch ? { ...(moving.state as object | undefined), ...patch } : moving.state };
      const workspaces = state.workspaces.map((workspace) => {
        if (workspace.id === from.id) {
          const views = workspace.views.filter((view) => view.id !== viewId);
          return { ...workspace, views, activeViewId: workspace.activeViewId === viewId ? views.at(-1)?.id : workspace.activeViewId };
        }
        return workspace.id === toWorkspaceId ? { ...workspace, views: [...workspace.views, moved], activeViewId: viewId } : workspace;
      });
      return { workspaces: dropEmptyFiles(workspaces), activeWorkspaceId: toWorkspaceId };
    }),
  adoptWorktree: (workspaceId, repositoryId) =>
    set((state) => {
      const adopted = state.workspaces.find((workspace) => workspace.id === workspaceId);
      if (!adopted || workspaceId === repositoryId || adopted.parentId === repositoryId) return {};
      const off = adopted.disabledInstructionIds ?? [];
      const moving = new Set([workspaceId, ...state.workspaces.filter((workspace) => workspace.parentId === workspaceId).map((workspace) => workspace.id)]);
      const repoint = <T extends { workspaceId?: string }>(item: T): T => item.workspaceId === workspaceId ? { ...item, workspaceId: repositoryId } : item;
      return {
        workspaces: state.workspaces.map((workspace) => moving.has(workspace.id) ? { ...workspace, parentId: repositoryId }
          : workspace.id === repositoryId && off.length ? { ...workspace, disabledInstructionIds: [...new Set([...(workspace.disabledInstructionIds ?? []), ...off])] }
            : workspace),
        personas: state.personas.map(repoint),
        instructionOptions: state.instructionOptions.map(repoint),
      };
    }),
  removeWorkspace: (workspaceId) =>
    set((state) => {
      const removed = state.workspaces.find((workspace) => workspace.id === workspaceId);
      const workspaces = state.workspaces.filter((workspace) => workspace.id !== workspaceId && workspace.parentId !== workspaceId);
      const stillActive = workspaces.some((workspace) => workspace.id === state.activeWorkspaceId);
      // Closing a worktree goes back to its repository's local checkout.
      const fallback = workspaces.find((workspace) => workspace.id === removed?.parentId)?.id ?? workspaces[0]?.id;
      return { workspaces, activeWorkspaceId: stillActive ? state.activeWorkspaceId : fallback };
    }),
  selectWorkspace: (workspaceId) => set({ activeWorkspaceId: workspaceId }),
  setWorkspaceIcon: (workspaceId, icon) => set((state) => ({
    workspaces: mapWorkspace(state.workspaces, workspaceId, (workspace) => ({ ...workspace, icon })),
  })),
  setWorkspaceReview: (workspaceId, review) => set((state) => {
    const current = state.workspaces.find((workspace) => workspace.id === workspaceId);
    // Unchanged answers leave the state alone, so nothing re-renders or saves.
    if (!current || JSON.stringify(current.review) === JSON.stringify(review)) return {};
    return {
      workspaces: mapWorkspace(state.workspaces, workspaceId, (workspace) => {
        const next = { ...workspace, review };
        if (!review) delete next.review;
        return next;
      }),
    };
  }),
  allowWebLinks: (workspaceId) => set((state) => ({
    workspaces: mapWorkspace(state.workspaces, workspaceId, (workspace) => ({ ...workspace, opensWebLinks: true })),
  })),
  markWorktreeUsed: (workspaceId) => set((state) => ({
    workspaces: mapWorkspace(state.workspaces, workspaceId, (workspace) => { const used = { ...workspace }; delete used.unused; return used; }),
  })),
  updateViewState: (workspaceId, viewId, patch) => set((state) => ({
    workspaces: mapWorkspace(state.workspaces, workspaceId, (workspace) => ({
      ...workspace, views: workspace.views.map((view) => view.id !== viewId ? view : {
        ...view, state: { ...(typeof view.state === "object" && view.state !== null ? view.state : {}), ...patch },
      }),
    })),
  })),
  createView: (workspaceId, type, title, viewState, parentViewId) => {
    const viewId = createId("view");
    set((state) => ({
      workspaces: mapWorkspace(state.workspaces, workspaceId, (workspace) => ({
        ...workspace,
        views: [...workspace.views, { id: viewId, type, workspaceId, title, state: viewState, ...(parentViewId ? { parentViewId } : {}) }],
        activeViewId: parentViewId ? workspace.activeViewId : viewId,
      })),
    }));
    return viewId;
  },
  promoteView: (workspaceId, viewId) =>
    set((state) => ({
      workspaces: mapWorkspace(state.workspaces, workspaceId, (workspace) => !workspace.views.some((view) => view.id === viewId && view.parentViewId) ? workspace : {
        ...workspace, views: workspace.views.map((view) => { if (view.id !== viewId) return view; const tab = { ...view }; delete tab.parentViewId; return tab; }),
      }),
    })),
  // A child view shown as the active view is a tab from then on.
  selectView: (workspaceId, viewId) => {
    get().promoteView(workspaceId, viewId);
    set((state) => ({
      activeWorkspaceId: workspaceId,
      workspaces: mapWorkspace(state.workspaces, workspaceId, (workspace) => ({ ...workspace, activeViewId: viewId })),
    }));
  },
  closeView: (workspaceId, viewId) =>
    set((state) => {
      const workspaces = dropEmptyFiles(mapWorkspace(state.workspaces, workspaceId, (workspace) => {
        const tabs = tabsOf(workspace);
        const index = tabs.findIndex((view) => view.id === viewId);
        const views = workspace.views.filter((view) => view.id !== viewId);
        const rest = tabs.filter((view) => view.id !== viewId);
        const replacement = rest[Math.min(Math.max(index, 0), rest.length - 1)];
        return {
          ...workspace,
          views,
          activeViewId: workspace.activeViewId === viewId ? replacement?.id : workspace.activeViewId,
        };
      }));
      const active = workspaces.some((workspace) => workspace.id === state.activeWorkspaceId) ? state.activeWorkspaceId : workspaces[0]?.id;
      return { workspaces, activeWorkspaceId: active };
    }),
  moveView: (workspaceId, viewId, beforeViewId) =>
    set((state) => ({
      workspaces: mapWorkspace(state.workspaces, workspaceId, (workspace) => {
        const moving = workspace.views.find((view) => view.id === viewId);
        if (!moving || viewId === beforeViewId) return workspace;
        const rest = workspace.views.filter((view) => view.id !== viewId);
        const at = beforeViewId ? rest.findIndex((view) => view.id === beforeViewId) : -1;
        return { ...workspace, views: at < 0 ? [...rest, moving] : [...rest.slice(0, at), moving, ...rest.slice(at)] };
      }),
    })),
  renameView: (workspaceId, viewId, title) =>
    set((state) => ({
      workspaces: mapWorkspace(state.workspaces, workspaceId, (workspace) => ({
        ...workspace, views: workspace.views.map((view) => (view.id === viewId ? { ...view, title } : view)),
      })),
    })),
  upsertPersona: (persona) =>
    set((state) => {
      const exists = state.personas.some((item) => item.id === persona.id);
      return { personas: exists ? state.personas.map((item) => (item.id === persona.id ? persona : item)) : [...state.personas, persona] };
    }),
  deletePersona: (personaId) =>
    set((state) => ({ personas: state.personas.filter((persona) => persona.id !== personaId) })),
  forgetInstructionSettings: (optionId) =>
    set((state) => ({
      workspaces: state.workspaces.map((workspace) => workspace.disabledInstructionIds?.includes(optionId)
        ? { ...workspace, disabledInstructionIds: workspace.disabledInstructionIds.filter((id) => id !== optionId) }
        : workspace),
    })),
  dropStoredInstruction: (layer, workspaceId, optionId) =>
    set((state) => ({
      instructionOptions: state.instructionOptions.filter((item) => item.option.id !== optionId
        || (layer === "global" ? item.scope !== "global" : item.scope !== "workspace" || item.workspaceId !== workspaceId)),
    })),
  setInstructionDisabled: (workspaceId, optionId, disabled) =>
    set((state) => ({
      workspaces: mapWorkspace(state.workspaces, workspaceId, (workspace) => {
        const rest = (workspace.disabledInstructionIds ?? []).filter((id) => id !== optionId);
        return { ...workspace, disabledInstructionIds: disabled ? [...rest, optionId] : rest };
      }),
    })),
  updateLayout: (patch) => set((state) => ({ layout: { ...state.layout, ...patch } })),
  setDefaultAgentProvider: (providerId) => set((state) => ({
    defaultAgentProviderId: providerId,
    ...(state.preferences?.fallbackAgentProviderId === providerId
      ? { preferences: { ...state.preferences, fallbackAgentProviderId: undefined } }
      : {}),
  })),
  rememberAgentProvider: (workspaceId, providerId) =>
    set((state) => {
      const repository = repositoryOf(state.workspaces, state.workspaces.find((workspace) => workspace.id === workspaceId));
      if (!repository || repository.agentProviderId === providerId) return {};
      return { workspaces: mapWorkspace(state.workspaces, repository.id, (workspace) => ({ ...workspace, agentProviderId: providerId })) };
    }),
  setFeatureSettings: (featureId, settings) => set((state) => ({ featureSettings: { ...state.featureSettings, [featureId]: settings } })),
}));

function persistedSnapshot(state: WorkbenchStore): PersistedState {
  return {
    workspaces: state.workspaces,
    activeWorkspaceId: state.activeWorkspaceId,
    personas: state.personas,
    instructionOptions: state.instructionOptions,
    seededInstructionIds: state.seededInstructionIds,
    layout: state.layout,
    defaultAgentProviderId: state.defaultAgentProviderId,
    featureSettings: state.featureSettings,
    preferences: state.preferences,
  };
}

let persistenceTimer: ReturnType<typeof setTimeout> | undefined;
useWorkbenchStore.subscribe((state, previous) => {
  if (!state.isHydrated) return;
  // Only a change to what is saved schedules a save; the store also holds state that never reaches disk.
  const next = persistedSnapshot(state);
  const before = persistedSnapshot(previous);
  if (previous.isHydrated && (Object.keys(next) as (keyof PersistedState)[]).every((key) => next[key] === before[key])) return;
  clearTimeout(persistenceTimer);
  persistenceTimer = setTimeout(() => {
    persistenceTimer = undefined;
    void window.workbench.persistence.save(persistedSnapshot(useWorkbenchStore.getState())).then(
      () => useWorkbenchStore.setState({ persistenceError: undefined }),
      (error: unknown) => useWorkbenchStore.setState({ persistenceError: error instanceof Error ? error.message : String(error) }),
    );
  }, 180);
});
// The last few keystrokes before the app closes belong in the saved draft too.
window.addEventListener("beforeunload", () => {
  if (persistenceTimer === undefined) return;
  clearTimeout(persistenceTimer);
  persistenceTimer = undefined;
  window.workbench.persistence.saveNow(persistedSnapshot(useWorkbenchStore.getState()));
});
