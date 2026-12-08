import { defineExtension } from "@dimsum/sdk";
import { TerminalIcon } from "../../ui/icons";
import { QuickCommandsSettings } from "./QuickCommandsSettings";

/**
 * Quick commands: the Settings section for the commands the menu bar item runs, and the item's Manage Quick
 * Commands…, which opens it. Self-contained: removing this folder, its entry in the built-in extensions and the main
 * process's `src/main/quick-commands/` removes the feature.
 */
export const quickCommands = defineExtension({
  name: "Quick commands",
  description: "Shell commands and housekeeping tasks run from the menu bar.",
  activate(ctx) {
    ctx.settings.register({
      id: "quick-commands", label: "Quick commands", order: 30, icon: TerminalIcon, component: QuickCommandsSettings,
      description: "Run shell commands and housekeeping tasks from the menu bar, even when the window is closed.",
    });
    const stop = window.workbench.quickCommands.onManage(() => void ctx.commands.execute("settings.open", { section: "quick-commands" }));
    return { dispose: stop };
  },
});
