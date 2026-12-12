import { useEffect, useReducer } from "react";
import { services } from "../../../core/services";
import { useContributions } from "../../../core/registry";

/** Re-renders when any menu says its options may have changed. */
export function useMenuUpdates(workspaceId: string) {
  // Any registration change (a menu added, removed, or replaced under the same id by a reload) subscribes again.
  const revision = useContributions();
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    const unsubscribes = services.promptMenus.ordered(workspaceId).map((menu) => menu.subscribe?.(refresh));
    return () => unsubscribes.forEach((unsubscribe) => unsubscribe?.());
  }, [revision, workspaceId]);
}
