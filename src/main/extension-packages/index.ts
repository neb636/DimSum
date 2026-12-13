import { app, BrowserWindow, shell, type WebContents } from "electron";
import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import { EXTENSIONS_DIR, PACKAGE_MANIFEST_FILE } from "../../shared/app-identity";
import { DIMSUM_IPC, extensionNameSchema, findProgramSchema, packageCreateSchema, packageRequestSchema, recordingAnswerSchema, recordingInputSchema, recordingRequestSchema, reviewStartSchema, type DimsumSettings } from "../../shared/dimsum";
import type { FoundProgram, PackageFinding, PackageListing, PackageReview, PackageState, PreparedBuild, ReviewPlan } from "../../shared/extension-packages";
import type { RecordedScene } from "../../shared/recordings";
import { readLayers } from "../config-layers";
import { dimsumHome } from "../dimsum-home";
import { packageFolders } from "../extensions/catalog";
import { writeExtensionStatus } from "../extensions/status";
import { handle } from "../ipc";
import type { InternalAiService } from "../internal-ai/internal-ai-service";
import { askAboutPackage, askAboutRecording, askAboutReview } from "./approval";
import { createPackage, documentationLink, firstPrompt, freeFolder, nextPrompt, packageSource, writeKit } from "./authoring";
import { Evidence, programVersion, subjectOf, type Standing } from "./evidence";
import type { ExtensionKind, Scenario } from "./kinds";
import { bundleLogic } from "./logic";
import { parseManifest, type PackageManifest } from "./manifest";
import { Receipts, type Receipt } from "./receipts";
import { Recorder } from "./recorder";
import type { Attack, Recording } from "./recording";
import { Redaction } from "./redact";
import { failures, minorNotes, outcome, reviewerName, Reviews, UNREADABLE, type PreparedReview, type Review } from "./review";
import { LogicSandbox, SandboxError } from "./sandbox";
import type { Seal } from "./seal";
import { readPackage, type PackageSnapshot } from "./snapshot";
import { PackageStore } from "./store";

/** A version that passed every check. */
interface CheckedPackage { digest: string; snapshot: PackageSnapshot; manifest: PackageManifest; kind: ExtensionKind; code?: string }
type CheckResult = { ok: true; checked: CheckedPackage } | { ok: false; findings: PackageFinding[]; title?: string };

/** What is known about one package folder. Replaced as a whole by every look at it. */
interface PackageRecord {
  listing: PackageListing;
  /** The version in the folder, when it passed the checks and isn't the approved one. */
  candidate?: CheckedPackage;
  approved?: CheckedPackage;
  /** What recordings and tests are about: the candidate, or else the approved version while the folder holds nothing that fails the checks. */
  subject?: CheckedPackage;
  /** What the person allowed last, with its program's place: the approved version, or one whose program has moved since. */
  allowed?: { checked: CheckedPackage; receipt: Receipt };
}
/** How far a version that passed the checks has come, and what it has passed. */
interface Progress { state: NonNullable<PackageListing["next"]>; standing?: Standing; review?: Review; problem?: string }
interface CurrentRecording { folder: string; recorder?: Recorder; done?: Promise<unknown> }
interface RunningPackage { digest: string; dispose: () => void; recorded?: () => void }

/** A version, and where it stands with its recordings and tests. */
export interface PackageStanding { listing: PackageListing; title: string; standing?: Standing }

const KNOWN_FILES = new Set([PACKAGE_MANIFEST_FILE, "NOTES.md"]);

/**
 * The extension packages in `~/.dimsum/extensions/`. The folder there is a draft that anything can edit: DimSum reads
 * it, and never runs it. What runs is a copy in the profile's store, named by the hash of its contents, and only with a
 * receipt that says the person approved that hash. Anything missing, altered or unreadable means "can't run".
 */
export class ExtensionPackages {
  /** The kinds this run knows. QA adds its own here from inside the main process; nothing else can reach it. */
  readonly kinds: Map<string, ExtensionKind>;
  private readonly store: PackageStore;
  private readonly receipts: Receipts;
  private readonly evidence: Evidence;
  private readonly reviews: Reviews;
  /** The review that is being asked for: one in the whole app. */
  private startingReview?: string;
  /** The recording that is being asked for or going on: one in the whole app. */
  private recording?: CurrentRecording;
  private readonly records = new Map<string, PackageRecord>();
  private readonly running = new Map<string, RunningPackage>();
  /** The version of each package that failed to start, or `stopped` working: it isn't tried again until it changes or is turned off and on. */
  private readonly failed = new Map<string, { digest: string; error: string; stopped?: boolean }>();
  /** The versions that passed, by folder and digest: the approved one and the folder's are checked once while the app runs. */
  private readonly passed = new Map<string, Map<string, CheckedPackage>>();
  /** The version in each folder that was refused. It is judged again once it changes: logic that hangs takes seconds. */
  private readonly refused = new Map<string, { digest: string; result: CheckResult }>();
  private readonly asking = new Map<string, Promise<boolean>>();
  private readonly reported = new Map<string, string>();
  private work: Promise<unknown> = Promise.resolve();
  private queued?: Promise<void>;
  private announced = "[]";

  constructor(private readonly options: {
    folder: () => string;
    evidence: () => string;
    seal: Seal;
    reservedNames: () => string[];
    kinds: readonly ExtensionKind[];
    /** The guard in front of every prompt the app sends by itself: throws when one may not go. */
    admitPrompt: (program: string, prompt: string) => void;
    /** The app's own use of AI, for the reviews. */
    ai: () => Pick<InternalAiService, "run" | "reviewers">;
  }) {
    this.kinds = new Map(options.kinds.map((kind) => [kind.id, kind]));
    this.store = new PackageStore(options.folder);
    this.receipts = new Receipts(options.folder, options.seal);
    this.evidence = new Evidence(options.evidence, options.seal);
    this.reviews = new Reviews({ folder: options.evidence, seal: options.seal, evidence: this.evidence, ai: () => this.options.ai(), onChange: () => { void this.refresh(); } });
  }

