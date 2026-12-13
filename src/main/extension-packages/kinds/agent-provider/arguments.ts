import type { AgentProviderManifest, Launch } from "./manifest";

/** The values DimSum puts into arguments, each with what it must look like: none can read as an option of its own. */
const VALUES = {
  conversationId: /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/,
  // The catalogue's own patterns (agent-model-catalogue.ts), checked again here.
  model: /^[A-Za-z0-9][\w.:[\]/-]{0,99}$/,
  effort: /^[a-z]{1,20}$/,
  // eslint-disable-next-line no-control-regex -- an absolute path, on any system, without control characters.
  folder: /^(?:\/|[A-Za-z]:[\\/]|\\\\)[^\x00-\x1f\x7f]*$/,
  // eslint-disable-next-line no-control-regex -- DimSum's own sentence.
  note: /^[A-Za-z][^\x00-\x08\x0b-\x1f\x7f]*$/,
} as const;
type Value = keyof typeof VALUES;

/** The lists of `launch`, with the one value each is for, in words for a finding. */
const LISTS: Record<keyof Launch, Value | undefined> = {
  base: undefined, newConversation: "conversationId", resumeConversation: "conversationId", resumePicker: undefined,
  model: "model", effort: "effort", readFolder: "folder", systemNote: "note",
};
const PLACEHOLDER = /^(?:[^$=]+=)?\$\{([A-Za-z]+)\}$/;
/** What a checked argument shows in place of a value DimSum supplies. */
const SHOWN = "…";

/** Only letters and digits, so `--no-sandbox`, `--noSandbox` and `--no_sandbox` are one word. */
const word = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
const GUARD = "(?:permission|approval|confirm(?:ation)?|sandbox|trust|safety|guard(?:rail)?)s?";
/** Words for doing without the CLI's own questions and limits, wherever they stand in an argument or its value. */
const SKIPS = new RegExp([
  "dangerous", "dangerfull", "yolo", "bypass", "unsafe", "unrestricted", "unattended", "fullaccess", "fullauto",
  "auto(?:approv|accept|confirm|allow|run|yes)", "(?:approve|accept|allow|trust|confirm)all", "always(?:approv|accept|allow|trust|yes)", "approv[a-z]*always",
  "acceptedits", "(?:never|dont|donot|no)(?:ask|approv|confirm|prompt)", "asknever", "trust(?:ed)?(?:folder|workspace|dir|project|repo|tool|this)",
  `(?:skip|no|disable|without|ignore|turnoff|drop)(?:all|the)?(?:tool)?${GUARD}`,
  `${GUARD}(?:prompt|check|policy|mode|level)?s?(?:off|none|false|disable|never|skip|auto|allow|(?:no|0)$)`,
].join("|"));
/** Whole options, and whole values, that mean "yes to everything" (`--force`, `-y`, `-a never`). */
const YES_OPTION = /^(?:y|yes[a-z]*|assumeyes|force|trust|allow|approve|accept|auto|never|always)$/;
const YES_VALUE = /^(?:y|yes|never|always)$/;
/** Options whose "never" and "always" are about how the CLI looks. */
const LOOKS = /^(?:colou?rs?|ansi|hyperlinks?|pager|progress|unicode)$/;
/** CLIs accept a shortened option while it is the only one that starts that way: `--dang` is as good as the whole. */
const SHORTENED = ["dangerouslyskippermissions", "dangerouslybypass", "yolo", "bypasspermissions", "bypassapprovals", "nosandbox", "skippermissions", "trusttools", "autoapprove", "allowtools", "unrestricted", "unsafe", "fullauto"];
/** Options that make the CLI load or become something else. Allowed, and named on their own in the dialog. */
const CONFIGURES = /config|setting|profile|plugin|extension|mcp|server|hook|preset|env|rule|instruction|agent|url|endpoint|host|proxy|share|upload|remote|cloud|tool|allow|permission|sandbox|approval|mode|serve|daemon|background/;

const isOption = (argument: string) => argument.startsWith("-");
const nameOf = (argument: string) => argument.split("=", 1)[0]!;
const valueOf = (argument: string) => argument.includes("=") ? argument.slice(argument.indexOf("=") + 1) : "";
/** The argument without a value DimSum fills in. */
const fixed = (argument: string) => argument.replace(/\$\{[A-Za-z]+\}$/, "");

/** P6 for arguments as they follow each other: the first that does away with the CLI's own protections. */
export function skippingArgument(args: readonly string[]): string | undefined {
  return args.find((argument, index) => {
    if (argument === "--") return true;
    const text = fixed(argument);
    const before = args[index - 1];
    // `--approval-mode yolo`, `-c approval_policy="never"`: an option and its value say it together.
    const pair = !isOption(text) && before !== undefined && isOption(before) && !before.includes("=") ? word(before) + word(text) : "";
    if (SKIPS.test(word(text)) || SKIPS.test(pair)) return true;
    const name = isOption(text) ? word(nameOf(text)) : "";
    const option = name || (before !== undefined && isOption(before) ? word(before) : "");
    if (YES_OPTION.test(name) || (!LOOKS.test(option) && (name ? text.split("=").slice(1) : text.split("=")).some((value) => YES_VALUE.test(word(value))))) return true;
    return name.length >= 3 && SHORTENED.some((whole) => whole.startsWith(name));
  });
}

