import { useMemo } from "react";
import { mergeTaskLayers, type TasksFile } from "../../../shared/tasks";
import type { TaskInfo, TaskLayer } from "../../../shared/task-types";
import { layersOf, layerValue, useConfigLayers } from "../../core/config-layers";

const LAYERS: TaskLayer[] = ["user", "workspace", "local"];

/**
 * A React hook: the tasks a workspace folder declares, merged as the main process merges them, and kept current as
 * its `tasks.json` files change. For listing only: the main process reads the files itself before it runs anything.
 */
export function useDeclaredTasks(root: string | undefined): TaskInfo[] {
  useConfigLayers();
  const layers = root ? layersOf("tasks", root) : undefined;
  return useMemo(() => (layers ? mergeTaskLayers(LAYERS.map((layer) => ({ layer, file: layerValue<TasksFile>(layers, layer) }))) : []), [layers]);
}