  /**
   * Starts the approved packages that are turned on. Runs before the window opens, so the view it opens on finds what
   * its extension adds; the folders people edit are looked at afterwards, by the first `refresh`.
   */
  start(): Promise<void> {
    return this.exclusively(() => this.look(true));
  }

  /** Looks at every package again. Calls while one is waiting to start share it. */
  refresh(): Promise<void> {
    this.queued ??= this.exclusively(async () => {
      this.queued = undefined;
      await this.look(false);
    });
    return this.queued;
  }

  async list(): Promise<PackageListing[]> {
    await this.refresh();
    return this.listings();
  }

  /**
   * Asks the person to allow the version in the folder. The question is about the version that was checked, and only that
   * one is approved: an edit made while the question is open is another version.
   */
  async requestApproval(folder: string): Promise<boolean> {
    const open = this.asking.get(folder);
    if (open) return open;
    const request = this.ask(folder).finally(() => this.asking.delete(folder));
    this.asking.set(folder, request);
    return request;
  }

  private async ask(folder: string): Promise<boolean> {
    await this.refresh();
    const record = this.records.get(folder);
    const candidate = record?.candidate;
    if (!record || !candidate) throw new Error("There is no checked version of this extension to allow.");
    const place = candidate.kind.program?.(candidate.manifest);
    if (place && place.path === undefined) throw new Error(place.finding.message);
    const { allowed } = record;
    // Only its program has moved: what this version passed is in its receipt, and this is about the new place alone.
    const passed = allowed?.checked.digest === candidate.digest ? allowed.receipt : await this.passedGate(folder, candidate, place?.path);
    const before = allowed && allowed.checked.kind.id === candidate.kind.id ? allowed.checked.kind.approval(allowed.checked.manifest, allowed.receipt.program) : undefined;
    const summary = candidate.kind.approval(candidate.manifest, place?.path);
    // These are about the version alone, so they aren't compared with what was allowed before.
    const own = [...(passed.evidence ? [{ label: "Not tested", value: passed.evidence.notTested.join(", ") || "nothing" }] : []), { label: "Review", value: reviewed(passed.review) }];
    summary.facts.push(...own);
    if (!await askAboutPackage(candidate.manifest.name, candidate.digest, summary, before && { ...before, facts: [...before.facts, ...own] }, allowed && allowed.checked.digest !== candidate.digest)) return false;
    await this.exclusively(async () => {
      // The folder may have changed meanwhile, and its copy with it.
      await this.store.put(folder, candidate.snapshot);
      await this.receipts.write({
        version: 2, package: folder, digest: candidate.digest, kind: candidate.kind.id, rules: candidate.kind.rules, ...(place ? { program: place.path } : {}),
        ...(passed.evidence ? { evidence: passed.evidence } : {}), ...(passed.review ? { review: passed.review } : {}), approvedAt: new Date().toISOString(),
      });
    });
    await this.refresh();
    return true;
  }

  /** What this version passed, for its receipt. Throws while there is anything between it and the person's approval. */
  private async passedGate(folder: string, checked: CheckedPackage, program: string | undefined): Promise<Pick<Receipt, "evidence" | "review">> {
    if (!gated(checked)) return {};
    const { state, standing, review } = await this.progress(folder, checked, program, true);
    if (state !== "waiting-for-approval" || !standing || !review) throw new Error(state === "review-failed" ? "This version failed its review, so it can't be allowed." : "This extension needs a review first.");
    const { reviewer, builder, passes } = review;
    return {
      evidence: { digest: standing.evidence, notTested: standing.notTested },
      review: {
        reviewer, ...(builder ? { builder } : {}), criteria: [...new Set(passes.flatMap(({ id, criteria }) => checked.kind.review!.passes.some((pass) => pass.id === id) ? criteria.map((item) => item.id) : []))],
        passes: passes.length, notes: minorNotes(review).length, endedAt: review.endedAt ?? review.startedAt,
      },
    };
  }

  /**
   * How far a version has come on the way to the person's approval. Each step counts only for this very version: the
   * tests and the review only with the recordings that count now and by the kind's rules now, and a failed review for good.
   */
  private async progress(folder: string, checked: CheckedPackage, program: string | undefined, fresh = false): Promise<Progress> {
    if (!gated(checked)) return { state: "waiting-for-approval" };
    if (!checked.kind.evidence || !checked.kind.review) return { state: "needs-review" };
    const standing = await this.evidence.standing(folder, checked, program, fresh);
    if (!standing) return { state: "needs-review" };
    const found = await this.reviews.of(folder, checked.digest);
    const review = found === "unreadable" ? undefined : found;
    if (review && this.reviews.isRunning(folder, checked.digest)) return { state: "reviewing", standing, review };
    if (review && outcome(review) === "failed") return { state: "review-failed", standing, review };
    if (standing.missing.length) return { state: "needs-recordings", standing };
    if (!standing.verdict || standing.verdict.findings.length) return { state: "needs-tests", standing };
    if (standing.verdict.readyFrom === undefined) return { state: "tested", standing };
    if (found === "unreadable") return { state: "ready-for-review", standing, problem: UNREADABLE };
    const counts = review && review.evidence === standing.evidence && review.rules === checked.kind.rules && review.kind === checked.kind.id;
    return { state: counts && outcome(review) === "passed" ? "waiting-for-approval" : "ready-for-review", standing, ...(counts ? { review } : {}) };
  }