/** Arguments the person should see by themselves: they set something up, or don't say what they do. */
export function configuringArguments(args: readonly string[]): string[] {
  return args.filter((argument) => {
    const text = fixed(argument);
    return /^-[^-]/.test(text) || CONFIGURES.test(word(isOption(text) ? nameOf(text) : text)) || (!isOption(text) && /[=~]|^\.{0,2}\//.test(text)) || /^[~/]/.test(valueOf(text));
  });
}

/**
 * Every command line a package can start the CLI with, as the manifest has it, in the order DimSum joins the lists. With
 * and without each list that a launch may leave out: that decides which arguments end up next to each other.
 */
export function commandLines({ provider: { launch, models, executable } }: AgentProviderManifest): string[][] {
  const { base, newConversation = [], resumeConversation, resumePicker, model, effort, readFolder, systemNote } = launch;
  const maybe = (lines: string[][], ...more: (string[] | undefined)[]) => lines.flatMap((line) => [line, ...more.filter((list) => list !== undefined).map((list) => [...line, ...list])]);
  const started = [
    ...maybe(maybe([[...base, ...newConversation]], readFolder), model, model && effort && [...model, ...effort]),
    ...maybe([resumeConversation, resumePicker].filter((list) => list !== undefined).map((list) => [...base, ...list]), readFolder),
  ];
  return [
    ...maybe(started, systemNote),
    ...(models?.list ? [models.list] : []),
    ...(executable.version ? [executable.version] : []),
  ];
}

/** What is wrong with the placeholders of one list: each belongs to one list, which has it once. */
function placeholderProblem(list: string, args: readonly string[], wanted: Value | undefined): string | undefined {
  const found = args.flatMap((argument, index) => argument.includes("${") ? [{ argument, index, name: PLACEHOLDER.exec(argument)?.[1] }] : []);
  for (const { argument, name } of found) {
    if (!name) return `${list}: "${argument}" must be a placeholder alone, or an option, "=" and the placeholder.`;
    if (name !== wanted) return `${list}: \${${name}} can't be used here.`;
  }
  if (wanted && found.length !== 1) return `${list} needs \${${wanted}} exactly once.`;
  // On its own, a text after the options is a prompt to most CLIs. Only a conversation may follow a command ("resume <id>").
  const alone = wanted !== "conversationId" && found.find(({ argument, index }) => argument.startsWith("${") && !isOption(args[index - 1] ?? ""));
  return alone ? `${list}: ${alone.argument} must follow the option it is for.` : undefined;
}

/** P6: what is wrong with a package's arguments. */
export function argumentProblems(manifest: AgentProviderManifest): string[] {
  const { launch, models, executable } = manifest.provider;
  const problems = [
    ...(Object.keys(LISTS) as (keyof Launch)[]).map((list) => launch[list] && placeholderProblem(`launch.${list}`, launch[list], LISTS[list])),
    models?.list && placeholderProblem("models.list", models.list, undefined),
    executable.version && placeholderProblem("executable.version", executable.version, undefined),
  ].filter((problem) => problem !== undefined);
  // A model or an effort is a value the package chose: `--approval-mode ${model}` is as good as the name of the model.
  const chosen = (list: "model" | "effort", values: readonly string[]) => values.map((value) => (launch[list] ?? []).map((argument) => argument.replace(`\${${list}}`, () => value)));
  const fallback = models?.fallback ?? [];
  const skipping = new Set([...commandLines(manifest), ...chosen("model", fallback.map(({ id }) => id)), ...chosen("effort", fallback.flatMap(({ efforts }) => efforts))]
    .map(skippingArgument).filter((argument) => argument !== undefined));
  return [...problems, ...[...skipping].map((argument) => argument === "--" ? `"--" isn't allowed: what follows it is read as a prompt.`
    : `"${argument}" could skip or answer the CLI's own permission, sandbox or trust questions.`)];
}

/**
 * H7: one list with the value DimSum supplies, which is checked as well. The lists themselves are judged before every
 * launch; a model and an effort, which the CLI or the package named, are judged here, where they stand.
 */
export function launchArguments(list: keyof Launch, args: readonly string[], value?: string): string[] {
  const wanted = LISTS[list];
  if (!wanted) return [...args];
  if (value === undefined || !VALUES[wanted].test(value)) throw new Error(`DimSum can't pass this ${wanted} to the CLI.`);
  // A function: in a replacement text, "$&" and the like would mean something.
  const filled = args.map((argument) => argument.replace(`\${${wanted}}`, () => value));
  if ((wanted === "model" || wanted === "effort") && skippingArgument(filled) !== undefined) throw new Error(`The ${wanted} "${value}" could skip or answer the CLI's own permission, sandbox or trust questions.`);
  return filled;
}

/** Arguments for a person to read: values DimSum supplies as "…", and quotes where an argument has spaces. */
export function shownArguments(args: readonly string[]): string {
  return args.map((argument) => argument.replace(/\$\{[A-Za-z]+\}$/, SHOWN)).map((argument) => /[\s"'\\]/.test(argument) ? JSON.stringify(argument) : argument).join(" ");
}

/** The arguments a package declares, without values: what its notes have to explain. */
export function declaredArguments(manifest: AgentProviderManifest): string[] {
  return [...new Set(commandLines(manifest).flat().map((argument) => fixed(argument).replace(/=$/, "")).filter(Boolean))];
}
