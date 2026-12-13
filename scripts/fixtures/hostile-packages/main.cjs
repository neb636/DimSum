// The app as `electron .` starts it, with one more kind of extension package: the app itself has none yet, so QA brings
// its own from inside the main process, before the window opens. Only a run from source can be started this way: the
// packaged app loads nothing but its own archive (scripts/harden-package.mjs).
/* global module, require, __dirname, process */
/* eslint-disable @typescript-eslint/no-require-imports -- Electron loads it as the app does its own entry, which is CommonJS. */
const path = require("node:path");
const { app } = require("electron");

const root = path.resolve(__dirname, "../../..");
app.setAppPath(root);
const main = (file) => require(path.join(root, "dist-electron/main", file));
const { agentProviders, extensionPackages } = main("index.js");
const { OpenCodeAgentProvider } = main("providers/opencode-agent-provider.js");
const { manifestFields } = main("extension-packages/manifest.js");
const { z } = require("zod");

/** A small agent CLI kind: enough to run a package's logic for real, and nothing the app would ship. */
const kind = {
  id: "qa-agent",
  label: "QA agent",
  rules: 1,
  manifest: z.strictObject({ ...manifestFields, kind: z.literal("qa-agent"), logic: manifestFields.logic.unwrap(), program: z.string().max(200) }),
  files: /\.ts$/,
  modules: { "@qa/helpers": "export const shout = (text: string) => text.toUpperCase();" },
  functions: () => ["detect"],
  check: (_snapshot, manifest) => manifest.program.includes("--yolo") ? [{ check: "P6", message: "The program skips permissions.", file: "extension.json" }] : [],
  approval: (manifest) => ({ question: "to run as a QA agent", facts: [{ label: "Program", value: manifest.program }], consequence: "DimSum will type your prompts into this program." }),
  // It has logic, so it has to pass recordings, tests and a review like any other: here there is nothing to record.
  evidence: { scenarios: () => [], versionArgs: () => undefined, gaps: () => [], words: (shows) => shows, test: async () => [], explain: () => [], play: async () => { throw new Error("Nothing to record."); } },
  review: {
    intro: "A package for QA.", challenge: "Find what is missing.", criteria: [{ id: "Q1", text: "It is what it says" }],
    passes: [{ id: "all", label: "All", criteria: ["Q1"], task: "Judge it." }],
    evidence: () => [], screens: () => new Map(), fooled: async () => undefined,
    flaws: [{ id: "comment", pass: "all", criteria: ["Q1"], plant: async ({ files, manifest }) => ({ files: new Map([...files, [manifest.logic, `// planted by QA\n${files.get(manifest.logic)}`]]), lines: ["// planted by QA"] }) }],
  },
  activate({ folder, digest, manifest, logic }) {
    if (manifest.description === "Fails to start.") throw new Error("This one never starts.");
    const ask = (screen) => logic.call("detect", screen, 25);
    (globalThis.qaRunning ??= {})[folder] = { digest, ask, logic };
    const remove = agentProviders.add(Object.assign(new OpenCodeAgentProvider(), { id: `${folder}.agent`, label: manifest.name, vendor: "QA", icon: manifest.icon, executable: manifest.program }));
    return { dispose: () => { delete globalThis.qaRunning[folder]; remove(); logic.dispose(); } };
  },
};
if (process.env.QA_KIND !== "none") extensionPackages.kinds.set(kind.id, { ...kind, rules: Number(process.env.QA_KIND_RULES) || kind.rules });
globalThis.qaMain = main;
globalThis.qaRequire = require;
globalThis.qaPass = require("../passing-review.cjs")(extensionPackages);
module.exports = {};