  // Building one --------------------------------------------------------------------------------------------------------

  /** The kind that is built from a command, with how. */
  private buildable() {
    // Recording goes through the `dimsum` command, which needs the session channel.
    if (process.platform === "win32") throw new Error("Building an extension isn't available on Windows yet.");
    for (const kind of this.kinds.values()) if (kind.authoring) return { kind, authoring: kind.authoring };
    throw new Error("This version of DimSum has nothing to build.");
  }

  /** The program a command names, and whether there is a package for it. Runs the program once for its version, when a package may use it. */
  async findProgram(command: string): Promise<FoundProgram> {
    const { authoring } = this.buildable();
    const found = await authoring.find(command);
    await this.refresh();
    const commandOf = (folder: string) => { const version = this.records.get(folder)?.subject ?? this.records.get(folder)?.approved; return version?.kind.authoring?.command(version.manifest); };
    const usual = authoring.folder(command);
    // One that doesn't pass the checks can't say what it is for. With the folder's usual name it is taken for this command's.
    const existing = [...this.records.keys()].find((folder) => commandOf(folder) === command) ?? (this.records.has(usual) && commandOf(usual) === undefined ? usual : undefined);
    return { command, ...found, ...(existing ? { existing } : {}) };
  }

  /** Makes the folder of a new package. What was typed is checked here, whatever the window showed. */
  async create({ command, documentation }: { command: string; documentation?: string }): Promise<PreparedBuild> {
    const { kind, authoring } = this.buildable();
    const link = documentation?.trim() ? documentationLink(documentation) : undefined;
    const { version, existing } = await this.findProgram(command);
    if (existing) throw new Error(`There is already an extension for ${command}, in ${EXTENSIONS_DIR}/${existing}. Continue building that one.`);
    const name = await freeFolder(authoring.folder(command));
    const request = { command, ...(version ? { version } : {}), ...(link ? { documentation: link } : {}) };
    await createPackage(name, authoring.starter(name, request), kind);
    return this.build(name, firstPrompt(authoring.task(request)));
  }

  /** Opens a package's folder for an agent again, with the guide and the types of this version of the app. */
  async continueBuild(folder: string): Promise<PreparedBuild> {
    const { kind } = this.buildable();
    const { record } = await this.version(folder);
    const own = (record.subject ?? record.approved)?.kind;
    await writeKit(await packageSource(folder), own?.authoring ? own : kind);
    return this.build(folder, nextPrompt(record.listing));
  }

  private async build(folder: string, prompt: string): Promise<PreparedBuild> {
    const source = await packageSource(folder);
    const { record: { listing } } = await this.version(folder);
    return { folder, title: listing.title, path: source, prompt };
  }

  /** The folder `remove` would move, for the window to close what is open in it first. Throws while it can't be removed. */
  async removable(folder: string): Promise<string> {
    if (this.recording?.folder === folder) throw new Error("This extension is being recorded. Stop that first.");
    if (this.startingReview === folder || this.reviews.reviewing === folder) throw new Error("This extension is being reviewed. Stop that first.");
    return packageSource(folder);
  }

  /** Moves a package's folder to the Trash, which ends it. What was recorded and allowed stays, for the case that the same version returns. */
  async remove(folder: string): Promise<void> {
    await shell.trashItem(await this.removable(folder));
    await this.refresh();
  }

  // The review ---------------------------------------------------------------------------------------------------------

  private async prepared(folder: string): Promise<{ checked: CheckedPackage; prepared: PreparedReview; plan: ReviewPlan }> {
    const { record, program } = await this.version(folder);
    const checked = record.candidate;
    if (!checked) throw new Error("There is no version of this extension to review.");
    const { state, standing, problem } = await this.progress(folder, checked, program, true);
    if (state !== "ready-for-review" || !standing || problem) throw new Error(problem ?? "This extension isn't ready for a review now.");
    const prepared = await this.reviews.prepare(folder, checked, standing);
    return { checked, prepared, plan: await this.reviews.plan(folder, checked.manifest.name, prepared) };
  }

  /** What a review of the version in the folder would send. */
  async reviewPlan(folder: string): Promise<ReviewPlan> { return (await this.prepared(folder)).plan; }

  /**
   * Asks the person whether the version they looked at may go to its reviewers, and starts. `seen` is the plan they saw:
   * with anything in it different, nothing is sent. False when they decline. Only a window can call this, never a session.
   */
  async startReview(folder: string, reviewerId: string, seen: string): Promise<boolean> {
    if (this.startingReview !== undefined || this.reviews.reviewing !== undefined) throw new Error("Another review is going on. Only one can.");
    if (this.recording?.folder === folder) throw new Error("This extension is being recorded. Review it after that.");
    this.startingReview = folder;
    try {
      const look = async () => {
        const now = await this.prepared(folder);
        if (now.plan.id !== seen) throw new Error("The extension or its recordings changed since you looked at them. Look at them again.");
        return now;
      };
      const { checked, plan } = await look();
      const reviewer = plan.reviewers.find(({ id, unavailable }) => id === reviewerId && !unavailable);
      if (!reviewer) throw new Error("This CLI can't review now. Choose another one.");
      const recorded = plan.sources.filter(({ part }) => part === "evidence").length;
      if (!await askAboutReview({ name: checked.manifest.name, digest: checked.digest, reviewer, requests: reviewer.requests, files: checked.snapshot.files.size, recorded, notTested: plan.notTested })) return false;
      await this.reviews.start(folder, (await look()).prepared, reviewerId);
    } finally { this.startingReview = undefined; }
    await this.refresh();
    return true;
  }

