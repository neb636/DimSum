import { readFileSync } from "node:fs";
import path from "node:path";
import { APP_NAME } from "../../../../shared/app-identity";
import type { PackageFinding } from "../../../../shared/extension-packages";
import { RESERVED_PROVIDER_IDS } from "../../../../shared/provider-ids";
import type { AgentProviderRegistry } from "../../../agent-provider-registry";
import { NOTES_FILE, type ExtensionKind } from "..";
import { mistakenFor, mixesAlphabets } from "../../text";
import { packageAdapter } from "./adapter";
import { agentProviderAuthoring } from "./authoring";
import { argumentProblems, commandLines, configuringArguments, shownArguments } from "./arguments";
import { agentProviderManifest, type AgentProviderManifest, type Launch } from "./manifest";
import { noteFindings } from "./notes";
import { commandProblem, locateProgram } from "./programs";
import { agentProviderReview } from "./review";
import { gaps, play, scenarios, SHOWS, type Shows } from "./scenarios";
import { explain, testLogic } from "./tests";

const MANIFEST_FILE = "extension.json";
/** The module a package's logic imports. scripts/build-sdk.mjs puts it beside this file, as one module. */
const HELPERS = "@dimsum/sdk/agent-provider";

const LAUNCH_FACTS: [keyof Launch, string][] = [
  ["newConversation", "New conversation"], ["resumeConversation", "Resume"], ["resumePicker", "Pick a conversation"],
  ["model", "Model"], ["effort", "Effort"], ["readFolder", "Attachments"], ["systemNote", `${APP_NAME}'s note`],
];

/** Agent CLIs (plans/generated-extensions/provider-api.md): a package that starts a CLI and reads its screen. */
export function agentProviderKind({ providers, workspaces }: { providers: AgentProviderRegistry; workspaces: () => string[] }): ExtensionKind<AgentProviderManifest> {
  // The harnesses DimSum ships: what people call each, which is also its command, and the program it runs.
  const builtin = () => providers.list().filter((provider) => providers.sourceOf(provider) === "builtin");
  const harnesses = () => builtin().map((provider) => ({ command: provider.id.split(".")[0]!, program: provider.executable }));
  const helpers = readFileSync(path.join(__dirname, "sdk.js"), "utf8");
  const find = (command: string) => locateProgram(command, { builtin: harnesses(), workspaces: workspaces() });
  const locate = (manifest: AgentProviderManifest) => find(manifest.provider.executable.command);
  const reserved = () => [APP_NAME, ...builtin().flatMap(({ label, id }) => [label, id.split(".")[0]!])];

  return {
    id: "agent-provider",
    label: "Agent CLI",
    rules: 1,
    manifest: agentProviderManifest,
    files: /\.ts$/,
    modules: { [HELPERS]: helpers },
    functions: ({ provider: { planning, models } }) => ["detect",
      ...(planning ? ["mode"] : []),
      ...(planning && ("command" in planning.enter || "command" in planning.leave) ? ["commandTyped"] : []),
      ...(models?.list ? ["parseModels"] : [])],
    check(snapshot, manifest, folder) {
      const { provider } = manifest;
      const findings: PackageFinding[] = [];
      const refuse = (check: string, message: string) => { findings.push({ check, message, file: MANIFEST_FILE }); };
      if (!provider.id.startsWith(`${folder}.`)) refuse("P4", `provider.id must start with the folder's name: "${folder}.…".`);
      if (RESERVED_PROVIDER_IDS.includes(provider.id) || builtin().some(({ id }) => id === provider.id)) refuse("P4", `The id ${provider.id} belongs to ${APP_NAME}.`);
      if (mixesAlphabets(provider.vendor)) refuse("P4", "The vendor mixes letters of different alphabets.");
      const taken = mistakenFor(provider.vendor, [APP_NAME, ...builtin().map(({ label }) => label)]);
      if (taken) refuse("P4", `The vendor could be mistaken for ${taken}.`);
      const program = commandProblem(provider.executable.command, harnesses().map(({ command }) => command));
      if (program) refuse("P5", program);
      for (const problem of argumentProblems(manifest)) refuse("P6", problem);
      return [...findings, ...noteFindings(snapshot.files.get(NOTES_FILE), manifest)];
    },
    program(manifest) {
      const { command } = manifest.provider.executable;
      const { path: found, problem } = locate(manifest);
      return found ? { path: found } : { finding: { check: "P5", message: problem ?? `${APP_NAME} can't find ${command}. Install it first.`, file: MANIFEST_FILE }, missing: !problem };
    },
    approval(manifest, program) {
      const { launch, executable, models, planning } = manifest.provider;
      const fact = (label: string, value: string | undefined) => value ? [{ label, value }] : [];
      const configuring = [...new Set(commandLines(manifest).flatMap(configuringArguments))];
      const keys = planning && [...new Set([planning.enter, planning.leave].map((how) => "cycle" in how ? how.cycle : how.command))].join(", ");
      return {
        question: "to run as an agent",
        facts: [
          ...fact("Program", program),
          ...fact("Starts with", shownArguments([executable.command, ...launch.base])),
          ...LAUNCH_FACTS.flatMap(([list, label]) => fact(label, launch[list] && shownArguments(launch[list]))),
          ...fact("Also runs", [models?.list, executable.version].filter((args) => args !== undefined).map((args) => shownArguments([executable.command, ...args])).join(" and ")),
          ...fact("Configures it with", configuring.length ? shownArguments(configuring) : undefined),
          ...fact("Plan mode", keys),
          ...fact("Tested with", executable.tested?.join(", ") ?? "no version is named"),
        ],
        consequence: `${APP_NAME} will type your prompts into this program. The program has your account's access, like anything you run in a terminal. Its sessions show an "Extension" tag.`,
      };
    },
    evidence: {
      scenarios, play, gaps, explain, test: testLogic,
      versionArgs: (manifest) => manifest.provider.executable.version,
      words: (shows) => SHOWS[shows as Shows] ?? shows,
    },
    authoring: agentProviderAuthoring({ harnesses: () => harnesses().map(({ command }) => command), reserved, locate: find }),
    review: agentProviderReview({ name: HELPERS, text: helpers }),
    activate({ manifest, folder, logic, program, moved, stopped, tested }) {
      if (!logic || !program) throw new Error("An agent CLI needs its logic and an approved program.");
      const { adapter, dispose, recorded } = packageAdapter({ manifest, folder, logic, program, host: {
        locate: () => locate(manifest), moved, stopped, tested, noteChanged: () => providers.refreshed(adapter),
      } });
      const remove = providers.add(adapter);
      return { dispose: () => { remove(); dispose(); }, recorded };
    },
  };
}
