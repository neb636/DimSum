import { ReviewOverrides } from "../adversarial-review/ReviewFields";
import { reviewChoice, reviewOption, REVIEW_OVERRIDE } from "../adversarial-review/options";
import { activeInstructions, layerInstructions, type LayeredInstruction } from "../../../shared/instruction-layers";
import type { Workspace } from "../../../shared/models";
import type { PromptMenuDefinition } from "../../core/prompt-menu-registry";
import { useWorkbenchStore } from "../../state/workbench-store";
import { ListChecksIcon } from "../../ui/icons";
import { PERSONA_OPTION, personaOption } from "../personas/persona-option";
import { layerCopy } from "./layer-copy";
import { instructionFilesOf, storedOptionsOf } from "./repo-instructions";
import { useConfigLayers } from "../../core/config-layers";
import { repositoryOf } from "../../../shared/workspace-tree";

/** Every instruction for a workspace, with its layer and whether it is on there. The app's own options come last. */
export function workspaceInstructions(workspaceId: string): LayeredInstruction[] {
  const { workspaces } = useWorkbenchStore.getState();
  const workspace = workspaces.find((item) => item.id === workspaceId);
  // Shared instructions come from this checkout's own files; what the person keeps for the repository applies to its worktrees too.
  const repository = repositoryOf(workspaces, workspace);
  const files = instructionFilesOf(workspace?.path);
  const options = layerInstructions({
    stored: storedOptionsOf(files, repository?.id ?? workspaceId),
    shared: files.shared.status === "ok" ? files.shared.options : [],
    workspaceId: repository?.id ?? workspaceId,
    disabledIds: repository?.disabledInstructionIds ?? [],
  });
  const reserved = [reviewOption.id, REVIEW_OVERRIDE, PERSONA_OPTION];
  const persona = personaOption(workspaceId);
  return [...options.filter((entry) => !reserved.includes(entry.option.id)),
    ...[reviewOption, ...(persona ? [persona] : [])].map((option) => ({ option, layer: "global" as const, disabled: false, replaced: false }))];
}

export const instructionsMenu: PromptMenuDefinition = {
  id: "instructions",
  label: "Instructions",
  description: "Reusable additions to your prompt",
  icon: ListChecksIcon,
  order: 20,
  kind: "instruction",
  placement: "append",
  resetAfterSend: false,
  options: ({ workspaceId }) => activeInstructions(workspaceInstructions(workspaceId)).map((item) => item.option),
  toggleDetails: {
    [reviewOption.id]: {
      component: ReviewOverrides,
      describe: (value) => ({ summary: ["Review", reviewChoice(value).model].filter(Boolean).join(" · ") }),
    },
  },
  subscribe: (listener) => {
    // Drafts change workspaces on every keystroke; only paths and turned-off ids matter here.
    const layersKey = (workspaces: Workspace[]) => workspaces.map((w) => `${w.id}\0${w.path}\0${(w.disabledInstructionIds ?? []).join()}`).join("\n");
    const offStore = useWorkbenchStore.subscribe((state, previous) => {
      if (state.instructionOptions !== previous.instructionOptions || state.featureSettings !== previous.featureSettings ||
        state.personas !== previous.personas) listener();
      else if (state.workspaces !== previous.workspaces && layersKey(state.workspaces) !== layersKey(previous.workspaces)) listener();
    });
    const offRepo = useConfigLayers.subscribe(listener);
    return () => { offStore(); offRepo(); };
  },
  // Everywhere is the usual case, so only the other layers are marked.
  optionTag: (optionId, { workspaceId }) => {
    const item = activeInstructions(workspaceInstructions(workspaceId)).find((entry) => entry.option.id === optionId);
    if (!item || item.layer === "global") return undefined;
    const workspace = useWorkbenchStore.getState().workspaces.find((entry) => entry.id === workspaceId);
    return { label: layerCopy[item.layer].title(workspace?.name ?? "this repo"), icon: layerCopy[item.layer].icon };
  },
};
