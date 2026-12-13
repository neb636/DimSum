import { app, BrowserWindow, dialog } from "electron";
import path from "node:path";
import { APP_NAME } from "../../shared/app-identity";
import type { ApprovalSummary, Scenario } from "./kinds";
import { forDialog } from "./text";

/**
 * Whether a package may be turned on without the adversarial review, which doesn't exist until milestone 5: only for
 * QA, in a run from source. The packaged app never looks at the variable, so until then it can't turn any package on.
 * Milestone 5 replaces this with the review's verdict in the receipt.
 */
export function unreviewedPackagesAllowed(): boolean {
  return !app.isPackaged && process.env.WORKBENCH_QA_UNREVIEWED_PACKAGES === "1";
}

/** A system dialog: no page, extension or agent can draw it or answer it. Cancel is the default. */
export async function askPerson(options: { title: string; message: string; detail: string; allow: string }): Promise<boolean> {
  const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const box: Electron.MessageBoxOptions = {
    type: "warning", title: options.title, message: options.message, detail: options.detail,
    buttons: [options.allow, "Cancel"], defaultId: 1, cancelId: 1, noLink: true,
  };
  const { response } = window ? await dialog.showMessageBox(window, box) : await dialog.showMessageBox(box);
  return response === 0;
}

/** The first bytes of a digest, short enough to compare by eye. */
export const shortDigest = (digest: string) => `${digest.slice(0, 4)} ${digest.slice(4, 8)}`;

/** Asks whether this version of a package may run. `previous` is what was allowed before: another version, or this one with its program elsewhere. */
export function askAboutPackage(name: string, digest: string, summary: ApprovalSummary, previous?: ApprovalSummary, newVersion = Boolean(previous)): Promise<boolean> {
  const facts = summary.facts.map(({ label, value }) => {
    const before = previous?.facts.find((fact) => fact.label === label)?.value;
    const changed = previous && before !== value ? ` (${before === undefined ? "new" : `was: ${forDialog(before, 500)}`})` : "";
    return `${label}: ${forDialog(value, 500)}${changed}`;
  });
  const dropped = previous?.facts.filter((fact) => !summary.facts.some(({ label }) => label === fact.label)).map(({ label }) => label) ?? [];
  return askPerson({
    title: "Allow extension?",
    message: `Allow ${newVersion ? "the new version of " : ""}"${forDialog(name, 40)}" ${summary.question}?`,
    detail: [
      [...facts, ...(dropped.length ? [`No longer stated: ${dropped.join(", ")}`] : []), "Review: none", `Version: ${shortDigest(digest)}`].join("\n"),
      summary.consequence,
      `${APP_NAME} asks again when the extension changes.`,
    ].join("\n\n"),
    allow: "Allow",
  });
}

/** Asks whether a package's program may be started and recorded. Every time: a recording may cost something, and runs a program the package names. */
export function askAboutRecording({ name, program, scenes, versionArgs, askedBy }: { name: string; program: string; scenes: readonly Scenario[]; versionArgs?: readonly string[]; askedBy: string }): Promise<boolean> {
  const prompts = scenes.reduce((sum, scene) => sum + scene.prompts, 0);
  const commands = [...new Set(scenes.flatMap((scene) => scene.commands))];
  return askPerson({
    title: "Record program?",
    message: `Run the program of "${forDialog(name, 40)}" and record its screen?`,
    detail: [
      [
        `Program: ${forDialog(program, 500)}`,
        ...commands.map((command) => `Runs: ${forDialog(command, 500)}`),
        ...(versionArgs ? [`Runs now and later, to see whether the recording still fits its version: ${forDialog([path.basename(program), ...versionArgs].join(" "), 200)}`] : []),
        `Records: ${forDialog(scenes.map(({ label }) => label).join(", "), 800)}`,
        prompts ? `Sends ${prompts === 1 ? "1 prompt" : `${prompts} prompts`}, which your account with it may be charged for.` : "Sends no prompt.",
      ].join("\n"),
      `It runs in a new, empty folder, with your account's access, like anything you run in a terminal. You see it run. ${APP_NAME} types fixed texts and never answers what it asks: you do.`,
      `The recording stays on this computer. Names, paths, email addresses and likely secrets are replaced in it, and the agent that works on this extension can read it. ${askedBy}`,
    ].join("\n\n"),
    allow: prompts ? `Run and Send ${prompts === 1 ? "1 Prompt" : `${prompts} Prompts`}` : "Run",
  });
}