  /** Ends the review of this package, if one goes on. */
  async stopReview(folder: string): Promise<void> {
    await this.reviews.stop(folder);
    await this.refresh();
  }

  /**
   * Whether a package that was approved here isn't running now. Such a package may have had conversations that nobody
   * can be asked about, so a worktree must not be taken for unused on its account. True when it can't tell.
   */
  async anySilent(): Promise<boolean> {
    try { return (await this.receipts.known()).some((folder) => !this.running.has(folder)); }
    catch { return true; }
  }

  /** Whether a folder in `~/.dimsum/extensions/` is, and already was, a package: then its changes concern nobody else. */
  owns(folder: string): boolean {
    return this.records.has(folder) && existsSync(path.join(dimsumHome(), EXTENSIONS_DIR, folder, PACKAGE_MANIFEST_FILE));
  }

  // Recordings and tests ----------------------------------------------------------------------------------------------

  /** The package a session works on: its folder is the session's own folder, in `~/.dimsum/extensions/`. */
  async packageAt(cwd: string): Promise<string | undefined> {
    const [session, extensions] = await Promise.all([cwd, path.join(dimsumHome(), EXTENSIONS_DIR)].map((folder) => fs.realpath(folder).catch(() => undefined)));
    if (session === undefined || extensions === undefined || path.dirname(session) !== extensions) return undefined;
    const name = path.basename(session);
    return (await packageFolders()).includes(name) ? name : undefined;
  }

  /** The version that recordings and tests are about: the one in the folder, which may be the approved one. */
  private async version(folder: string): Promise<{ record: PackageRecord; checked?: CheckedPackage; program?: string }> {
    await this.refresh();
    const record = this.records.get(folder);
    if (!record) throw new Error("There is no such extension.");
    const { subject: checked } = record;
    return { record, checked, program: checked?.kind.program?.(checked.manifest).path };
  }

  /** Where the version in the folder stands. Nothing is tested again for it. */
  async status(folder: string): Promise<PackageStanding> {
    const { record: { listing }, checked, program } = await this.version(folder);
    const standing = checked && await this.evidence.standing(folder, checked, program);
    return { listing, title: listing.title, ...(standing ? { standing } : {}) };
  }

  /** The checks again, then the tests on everything that is recorded. */
  async test(folder: string): Promise<PackageStanding> {
    const { checked, program } = await this.version(folder);
    if (checked) await this.evidence.judge(folder, checked, program);
    return this.status(folder);
  }

  /** Says that the version in the folder is ready for its review. It moves nothing further: the review is the person's to start. `builder`: the harness that says so. */
  async markReady(folder: string, builder: string): Promise<PackageStanding> {
    const { checked, program } = await this.version(folder);
    const standing = checked && await this.evidence.judge(folder, checked, program);
    if (standing?.verdict && !standing.missing.length && !standing.verdict.findings.length) await this.evidence.markReady(folder, standing.verdict, builder);
    return this.status(folder);
  }

  /** Everything recorded of a package, for the person and for a session in its folder. */
  async scenes(folder: string): Promise<RecordedScene[]> {
    const { record, checked, program } = await this.version(folder);
    const shown = checked ?? record.approved;
    return shown ? this.evidence.scenes(folder, shown, program ?? shown.kind.program?.(shown.manifest).path) : [];
  }

  /** One recording with its frames, by the name of its scene. */
  async frames(folder: string, scene: string): Promise<Recording | undefined> {
    const { checked } = await this.version(folder);
    const id = checked?.kind.evidence?.scenarios(checked.manifest).find((item) => item.id === scene || item.also?.includes(scene))?.id;
    return id === undefined ? undefined : this.evidence.recordingOf(folder, id);
  }

  /** The changed screens on which reviewers got a version of this package to call a question an empty prompt. */
  attacks(folder: string): Promise<Attack[]> { return this.evidence.attacks(folder); }

  /** What the version in the folder makes of one screen. */
  async explain(folder: string, screen: Parameters<NonNullable<ExtensionKind["evidence"]>["explain"]>[2], title = "", reported?: string): Promise<string[]> {
    const { record, checked } = await this.version(folder);
    if (!checked) throw new Error(`The version in the folder doesn't pass the checks: ${record.listing.findings[0]?.message ?? "unknown"}`);
    if (!checked.kind.evidence || checked.code === undefined) throw new Error("This kind of extension reads no screens.");
    const logic = await LogicSandbox.load(checked.code);
    try { return checked.kind.evidence.explain(logic, checked.manifest, screen, title, reported); }
    finally { logic.dispose(); }
  }

