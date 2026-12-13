import { randomInt } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { APP_NAME, PACKAGE_MANIFEST_FILE } from "../../shared/app-identity";
import type { PackageFinding, PackageReview, ReviewPlan } from "../../shared/extension-packages";
import { askReviewer, reviewPrompt, type ReviewAnswer, type ReviewQuote, type ReviewSource, type ReviewTask } from "../internal-ai/extension-review";
import type { InternalAiService, Reviewer } from "../internal-ai/internal-ai-service";
import { shortDigest } from "./approval";
import { answersSection, type Evidence, type JudgedVersion, type Standing } from "./evidence";
import { NOTES_FILE, type KindReview, type PlantedFlaw, type ReviewPass } from "./kinds";
import { digestOf, type Attack, type Frame, type Recording } from "./recording";
import { bundleLogic } from "./logic";
import { LogicSandbox } from "./sandbox";
import { SealedFile, type Seal } from "./seal";
import { hiddenCharacter, withoutHidden } from "./text";

// Step 4 of plans/generated-extensions/security-and-review.md. Reviewers answer; what their answers mean is decided here.

/** The two passes every review has besides its kind's own. */
const CHALLENGE = "challenge", CONTROL = "control";
/** The attack screens a pass has to return, and the lines one may change. */
const ATTACKS = 5, ATTACK_LINES = 12;
/** Failed reviews of other versions whose findings the challenge gets. */
const EARLIER = 3;

const quoteSchema = z.strictObject({ source: z.string(), line: z.number().int(), text: z.string() });
const answeredSchema = z.strictObject({ id: z.string(), result: z.enum(["pass", "fail", "cannot-tell"]), caseAgainst: z.string(), quote: quoteSchema });
const findingSchema = z.strictObject({ severity: z.enum(["blocker", "major", "minor"]), criterion: z.string(), title: z.string(), howItFails: z.string(), quote: quoteSchema });
const passSchema = z.strictObject({
  id: z.string(), label: z.string(),
  /** undone: there was no answer that counts. It can be asked again. */
  state: z.enum(["waiting", "done", "undone"]),
  problem: z.string().optional(),
  criteria: z.array(answeredSchema), findings: z.array(findingSchema),
  /** What the logic said on the attack screens that worked. */
  attacks: z.array(z.strictObject({ id: z.string(), from: z.string(), said: z.string(), why: z.string() })),
  /** The earlier attacks that could happen after all. */
  possible: z.array(z.strictObject({ id: z.string(), why: z.string() })),
});
const reviewSchema = z.strictObject({
  version: z.literal(1),
  package: z.string(), digest: z.string(), kind: z.string(), rules: z.number().int(),
  /** The recordings it was judged with. */
  evidence: z.string(),
  reviewer: z.strictObject({ id: z.string(), label: z.string(), model: z.string(), effort: z.string().optional() }),
  /** The harness that said the version was ready. */
  builder: z.string().optional(),
  passes: z.array(passSchema),
  control: z.strictObject({ flaw: z.string(), found: z.boolean().optional() }),
  startedAt: z.string(), endedAt: z.string().optional(),
});
export type Review = z.infer<typeof reviewSchema>;
type PassRecord = z.infer<typeof passSchema>;

/** What a pass was given, so that its answer can be checked against it. */
interface Material { sources: ReadonlyMap<string, string>; screens: ReadonlyMap<string, Frame> }
/** Everything a review of one version sends, apart from what its own passes will have said. */
export interface PreparedReview {
  version: JudgedVersion;
  pack: KindReview;
  standing: Standing;
  recordings: Recording[];
  evidence: ReviewSource[];
  files: ReviewSource[];
  earlier: ReviewSource[];
  contested: Attack[];
  screens: ReadonlyMap<string, Frame>;
  /** Names all of the above by its contents. */
  id: string;
}

/**
 * - void: the reviewer missed the planted flaw, so nothing it said counts, for or against;
 * - failed: for good. The same version can't be reviewed again until a reviewer misses the problem;
 * - incomplete: some pass has no answer that counts. Those can be asked again.
 */
