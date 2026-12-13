import { z } from "zod";
import { manifestFields, plainText } from "../../manifest";

/** A list of arguments. Plain, printable text, so none can look like another or hide a part in the approval dialog. */
const list = (limit = 20) => z.array(z.string().max(200).regex(/^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/, "must be printable ASCII without spaces around it")).max(limit)
  .refine((args) => args.join(" ").length <= 400, "must be at most 400 characters in total");
const filled = (limit?: number) => list(limit).min(1);

const model = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9][\w.:[\]/-]{0,99}$/),
  label: plainText(60),
  efforts: z.array(z.string().regex(/^[a-z]{1,20}$/)).max(10),
});

/** Keys by name, never as the bytes they send. More are added when a CLI needs one. */
export const MODE_KEYS = { "shift+tab": "\x1b[Z", tab: "\t" } as const;
export const INTERRUPT_KEYS = { escape: "\x1b", "ctrl+c": "\x03" } as const;
const names = <Key extends string>(keys: Record<Key, string>) => z.enum(Object.keys(keys) as [Key, ...Key[]]);
const modeSwitch = z.union([
  z.strictObject({ cycle: names(MODE_KEYS) }),
  z.strictObject({ command: z.string().regex(/^\/[a-z][a-z0-9-]{0,30}$/) }),
]);

const launch = z.strictObject({
  base: list(),
  newConversation: filled().optional(),
  resumeConversation: filled().optional(),
  resumePicker: filled().optional(),
  model: filled().optional(),
  effort: filled().optional(),
  readFolder: filled().optional(),
  systemNote: filled().optional(),
});

/** The manifest of an agent CLI package (plans/generated-extensions/provider-api.md). */
export const agentProviderManifest = z.strictObject({
  ...manifestFields,
  kind: z.literal("agent-provider"),
  logic: manifestFields.logic.unwrap(),
  provider: z.strictObject({
    id: z.string().regex(/^[a-z0-9-]+\.[a-z0-9-]{1,40}$/),
    vendor: plainText(40),
    executable: z.strictObject({
      /** A name to look up, never a path or a line for a shell. */
      command: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, "must be the name of a program, without a path or arguments"),
      version: filled(2).optional(),
      tested: z.array(z.string().regex(/^\d+(?:\.\d+)+(?:[-+][\w.+-]+)?$/).max(40)).min(1).max(20).optional(),
    }).refine(({ version, tested }) => !version === !tested, "version and tested belong together"),
    launch,
    models: z.strictObject({
      list: filled().optional(),
      fallback: z.array(model).max(50).optional(),
    }).refine(({ list: command, fallback }) => command || fallback?.length, "must have a list or a fallback").optional(),
    input: z.strictObject({
      interrupt: names(INTERRUPT_KEYS),
      interruptPresses: z.union([z.literal(1), z.literal(2)]).optional(),
      // Literal text a person would never type by chance: "${number}" stands for digits.
      pasteMarker: z.string().max(80).regex(/^[\x21-\x7e][\x20-\x7e]*[\x21-\x7e]$/)
        .refine((text) => text.split("${number}").length === 2 && text.replace("${number}", "").replace(/[^A-Za-z]/g, "").length >= 5, "must have ${number} once, and at least 5 letters").optional(),
    }).refine(({ interrupt, interruptPresses }) => interrupt !== "ctrl+c" || interruptPresses !== 2, "ctrl+c is pressed once: a second one quits many CLIs"),
    startup: z.strictObject({ settleMs: z.int().min(0).max(5_000) }).optional(),
    planning: z.strictObject({ enter: modeSwitch, leave: modeSwitch, unsafeModes: z.array(plainText(40)).max(10).optional() }).optional(),
  }).superRefine(({ launch: lists, models }, context) => {
    const refuse = (message: string) => context.addIssue({ code: "custom", message, path: ["launch"] });
    if (!lists.newConversation !== !lists.resumeConversation) refuse("newConversation and resumeConversation belong together: an id is only worth giving when it can be used again");
    if (!lists.model !== !models) refuse("model and provider.models belong together");
    if (lists.effort && !lists.model) refuse("effort needs model");
    if (!lists.effort && models?.fallback?.some((item) => item.efforts.length)) refuse("a model with efforts needs effort");
  }),
});
export type AgentProviderManifest = z.infer<typeof agentProviderManifest>;
export type Launch = AgentProviderManifest["provider"]["launch"];