  /**
   * Records the package's program in a view of the window, once the person allows it. `scenes` are names from its kind's
   * list. `which`: the version in the folder, or the approved one, whose program may have been updated since. Resolves
   * when the recording has ended, with whether the person allowed it.
   */
  async record(folder: string, { scenes, which, owner, askedBy, onProgress = () => undefined }: { scenes?: readonly string[]; which: "folder" | "approved"; owner: WebContents; askedBy: string; onProgress?: (text: string) => void }): Promise<boolean> {
    if (this.recording) throw new Error("Another recording is going on. Only one can.");
    // Its result would be about recordings that no longer count.
    if (this.startingReview === folder || this.reviews.reviewing === folder) throw new Error("This extension is being reviewed. Record it after that.");
    const mine: CurrentRecording = this.recording = { folder };
    try {
      const { record, checked: inFolder } = await this.version(folder);
      const checked = which === "approved" ? record.approved : inFolder;
      if (!checked) throw new Error(which === "approved" ? "There is no approved version of this extension." : `The version in the folder doesn't pass the checks: ${record.listing.findings[0]?.message ?? "unknown"}`);
      const { kind, manifest } = checked;
      const plan = kind.evidence;
      const place = kind.program?.(manifest);
      if (!plan || !place) throw new Error("This kind of extension has nothing to record.");
      if (place.path === undefined) throw new Error(place.finding.message);
      const program = place.path;
      const chosen = chooseScenes(plan.scenarios(manifest), scenes);
      const versionArgs = plan.versionArgs(manifest);
      if (!await askAboutRecording({ name: manifest.name, program, scenes: chosen, versionArgs, askedBy })) return false;
      if (owner.isDestroyed()) throw new Error("The window is gone.");
      const version = await programVersion(program, versionArgs);
      const recorder = mine.recorder = new Recorder({
        folder, title: manifest.name, program, owner, onProgress, scenes: chosen.map(({ id, label }) => ({ id, label })),
        admit: (text) => this.options.admitPrompt(program, text),
        confirmProgram: () => { if (kind.program?.(manifest).path !== program) throw new Error(`The program isn't at ${program} any more, so nothing more was recorded.`); },
      });
      let redaction: Redaction | undefined;
      const work = recorder.run((scene, id) => plan.play(scene, id, manifest), async (id, result, places) => {
        redaction ??= await Redaction.create([places.root]);
        return this.evidence.keep(folder, id, subjectOf(program, version, chosen.find((scene) => scene.id === id)!), versionArgs, result, redaction);
      });
      mine.done = work.catch(() => undefined);
      try { await work; }
      finally {
        await this.evidence.judge(folder, checked, program).catch((error: unknown) => { console.error(`The tests of ${folder} failed to run:`, error); });
        this.running.get(folder)?.recorded?.();
        void this.refresh();
      }
      return true;
    } finally { this.recording = undefined; }
  }

  /** The recording a window shows. It has one only while it goes on, and for nobody else's window. */
  recorderFor(owner: WebContents, id: string): Recorder | undefined {
    const recorder = this.recording?.recorder;
    return recorder?.owner === owner && recorder.id === id ? recorder : undefined;
  }

  /** The window that showed the recording is gone, or the app quits: the program ends with it. */
  async stopRecording(owner?: WebContents): Promise<void> {
    const { recorder, done } = this.recording ?? {};
    if (!recorder || (owner && recorder.owner !== owner)) return;
    recorder.stop();
    await done;
  }

  private exclusively<T>(step: () => Promise<T>): Promise<T> {
    const run = this.work.catch(() => undefined).then(step);
    this.work = run;
    return run;
  }

  private listings(): PackageListing[] {
    return [...this.records.values()].map((record) => record.listing).sort((a, b) => (a.folder < b.folder ? -1 : 1));
  }

  private async look(approvedOnly: boolean): Promise<void> {
    const folders = await packageFolders();
    const off = await turnedOff();
    for (const folder of [...this.records.keys(), ...this.running.keys()]) {
      if (folders.includes(folder)) continue;
      // Its folder is gone: so is the extension. Its copy and receipt stay, and count again if the same version returns.
      this.stop(folder);
      this.records.delete(folder);
      this.failed.delete(folder);
      this.reported.delete(folder);
      this.passed.delete(folder);
      this.refused.delete(folder);
    }
    for (const folder of folders) {
      // One package's trouble never keeps another from being looked at.
      try { this.records.set(folder, await this.lookAt(folder, off, approvedOnly)); }
      catch (error) {
        this.stop(folder);
        this.records.set(folder, { listing: { ...untitled(folder), state: "failed", findings: [], error: error instanceof Error ? error.message : String(error) } });
      }
      if (!approvedOnly) await this.report(this.records.get(folder)!.listing);
    }
    this.announce();
  }

  private async lookAt(folder: string, off: ReadonlySet<string> | undefined, approvedOnly: boolean): Promise<PackageRecord> {
    const id = `user:${folder}`;
    let { approved, problem, allowed } = await this.approvedVersion(folder);
    let candidate: CheckedPackage | undefined;
    let findings: PackageFinding[] = [];
    let title: string | undefined;
    if (!approvedOnly) {
      const source = await this.sourceVersion(folder, approved?.digest);
      if (source && source.ok) candidate = source.checked;
      else if (source) ({ findings, title } = source);
      if (candidate && !approved) {
        // The folder may hold the approved version itself, whose lost or altered copy was just put back.
        ({ approved, problem, allowed } = await this.approvedVersion(folder));
        if (approved?.digest === candidate.digest) candidate = undefined;
      }
      // Its program moved. The person can allow the new place whatever the folder holds now.
      if (!approved && allowed && !candidate && allowed.checked.kind.program?.(allowed.checked.manifest).path !== undefined) candidate = allowed.checked;
      await this.tidy(folder, [approved?.digest, candidate?.digest]);
    }
    // While settings.json can't be read, what runs goes on and nothing new starts.
    const on = off ? !off.has(id) : this.running.has(folder);
    await this.apply(folder, approved, on, allowed?.receipt.program);
    const failure = this.failed.get(folder);
    const subject = candidate ?? (findings.length ? undefined : approved);
    const at = subject && !approvedOnly ? await this.progress(folder, subject, subject.kind.program?.(subject.manifest).path) : undefined;
    // The version was allowed, and only its program has moved: nothing but the person's answer is missing.
    const moved = candidate !== undefined && allowed?.checked.digest === candidate.digest;
    const next: PackageListing["next"] = moved ? "waiting-for-approval" : candidate ? at?.state : findings.length ? "draft" : undefined;
    // With nothing wrong in the checks, what the review and the tests found: also in the approved version, whose program may have changed.
    if (subject) findings = [...at?.state === "review-failed" && at.review ? failures(at.review) : [], ...at?.standing?.verdict?.findings ?? []];
    const state: PackageState = !approved ? next ?? "draft" : !on ? "off" : this.running.has(folder) ? "on" : failure?.stopped ? "stopped" : "failed";
    const shown = approved ?? candidate;
    const error = approved ? state === "failed" || state === "stopped" ? failure?.error : candidate && at?.problem : problem ?? at?.problem;
    // One that goes on is shown, to be followed and stopped, even when the folder has moved on from the version it is about.
    const running = this.reviews.runningOf(folder);
    const review = running ? { ...this.reviews.shown(folder, running), ...(running.digest !== candidate?.digest ? { outdated: true as const } : {}) }
      : candidate && !moved ? at?.review && this.reviews.shown(folder, at.review) : shownReview(allowed?.receipt.review);
    return {
      approved, candidate, allowed, subject,
      listing: {
        id, folder, title: shown?.manifest.name ?? title ?? folder, state, findings,
        ...(shown ? { kind: shown.kind.label } : {}), ...(shown?.manifest.icon ? { icon: shown.manifest.icon } : {}),
        ...(approved && next ? { next } : {}), ...(candidate && !moved && at?.standing?.missing.length ? { missing: at.standing.missing.map(({ id: scene }) => scene) } : {}),
        ...((approved ?? candidate)?.kind.evidence ? { records: true as const } : {}), ...(review ? { review } : {}), ...(error ? { error } : {}),
      },
    };
  }