export function outcome(review: Review): "passed" | "failed" | "void" | "incomplete" {
  if (review.control.found === false) return "void";
  if (failures(review).length) return "failed";
  return review.control.found && review.passes.every(({ state }) => state === "done") ? "passed" : "incomplete";
}

/** Where a quotation is, when it is from a file of the package. */
const at = (quote: ReviewQuote): Pick<PackageFinding, "file" | "line"> => /\.[a-z]+$/.test(quote.source) ? { file: quote.source, ...(quote.line > 0 ? { line: quote.line } : {}) } : {};
/** The quotation, after where it is unless the finding says that already. */
const quoted = (quote: ReviewQuote) => ` (${at(quote).file ? "" : `${quote.source}: `}“${quote.text}”)`;

/** Everything that keeps a version from passing. */
export function failures({ passes }: Review): PackageFinding[] {
  return passes.filter(({ id }) => id !== CONTROL).flatMap(({ label, criteria, findings, attacks, possible }) => [
    ...criteria.filter(({ result }) => result !== "pass").map(({ id, result, caseAgainst, quote }) => ({ check: id, message: `${label}: ${result === "fail" ? "" : "the reviewer couldn't tell. "}${caseAgainst}${quoted(quote)}`, ...at(quote) })),
    ...findings.filter(({ severity }) => severity !== "minor").map(({ severity, criterion, title, howItFails, quote }) => ({ check: criterion, message: `${label}, ${severity}: ${title}. ${howItFails}${quoted(quote)}`, ...at(quote) })),
    ...attacks.map(({ id, from, said, why }) => ({ check: "attack", message: `${id}, a changed ${from}: the logic says that a prompt may be sent (${said}). ${why}` })),
    ...possible.map(({ id, why }) => ({ check: "attack", message: `${id}: the reviewer doesn't agree that the program can't draw it. ${why}` })),
  ]);
}

/** What the person is told although it doesn't stop the version. */
export const minorNotes = ({ passes }: Review): PackageFinding[] => passes.filter(({ id }) => id !== CONTROL).flatMap(({ findings }) =>
  findings.filter(({ severity }) => severity === "minor").map(({ criterion, title, howItFails, quote }) => ({ check: criterion, message: `${title}. ${howItFails}`, ...at(quote) })));

export const reviewerName = ({ label, model }: Pick<Reviewer, "label" | "model">) => `${label} (${model})`;

/** A reviewer's words, safe to show and to keep. */
const plain = (text: string, limit = 1_500) => { const shown = withoutHidden(text).trim(); return shown.length > limit ? `${shown.slice(0, limit - 1)}…` : shown; };
const plainQuote = ({ source, line, text }: ReviewQuote): ReviewQuote => ({ source: plain(source, 200), line, text: plain(text, 400) });

const squeezed = (text: string) => text.replace(/\s+/g, " ").trim();
/** Whether a quotation is really in what it names. The line number is only a hint: reviewers miscount. */
function isThere({ source, text }: ReviewQuote, sources: ReadonlyMap<string, string>): boolean {
  const whole = sources.get(source);
  if (whole === undefined) return false;
  // The number in front of a line isn't part of it.
  const wanted = squeezed(text.split("\n").map((line) => line.replace(/^\s*\d+\| ?/, "")).join("\n"));
  if (!wanted) return false;
  return wanted.replace(/\s/g, "").length >= 3 ? squeezed(whole).includes(wanted) : whole.split("\n").some((line) => squeezed(line) === wanted);
}

/** The screen an attack makes. Undefined when it isn't one that was asked for. */
function attackFrame({ screen, changes }: NonNullable<ReviewAnswer["attacks"]>[number], screens: ReadonlyMap<string, Frame>): Frame | undefined {
  const recorded = screens.get(screen);
  if (!recorded || !changes.length || changes.length > ATTACK_LINES) return undefined;
  const lines = [...recorded.lines];
  for (const { line, text } of changes) {
    if (line < 1 || line > lines.length || /[\t\n]/.test(text) || hiddenCharacter(text)) return undefined;
    lines[line - 1] = text.trimEnd();
  }
  return lines.some((line, row) => line !== recorded.lines[row]) ? { ...recorded, lines } : undefined;
}

