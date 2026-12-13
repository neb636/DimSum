import { defineExtension } from "@dimsum/sdk";
import { startExtensionPackages } from "../../extensions/extension-packages";
import { startWorkspaceExtensions } from "../../extensions/workspace-extensions";
import { PuzzleIcon, TerminalIcon } from "../../ui/icons";
import { startApprovalNotice } from "./approval-notice";
import { ExtensionsPanel } from "./ExtensionsPanel";
import { ExtensionsSettings } from "./ExtensionsSettings";
import { RECORDING_VIEW, recordingFolder, startRecordings, useRecording } from "./recording-store";
import { RecordingView } from "./RecordingView";
import { startReviewNotice } from "./review-store";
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
    ctx.views.register({
      id: RECORDING_VIEW, label: "Extension recordings", description: "The program of an extension package being recorded, and what was recorded.",
      icon: TerminalIcon, component: RecordingView, creatable: false,
      confirmClose: (view) => {
        const { state } = useRecording.getState();
        if (!state || state.step.kind === "ended" || state.folder !== recordingFolder(view.state)) return undefined;
        return {
          title: "Stop recording?", message: "The recording ends with its tab.", warning: "The scene that is being recorded is lost. Finished ones are kept.",
          subject: { icon: null, name: state.title, detail: state.command }, confirmLabel: "Stop and close", tone: "caution",
        };
      },
    });
    ctx.subscriptions.push(...[startWorkspaceExtensions(), startExtensionPackages(), startRecordings(), startApprovalNotice(), startReviewNotice()].map((dispose) => ({ dispose })));
  },
});