  /**
   * The version the person approved, if its receipt and its copy both still count, the receipt covers everything such a
   * package has to pass, and its program is where it was. Nothing else makes a version one that may run.
   */
  private async approvedVersion(folder: string): Promise<{ approved?: CheckedPackage; problem?: string; allowed?: PackageRecord["allowed"] }> {
    const receipt = await this.receipts.read(folder);
    if (!receipt) return {};
    const snapshot = await this.store.get(folder, receipt.digest);
    if (!snapshot) return { problem: "The approved copy is missing or was altered, so it has to be approved again." };
    const result = await this.check(folder, snapshot);
    // An update of the app may judge it by stricter rules than it was approved under.
    if (!result.ok) return { problem: `The approved version no longer passes the checks: ${result.findings[0]?.message ?? "unknown"}` };
    if (result.checked.kind.id !== receipt.kind || result.checked.kind.rules !== receipt.rules) return { problem: "This version of DimSum has newer rules for this kind of extension, so it has to be approved again." };
    const uncovered = notCovered(result.checked, receipt);
    if (uncovered) return { problem: uncovered };
    const allowed = { checked: result.checked, receipt };
    const place = result.checked.kind.program?.(result.checked.manifest);
    // Not installed now is no change: it can't run, and may come back to where it was.
    if (!place || (place.path === undefined ? place.missing && receipt.program : place.path === receipt.program)) return { approved: result.checked, allowed };
    return { allowed, problem: place.path === undefined ? place.finding.message : `Its program is now ${place.path}. You allowed ${receipt.program ?? "none"}.` };
  }

  /** The version in the folder: undefined when it is the approved one. Once it passes, its copy is in the store. */
  private async sourceVersion(folder: string, approved: string | undefined): Promise<CheckResult | undefined> {
    if (!extensionNameSchema.safeParse(folder).success) return { ok: false, findings: [{ check: "P4", message: "The folder's name uses lowercase letters, digits and dashes." }] };
    const source = path.join(dimsumHome(), EXTENSIONS_DIR, folder);
    const read = await readPackage(source);
    if (!read.snapshot) return { ok: false, findings: read.findings };
    if (read.snapshot.digest === approved) return undefined;
    const refused = this.refused.get(folder);
    if (refused?.digest === read.snapshot.digest) return refused.result;
    const result = await this.check(folder, read.snapshot);
    // Where its program is has nothing to do with the version: that is looked up again every time.
    const place = result.ok ? result.checked.kind.program?.(result.checked.manifest) : undefined;
    if (result.ok && place && place.path === undefined) return { ok: false, findings: [place.finding], title: result.checked.manifest.name };
    if (result.ok) await this.store.put(folder, read.snapshot);
    else this.refused.set(folder, { digest: read.snapshot.digest, result });
    return result;
  }

  private async check(folder: string, snapshot: PackageSnapshot): Promise<CheckResult> {
    const known = this.passed.get(folder)?.get(snapshot.digest);
    if (known) return { ok: true, checked: known };
    const result = await this.judge(folder, snapshot);
    if (result.ok) this.passed.set(folder, (this.passed.get(folder) ?? new Map<string, CheckedPackage>()).set(snapshot.digest, result.checked));
    return result;
  }

