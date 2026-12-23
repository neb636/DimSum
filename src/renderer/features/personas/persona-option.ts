import { choice, select, type PromptOptionDefinition } from "../../../shared/prompt-options";
import { repositoryIdOf } from "../../../shared/workspace-tree";
import { useWorkbenchStore } from "../../state/workbench-store";

export const PERSONA_OPTION = "dimsum.persona";

/** The Persona dropdown in the Instructions menu. Undefined when there is no persona to choose here. */
export function personaOption(workspaceId: string): PromptOptionDefinition | undefined {
  // A worktree shares its repository's personas.
  const { personas: all, workspaces } = useWorkbenchStore.getState();
  const repositoryId = repositoryIdOf(workspaces, workspaceId);
  const personas = all.filter((p) => p.scope === "global" || p.workspaceId === repositoryId);
  if (!personas.length) return undefined;
  return select(PERSONA_OPTION, {
    label: "Persona",
    category: "Role",
    description: "Next prompt only",
    display: "dropdown",
    resetAfterSend: true,
    default: "none",
    choices: [
      choice("none", "No persona"),
      ...personas.map((persona) => choice(persona.id, persona.name, persona.instructions, persona.description || undefined)),
    ],
  });
}
