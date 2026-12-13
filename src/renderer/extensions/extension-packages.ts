import { create } from "zustand";
import type { PackageListing } from "../../shared/extension-packages";

/** The extension packages in `~/.dimsum/extensions/`, as the main process last judged them. */
export const useExtensionPackages = create<{ items: PackageListing[] }>(() => ({ items: [] }));

/** Follows the main process's list for as long as the window is open. */
export function startExtensionPackages(): () => void {
  let heard = false;
  const stop = window.workbench.packages.onChanged((items) => { heard = true; useExtensionPackages.setState({ items }); });
  window.workbench.packages.list().then((items) => { if (!heard) useExtensionPackages.setState({ items }); },
    (error: unknown) => console.error("The extension packages couldn't be listed:", error));
  return stop;
}