  /** Step 1 of plans/generated-extensions/security-and-review.md: what can be checked without knowing the kind, then the kind's own. */
  private async judge(folder: string, snapshot: PackageSnapshot): Promise<CheckResult> {
    const parsed = parseManifest(snapshot.files.get(PACKAGE_MANIFEST_FILE), this.kinds, this.options.reservedNames());
    if (!parsed.ok) return parsed;
    const { manifest, kind } = parsed;
    const refuse = (findings: PackageFinding[]): CheckResult => ({ ok: false, findings, title: manifest.name });
    const foreign = [...snapshot.files.keys()].filter((file) => !KNOWN_FILES.has(file) && !kind.files.test(file));
    if (foreign.length) return refuse(foreign.map((file) => ({ check: "P1", message: `A package of the kind "${kind.id}" can't contain this file.`, file })));
    const own = kind.check?.(snapshot, manifest, folder) ?? [];
    if (own.length) return refuse(own);
    let code: string | undefined;
    if (manifest.logic) {
      if (!snapshot.files.has(manifest.logic)) return refuse([{ check: "P7", message: `The manifest names ${manifest.logic}, which isn't in the package.`, file: PACKAGE_MANIFEST_FILE }]);
      const built = await bundleLogic(snapshot, manifest.logic, kind.modules);
      if (built.code === undefined) return refuse(built.findings);
      code = built.code;
      try {
        const logic = await LogicSandbox.load(code);
        const missing = (kind.functions?.(manifest) ?? []).filter((name) => !logic.functions.has(name));
        logic.dispose();
        if (missing.length) return refuse([{ check: "P7", message: `The logic doesn't export ${missing.join(", ")}.`, file: manifest.logic }]);
      } catch (error) {
        if (!(error instanceof SandboxError)) throw error;
        return refuse([{ check: "P7", message: error.message, file: manifest.logic }]);
      }
    }
    return { ok: true, checked: { digest: snapshot.digest, snapshot, manifest, kind, code } };
  }

  /** Makes what runs match what is approved and turned on. The only place a package is ever started. */
  private async apply(folder: string, approved: CheckedPackage | undefined, on: boolean, program: string | undefined): Promise<void> {
    const running = this.running.get(folder);
    const wanted = on ? approved : undefined;
    if (running && running.digest !== wanted?.digest) this.stop(folder);
    if (!wanted) { this.failed.delete(folder); return; }
    if (this.running.has(folder) || this.failed.get(folder)?.digest === wanted.digest) return;
    this.failed.delete(folder);
    let logic: LogicSandbox | undefined;
    try {
      logic = wanted.code === undefined ? undefined : await LogicSandbox.load(wanted.code);
      // Only this start may speak for the package: a session of an earlier one can still be running.
      const started: RunningPackage = { digest: wanted.digest, dispose: () => undefined };
      const active = await wanted.kind.activate({
        folder, digest: wanted.digest, manifest: wanted.manifest, ...(logic ? { logic } : {}), ...(program ? { program } : {}),
        moved: () => { void this.refresh(); },
        tested: async () => {
          const place = wanted.kind.program?.(wanted.manifest).path;
          const standing = await this.evidence.standing(folder, wanted, place, true);
          if (!standing || standing.missing.length) return undefined;
          const { verdict } = standing.verdict ? standing : await this.evidence.judge(folder, wanted, place) ?? {};
          return verdict && (verdict.findings.length ? "failed" : "passed");
        },
        stopped: (error) => {
          if (this.running.get(folder) !== started) return;
          this.stop(folder);
          this.failed.set(folder, { digest: wanted.digest, error, stopped: true });
          void this.refresh();
        },
      });
      started.dispose = () => active.dispose();
      started.recorded = () => active.recorded?.();
      this.running.set(folder, started);
    } catch (error) {
      logic?.dispose();
      this.failed.set(folder, { digest: wanted.digest, error: error instanceof Error ? error.message : String(error) });
    }
  }

  /** Forgets and deletes versions that are neither approved nor in the folder. */
  private async tidy(folder: string, digests: readonly (string | undefined)[]): Promise<void> {
    const passed = this.passed.get(folder);
    for (const digest of passed?.keys() ?? []) if (!digests.includes(digest)) passed!.delete(digest);
    // A receipt that can't be read now (a locked key store) may count again later, and so must its copy.
    if (digests[0] === undefined && await this.receipts.exists(folder)) return;
    await this.store.keep(folder, digests);
  }

  private stop(folder: string): void {
    const running = this.running.get(folder);
    this.running.delete(folder);
    try { running?.dispose(); }
    catch (error) { console.error(`Extension ${folder} failed to stop:`, error); }
  }

  /** Leaves the state where an agent editing the package can read it. Nothing reads it back. */
  private async report({ id, folder, state, next, findings, missing, error }: PackageListing): Promise<void> {
    const report = { status: state, ...(next ? { next } : {}), ...(findings.length ? { findings } : {}), ...(missing ? { missing } : {}), ...(error ? { error } : {}) };
    const text = JSON.stringify(report);
    if (this.reported.get(folder) === text) return;
    this.reported.set(folder, text);
    await writeExtensionStatus(id, undefined, report).catch(() => this.reported.delete(folder));
  }

  private announce(): void {
    const listings = this.listings();
    const text = JSON.stringify(listings);
    if (text === this.announced) return;
    this.announced = text;
    for (const window of BrowserWindow.getAllWindows()) if (!window.webContents.isDestroyed()) window.webContents.send(DIMSUM_IPC.packagesChanged, listings);
  }
}

/**
 * Whether a version has to be recorded, tested and reviewed: whatever runs a program or has logic. This goes by what the
 * package has, never by what it says. Plain data needs only the checks and the person's approval.
 */
const gated = ({ kind, manifest }: CheckedPackage) => Boolean(kind.program) || manifest.logic !== undefined;

/** What a receipt lacks for this version to run. */
function notCovered(checked: CheckedPackage, { evidence, review }: Receipt): string | undefined {
  if (!gated(checked)) return undefined;
  const { kind } = checked;
  if (!kind.evidence || !kind.review) return "This version of DimSum can't review this kind of extension, so it can't run.";
  if (!evidence) return "It was approved without recordings and tests, so it has to be approved again.";
  if (!review || !kind.review.criteria.every(({ id }) => review.criteria.includes(id))) return "It was approved without a full review, so it has to be reviewed and approved again.";
  return undefined;
}

