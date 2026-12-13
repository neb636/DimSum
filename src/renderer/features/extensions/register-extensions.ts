import { defineExtension } from "@dimsum/sdk";
import { startExtensionPackages } from "../../extensions/extension-packages";
import { startWorkspaceExtensions } from "../../extensions/workspace-extensions";
import { PuzzleIcon } from "../../ui/icons";
import { startApprovalNotice } from "./approval-notice";
import { ExtensionsPanel } from "./ExtensionsPanel";
import { ExtensionsSettings } from "./ExtensionsSettings";
import "./extensions.css";

/** Loads the person's and each workspace's extensions, and lists them in a side panel and in Settings. */
export const extensions = defineExtension({
  name: "Extensions",
  description: "Loads extensions from ~/.dimsum and each workspace's .dimsum folder.",
  activate(ctx) {
    ctx.panels.register({ id: "extensions", label: "Extensions", icon: PuzzleIcon, order: 40, component: ExtensionsPanel });
    ctx.settings.register({
      id: "extensions", label: "Extensions", order: 50, icon: PuzzleIcon, component: ExtensionsSettings,
      description: "What adds to DimSum: your own extensions, this workspace's and the built-in ones.",
    });
    ctx.subscriptions.push(...[startWorkspaceExtensions(), startExtensionPackages(), startApprovalNotice()].map((dispose) => ({ dispose })));
  },
});