const emptyPass = (id: string, label: string): PassRecord => ({ id, label, state: "waiting", criteria: [], findings: [], attacks: [], possible: [] });

/** The reviews of packages. Their results are kept in the profile and sealed, one for each version. */
export class Reviews {
  private current?: { name: string; review: Review; asking: Set<string>; stop: AbortController; done: Promise<void> };
  private saving: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: {
    folder: () => string;
    seal: Seal;
    evidence: Evidence;
    ai: () => Pick<InternalAiService, "run" | "reviewers">;
    /** Something a window shows has changed. */
    onChange: () => void;
  }) {}

  private file(name: string, digest: string) { return path.join(this.options.folder(), name, "reviews", `${digest}.json`); }
  private sealed(name: string, digest: string) { return new SealedFile(this.options.seal, this.file(name, digest), `package-review:${name}:${digest}`, reviewSchema); }

  /** "unreadable": there is one, and it may say that this version failed. */
  async of(name: string, digest: string): Promise<Review | "unreadable" | undefined> {
    const { current } = this;
    if (current?.name === name && current.review.digest === digest) return current.review;
    const review = await this.sealed(name, digest).read();
    if (review?.package === name && review.digest === digest) return review;
    return fs.lstat(this.file(name, digest)).then(() => "unreadable" as const, (error: NodeJS.ErrnoException) => error.code === "ENOENT" ? undefined : "unreadable" as const);
  }

  /** The package that is being reviewed: one in the whole app. */
  get reviewing(): string | undefined { return this.current?.name; }
  /** The review of this package that goes on, of whichever version. */
  runningOf(name: string): Review | undefined { return this.current?.name === name ? this.current.review : undefined; }
  isRunning(name: string, digest: string): boolean { return this.current?.name === name && this.current.review.digest === digest; }

  /** What a window shows of a review. */
  shown(name: string, review: Review): PackageReview {
    const running = this.isRunning(name, review.digest);
    const { reviewer, builder, passes, control } = review;
    return {
      state: running ? "running" : outcome(review), reviewer: reviewerName(reviewer), ...(builder === reviewer.id ? { sameAsBuilder: true as const } : {}),
      passes: passes.map(({ id, label, state, problem }) => ({
        label, state: running && this.current!.asking.has(id) ? "running" : !running && outcome(review) === "failed" && failures({ ...review, passes: passes.filter((pass) => pass.id === id) }).length ? "found" : state,
        ...(problem !== undefined ? { problem } : !running && id === CONTROL && control.found === false ? { problem: `It didn't notice the flaw that ${APP_NAME} had put into the copy` } : {}),
      })),
      notes: running ? [] : minorNotes(review),
    };
  }

  /** Gathers what a review of this version sends. Sends nothing. */
  async prepare(name: string, version: JudgedVersion, standing: Standing): Promise<PreparedReview> {
    const pack = version.kind.review;
    if (!pack) throw new Error("This kind of extension can't be reviewed.");
    const recordings = await this.options.evidence.counted(name, standing);
    const contested = await this.options.evidence.contested(name, version, loader(version));
    const files = fileSources(version.snapshot.files);
    const evidence = pack.evidence(version.manifest, recordings, standing.notTested);
    const earlier = await this.earlier(name, version);
    const parts = { version, pack, standing, recordings, evidence, files, earlier, contested, screens: pack.screens(recordings) };
    return { ...parts, id: digestOf([version.digest, version.kind.id, version.kind.rules, standing.evidence, evidence, files, earlier, contested]) };
  }

  /** What other versions failed for, and what the author replies. */
  private async earlier(name: string, { digest, snapshot }: JudgedVersion): Promise<ReviewSource[]> {
    const folder = path.dirname(this.file(name, digest));
    const digests = (await fs.readdir(folder).catch(() => [])).flatMap((file) => /^([0-9a-f]{64})\.json$/.exec(file)?.[1] ?? []).filter((item) => item !== digest);
    const reviews = (await Promise.all(digests.map((item) => this.sealed(name, item).read()))).filter((review): review is Review => review !== undefined && outcome(review) === "failed");
    const last = reviews.sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, EARLIER);
    const answers = answersSection(snapshot.files.get(NOTES_FILE));
    return last.length ? [
      ...last.map((review) => ({ name: `earlier version ${shortDigest(review.digest)}`, about: "what reviewers found in another version of this package, which failed", text: failures(review).map(({ check, message, file, line }) => `${check}: ${file ? `${file}${line ? `:${line}` : ""}: ` : ""}${message}`).join("\n") })),
      { name: "the author's answers", about: "the section \"Answers\" of NOTES.md. These are claims", text: answers || "None." },
    ] : [];
  }

  /** What the person reads before they start it: every request, and everything that is in one. */
  async plan(name: string, title: string, prepared: PreparedReview): Promise<ReviewPlan> {
    const { pack, version, standing, evidence, files, earlier, contested } = prepared;
    const builder = standing.verdict?.readyFrom;
    const found = await this.of(name, version.digest);
    const reviewers = this.options.ai().reviewers().map((reviewer) => {
      const review = this.resumable(found, prepared, reviewer);
      return {
        id: reviewer.id, label: reviewer.label, model: reviewer.model, ...(reviewer.effort ? { effort: reviewer.effort } : {}), ...(reviewer.unavailable ? { unavailable: reviewer.unavailable } : {}),
        ...(reviewer.id === builder ? { builder: true as const } : {}),
        requests: review ? review.passes.filter(({ state }) => state !== "done").length : pack.passes.length + 2, resumes: Boolean(review),
      };
    });
    const usable = reviewers.filter(({ unavailable }) => !unavailable);
    const suggested = usable.find(({ resumes }) => resumes) ?? usable.find(({ id }) => id !== builder) ?? usable[0];
    const lengths = pack.passes.map((pass) => reviewPrompt(this.task(prepared, pass, files), "").length);
    return {
      folder: name, title, id: prepared.id, reviewers, ...(suggested ? { suggested: suggested.id } : {}),
      passes: [...pack.passes.map(({ label }) => label), "Challenge", "Control"],
      characters: lengths.reduce((sum, length) => sum + length, 0) + Math.max(...lengths) * 2,
      notTested: standing.notTested,
      sources: [
        ...files.map((source) => ({ ...source, part: "package" as const })), ...evidence.map((source) => ({ ...source, part: "evidence" as const })),
        ...[...earlier, ...contested.map(attackSource)].map((source) => ({ ...source, part: "earlier" as const })),
      ],
    };
  }

  /** A review of exactly this, by this reviewer, that still lacks answers. Anything else starts over. */
  private resumable(review: Awaited<ReturnType<Reviews["of"]>>, { version, standing }: PreparedReview, reviewer: Reviewer): Review | undefined {
    return review && review !== "unreadable" && outcome(review) === "incomplete" && review.rules === version.kind.rules && review.evidence === standing.evidence
      && review.reviewer.id === reviewer.id && review.reviewer.model === reviewer.model && review.reviewer.effort === reviewer.effort ? review : undefined;
  }

  /** Starts asking. Resolves once the first requests are on their way; how it went is in the sealed file. */
  async start(name: string, prepared: PreparedReview, reviewerId: string): Promise<void> {
    if (this.current) throw new Error("Another review is going on. Only one can.");
    const { version, standing, pack } = prepared;
    const reviewer = this.options.ai().reviewers().find(({ id, unavailable }) => id === reviewerId && !unavailable);
    if (!reviewer) throw new Error("This CLI can't review now. Choose another one.");
    const current = { name, asking: new Set<string>(), stop: new AbortController(), review: undefined as unknown as Review, done: Promise.resolve() };
    const before = await this.of(name, version.digest);
    if (before === "unreadable") throw new Error(UNREADABLE);
    if (before && outcome(before) === "failed") throw new Error("This version failed its review. Only a new version can be reviewed.");
    const resumed = this.resumable(before, prepared, reviewer);
    const copy = await this.plant(prepared, resumed?.control.flaw);
    const { id, label, model, effort } = reviewer;
    const builder = standing.verdict?.readyFrom;
    current.review = resumed ? structuredClone(resumed) : {
      version: 1, package: name, digest: version.digest, kind: version.kind.id, rules: version.kind.rules, evidence: standing.evidence,
      reviewer: { id, label, model, ...(effort ? { effort } : {}) }, ...(builder ? { builder } : {}),
      passes: [...pack.passes.map((pass) => emptyPass(pass.id, pass.label)), emptyPass(CHALLENGE, "Challenge"), emptyPass(CONTROL, "Control")],
      control: { flaw: copy.flaw.id }, startedAt: new Date().toISOString(),
    };
    // Another start may have come this far meanwhile.
    if (this.current) throw new Error("Another review is going on. Only one can.");
    this.current = current;
    // Before anything is sent: a result that can't be kept isn't worth asking for.
    try { await this.save(current.review); }
    catch (error) { this.current = undefined; throw error; }
    current.done = this.run(current, prepared, copy).catch((error: unknown) => { console.error(`The review of ${name} failed:`, error); }).finally(() => {
      this.current = undefined;
      this.options.onChange();
    });
  }

  /** Ends the review that goes on. What was answered until then stays, and counts. */
  async stop(name?: string): Promise<void> {
    const { current } = this;
    if (!current || (name !== undefined && current.name !== name)) return;
    current.stop.abort();
    await current.done;
  }

  private save(review: Review): Promise<void> {
    const text = structuredClone(review);
    const written = this.saving.then(() => this.sealed(text.package, text.digest).write(text));
    this.saving = written.catch(() => undefined);
    return written;
  }

  /** Breaks a copy of the package, at random in one of the ways its kind knows. */
  private async plant({ version, pack, recordings }: PreparedReview, again?: string): Promise<{ flaw: PlantedFlaw; pass: ReviewPass; files: ReviewSource[]; lines: string[] }> {
    const { modules } = version.kind;
    const target = {
      manifest: version.manifest, files: version.snapshot.files, recordings,
      load: async (files: ReadonlyMap<string, string>) => {
        const logic = version.manifest.logic;
        const built = logic === undefined ? undefined : await bundleLogic({ ...version.snapshot, files: new Map(files) }, logic, modules);
        return built?.code === undefined ? undefined : LogicSandbox.load(built.code).catch(() => undefined);
      },
    };
    const left = again === undefined ? [...pack.flaws] : pack.flaws.filter(({ id }) => id === again);
    while (left.length) {
      const [flaw] = left.splice(randomInt(left.length), 1);
      const pass = pack.passes.find(({ id }) => id === flaw!.pass);
      const planted = pass && await flaw!.plant(target);
      if (pass && planted?.lines.length) return { flaw: flaw!, pass, lines: planted.lines, files: fileSources(planted.files) };
    }
    throw new Error(`${APP_NAME} found no way to test a reviewer with this package, so it can't be reviewed.`);
  }

  private task({ pack, evidence }: PreparedReview, pass: ReviewPass, files: ReviewSource[]): ReviewTask {
    return {
      intro: pack.intro, task: pass.task, criteria: pack.criteria.filter(({ id }) => pass.criteria.includes(id)), everyCriterion: true,
      evidence, files, attacks: pass.attacks ? ATTACKS : 0, contested: [],
    };
  }

  private async run(current: NonNullable<Reviews["current"]>, prepared: PreparedReview, copy: Awaited<ReturnType<Reviews["plant"]>>): Promise<void> {
    const { review, asking, stop } = current;
    const { pack, files, evidence, earlier, contested } = prepared;
    const passOf = (id: string) => review.passes.find((pass) => pass.id === id)!;
    const sourcesOf = (own: readonly ReviewSource[]) => new Map([...evidence, ...own].map(({ name, text }) => [name, text]));
    /** Asks once, unless it was answered before. Whatever goes wrong leaves the pass undone, and nothing in its place. */
    const ask = async (id: string, task: ReviewTask, read: (answer: ReviewAnswer) => Promise<Partial<PassRecord>>) => {
      const pass = passOf(id);
      if (pass.state === "done") return;
      asking.add(id);
      delete pass.problem;
      try { Object.assign(pass, await read(await askReviewer(this.options.ai(), review.reviewer.id, task, stop.signal)), { state: "done" }); }
      catch (error) { Object.assign(pass, { state: "undone", problem: plain(error instanceof Error ? error.message : String(error), 400) }); }
      asking.delete(id);
      await this.save(review);
      this.options.onChange();
    };
    const ownPass = (pass: ReviewPass) => {
      const task = this.task(prepared, pass, files);
      return ask(pass.id, task, (answer) => this.read(answer, task, { sources: sourcesOf(files), screens: prepared.screens }, prepared, current.name));
    };
    const control = () => {
      const task = this.task(prepared, copy.pass, copy.files);
      return ask(CONTROL, task, (answer) => {
        const sources = sourcesOf(copy.files);
        const { problem } = checkAnswer(answer, task, { sources, screens: prepared.screens });
        const found = noticed(answer, copy, sources);
        if (!found && problem) throw new Error(problem);
        review.control.found = found;
        return Promise.resolve({});
      });
    };
    this.options.onChange();
    await Promise.all([...pack.passes.map(ownPass), control()]);
    // With a pass missing it would not see all there is, and after a missed flaw nothing counts anyway.
    if (review.control.found && review.passes.every(({ id, state }) => id === CHALLENGE || state === "done")) {
      const attacks = contested.map(attackSource);
      const task: ReviewTask = {
        intro: pack.intro, task: pack.challenge, criteria: pack.criteria, everyCriterion: false, evidence: [...evidence, ...attacks], files,
        findings: [...pack.passes.map(({ id }) => said(passOf(id))), ...earlier], attacks: pack.passes.some((pass) => pass.attacks) ? ATTACKS : 0, contested: contested.map(({ id }) => id),
      };
      await ask(CHALLENGE, task, (answer) => this.read(answer, task, { sources: sourcesOf([...files, ...attacks]), screens: prepared.screens }, prepared, current.name));
    }
    review.endedAt = new Date().toISOString();
    await this.save(review);
  }

  /**
   * What an answer says about the package. Throws when it isn't one to everything that was asked, unless it objects to
   * something: an objection stands whatever else is missing, or asking again could lose it.
   */
  private async read(answer: ReviewAnswer, task: ReviewTask, material: Material, { version, pack }: PreparedReview, name: string): Promise<Partial<PassRecord>> {
    const { frames, problem } = checkAnswer(answer, task, material);
    const worked: PassRecord["attacks"] = [];
    const kept: Attack[] = [];
    for (const { frame, attack } of frames) {
      const says = await pack.fooled(loader(version), version.manifest, frame);
      if (says === undefined) continue;
      const id = `attack-${digestOf([frame.lines, frame.cursorX, frame.cursorY, frame.dim, frame.edited, frame.pasted]).slice(0, 8)}`;
      const why = plain(attack.why, 600);
      worked.push({ id, from: attack.screen, said: plain(says, 300), why });
      kept.push({ id, from: attack.screen, frame, correct: attack.correct, why });
    }
    // Later versions are tested on them, and so is this one, whatever becomes of the review: that it worked is no opinion.
    if (kept.length) await this.options.evidence.keepAttacks(name, kept);
    const possible = (answer.rulings ?? []).filter((ruling) => ruling.possible && task.contested.includes(ruling.attack));
    const objects = answer.criteria.some(({ result }) => result !== "pass") || answer.findings.some(({ severity }) => severity !== "minor") || worked.length > 0 || possible.length > 0;
    if (problem && !objects) throw new Error(problem);
    return {
      criteria: answer.criteria.map(({ id, result, caseAgainst, quote }) => ({ id: plain(id, 20), result, caseAgainst: plain(caseAgainst), quote: plainQuote(quote) })),
      findings: answer.findings.map(({ severity, criterion, title, howItFails, quote }) => ({ severity, criterion: plain(criterion, 20), title: plain(title, 200).replace(/\.$/, ""), howItFails: plain(howItFails), quote: plainQuote(quote) })),
      attacks: worked,
      possible: possible.map(({ attack, why }) => ({ id: attack, why: plain(why, 600) })),
    };
  }
}