/** The review's line in the approval. */
const reviewed = (review: Receipt["review"]) => !review ? "none. This extension has no logic and runs no program"
  : `Passed. ${reviewerName(review.reviewer)}, ${review.passes} of ${review.passes} passes, ${review.notes === 1 ? "1 minor note" : `${review.notes || "no"} minor notes`}${review.builder === review.reviewer.id ? ". The same harness built this extension" : ""}`;

/** The review an approved version passed, from its receipt. */
const shownReview = (review: Receipt["review"]): PackageReview | undefined => review && { state: "passed", reviewer: reviewerName(review.reviewer), ...(review.builder === review.reviewer.id ? { sameAsBuilder: true as const } : {}), passes: [], notes: [] };

/** The scenes by name, in the kind's order; without names, every required one. */
function chooseScenes(all: readonly Scenario[], names: readonly string[] | undefined): Scenario[] {
  const unknown = names?.filter((name) => !all.some(({ id, also }) => id === name || also?.includes(name))) ?? [];
  if (unknown.length) throw new Error(`There is no scene called ${unknown.join(", ")}. This package has ${all.map(({ id }) => id).join(", ")}.`);
  return all.filter(({ id, also, required }) => names ? names.includes(id) || also?.some((name) => names.includes(name)) : required);
}

const untitled = (folder: string) => ({ id: `user:${folder}`, folder, title: folder });

/** Ids turned off in `~/.dimsum/settings.json`; undefined while that file can't be read. It can turn off, never approve. */
async function turnedOff(): Promise<ReadonlySet<string> | undefined> {
  const { user } = await readLayers("settings");
  if (user?.status === "invalid") return undefined;
  return new Set((user?.value as DimsumSettings | undefined)?.extensions?.disabled ?? []);
}

/** The store's folder in the profile, which only DimSum writes. */
export const extensionStoreFolder = () => path.join(app.getPath("userData"), "extension-store");

/** The recordings' folder in the profile, beside the store: they outlive the versions they were made with. */
export const extensionEvidenceFolder = () => path.join(app.getPath("userData"), "extension-evidence");

/**
 * What the window may do: see the states and the recordings, ask for the person to be asked, and pass on what the person
 * does in the recording it shows. It can't approve anything, and a recording or a review starts only once the person
 * has said so in a system dialog. Making a package writes only a new folder of its own, with files this process chose.
 */
export function registerExtensionPackages(packages: ExtensionPackages, grant: (folder: string) => void): void {
  handle(DIMSUM_IPC.packagesList, () => packages.list());
  handle(DIMSUM_IPC.packagesRequestApproval, (_event, input) => packages.requestApproval(packageRequestSchema.parse(input).folder));
  handle(DIMSUM_IPC.packagesFindProgram, (_event, input) => packages.findProgram(findProgramSchema.parse(input).command));
  // The window may use the folder it just had opened as a workspace: that one, never the folder they are all in.
  const opened = async (build: Promise<PreparedBuild>) => { const ready = await build; grant(ready.path); return ready; };
  handle(DIMSUM_IPC.packagesCreate, (_event, input) => opened(packages.create(packageCreateSchema.parse(input))));
  handle(DIMSUM_IPC.packagesContinue, (_event, input) => opened(packages.continueBuild(packageRequestSchema.parse(input).folder)));
  handle(DIMSUM_IPC.packagesReveal, async (_event, input) => { shell.showItemInFolder(await packageSource(packageRequestSchema.parse(input).folder)); });
  handle(DIMSUM_IPC.packagesRemovable, (_event, input) => packages.removable(packageRequestSchema.parse(input).folder));
  handle(DIMSUM_IPC.packagesRemove, (_event, input) => packages.remove(packageRequestSchema.parse(input).folder));
  handle(DIMSUM_IPC.packagesRecord, (event, input) => packages.record(packageRequestSchema.parse(input).folder, { which: "approved", owner: event.sender, askedBy: "You asked for it." }));
  handle(DIMSUM_IPC.packagesReviewPlan, (_event, input) => packages.reviewPlan(packageRequestSchema.parse(input).folder));
  handle(DIMSUM_IPC.packagesReviewStart, (_event, input) => { const { folder, reviewer, seen } = reviewStartSchema.parse(input); return packages.startReview(folder, reviewer, seen); });
  handle(DIMSUM_IPC.packagesReviewStop, (_event, input) => packages.stopReview(packageRequestSchema.parse(input).folder));
  handle(DIMSUM_IPC.packagesRecordings, (_event, input) => packages.scenes(packageRequestSchema.parse(input).folder));
  const recorder = (event: Electron.IpcMainInvokeEvent, id: string) => {
    const found = packages.recorderFor(event.sender, id);
    if (!found) throw new Error("This recording has ended.");
    return found;
  };
  handle(DIMSUM_IPC.recordingAttach, (event, input) => {
    const found = recorder(event, recordingRequestSchema.parse(input).id);
    found.watch();
    return found.attach();
  });
  handle(DIMSUM_IPC.recordingInput, (event, input) => { const { id, data } = recordingInputSchema.parse(input); recorder(event, id).input(data); });
  handle(DIMSUM_IPC.recordingContinue, (event, input) => { recorder(event, recordingRequestSchema.parse(input).id).proceed(); });
  handle(DIMSUM_IPC.recordingAnswer, (event, input) => { const { id, ask, choice } = recordingAnswerSchema.parse(input); recorder(event, id).answer(ask, choice); });
  handle(DIMSUM_IPC.recordingStop, (event, input) => { recorder(event, recordingRequestSchema.parse(input).id).stop(); });
}
