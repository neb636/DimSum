import { create } from "zustand";

/** Whether Settings is open, and on which section. Opened by its sidebar button or the `settings.open` command. */
export const useSettingsDialog = create<{ open: boolean; section: string; composerTab?: "personas" | "instructions" }>(() => ({ open: false, section: "general" }));

export function openSettings(section = "general"): void {
  const composerTab = section === "personas" || section === "instructions" ? section : undefined;
  useSettingsDialog.setState({ open: true, section: composerTab ? "composer" : section, composerTab });
}