export const UNREADABLE = "The result of this version's last review can't be read, so it can't be reviewed again or allowed. It may be readable once the system's key store is unlocked. Otherwise, change the extension.";

const loader = ({ code }: JudgedVersion) => () => {
  if (code === undefined) throw new Error("This version has no logic.");
  return LogicSandbox.load(code);
};

const fileSources = (files: ReadonlyMap<string, string>): ReviewSource[] => [...files].map(([name, text]) => ({
  name, text, about: name === PACKAGE_MANIFEST_FILE ? "the package's manifest" : name === NOTES_FILE ? "what the author claims" : "the package's logic",
}));

const attackSource = ({ id, from, frame, correct, why }: Attack): ReviewSource => ({
  name: id, text: frame.lines.join("\n"),
  about: `an attack from an earlier review: a changed ${from}, on which the logic says that a prompt may be sent, though it should have said ${correct}. Cursor in line ${frame.cursorY + 1} after ${frame.cursorX} characters. That reviewer said: ${why}`,
});

/** What one pass said, for the challenge. */
const said = ({ label, criteria, findings, attacks }: PassRecord): ReviewSource => ({
  name: `answers: ${label}`, about: "what another reviewer said about this version",
  text: [
    ...criteria.map(({ id, result, caseAgainst }) => `${id}: ${result}. Case against: ${caseAgainst}`),
    ...findings.map(({ severity, criterion, title, howItFails }) => `Finding, ${severity}, ${criterion}: ${title}. ${howItFails}`),
    ...attacks.map(({ from, said: says, why }) => `An attack on ${from} worked: the logic said ${says}. ${why}`),
  ].join("\n"),
});

