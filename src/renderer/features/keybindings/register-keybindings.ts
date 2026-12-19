import { defineExtension } from "@dimsum/sdk";
import { KeyboardIcon } from "../../ui/icons";
import { KeybindingsSettings } from "./KeybindingsSettings";

/**
 * Keyboard shortcuts: the Settings section that lists every command a person can run with its keys, and changes them.
 * The keys themselves are resolved and run by the core (`core/keymap.ts`), from defaults extensions register and the
 * layered `keybindings.json`.
 */
export const keybindings = defineExtension({
  name: "Keyboard shortcuts",
  description: "Lists every command with its keys, and lets you change them.",
  activate(ctx) {
    ctx.settings.register({
      id: "keybindings", label: "Keyboard shortcuts", order: 30, icon: KeyboardIcon, component: KeybindingsSettings,
      description: "The keys that run commands. Yours apply everywhere; a workspace can add its own.",
    });
  },
});