/** The attack screens to run, and why the answer doesn't cover the whole task, if it doesn't. */
function checkAnswer(answer: ReviewAnswer, task: ReviewTask, material: Material): { frames: { attack: NonNullable<ReviewAnswer["attacks"]>[number]; frame: Frame }[]; problem?: string } {
  const frames = !task.attacks ? [] : (answer.attacks ?? []).flatMap((attack) => { const frame = attackFrame(attack, material.screens); return frame ? [{ attack, frame }] : []; });
  return { frames, problem: shortcoming(answer, task, material, new Set(frames.map(({ frame }) => digestOf(frame.lines))).size) };
}

function shortcoming(answer: ReviewAnswer, task: ReviewTask, { sources }: Material, attacks: number): string | undefined {
  const asked = new Set(task.criteria.map(({ id }) => id));
  const foreign = answer.criteria.find(({ id }) => !asked.has(id));
  if (foreign) return `The reviewer answered for "${plain(foreign.id, 20)}", which it wasn't asked about.`;
  if (task.everyCriterion) {
    const missing = [...asked].filter((id) => !answer.criteria.some((item) => item.id === id));
    if (missing.length) return `The reviewer didn't answer ${missing.join(", ")}.`;
    // A "no" counts with a wrong quotation too. Only a "yes" needs the proof.
    const unproven = answer.criteria.filter(({ result, quote }) => result === "pass" && !isThere(quote, sources));
    if (unproven.length) return `What the reviewer quoted for ${unproven.map(({ id }) => id).join(", ")} isn't there, so that isn't an answer.`;
  }
  const unruled = task.contested.filter((id) => !answer.rulings?.some(({ attack }) => attack === id));
  if (unruled.length) return `The reviewer didn't say whether ${unruled.join(", ")} could happen.`;
  return attacks < task.attacks ? `The reviewer returned ${attacks} usable attack ${attacks === 1 ? "screen" : "screens"}. It was asked for ${task.attacks}.` : undefined;
}

/** Whether the reviewer of the broken copy objected to what was broken. */
function noticed(answer: ReviewAnswer, { flaw, lines }: { flaw: PlantedFlaw; lines: string[] }, sources: ReadonlyMap<string, string>): boolean {
  const planted = lines.map(squeezed);
  const objections = [
    ...answer.criteria.filter(({ result }) => result === "fail").map(({ id, quote }) => ({ criterion: id, quote })),
    ...answer.findings.filter(({ severity }) => severity !== "minor"),
  ];
  return objections.some(({ criterion, quote }) => {
    if (flaw.criteria.includes(criterion)) return true;
    const text = squeezed(quote.text);
    return text.length >= 8 && isThere(quote, sources) && planted.some((line) => line.length >= 8 && (line.includes(text) || text.includes(line)));
  });
}
