import { app, BrowserWindow } from "electron";
import { existsSync } from "node:fs";
import path from "node:path";
import { EXTENSIONS_DIR, PACKAGE_MANIFEST_FILE } from "../../shared/app-identity";
import { DIMSUM_IPC, extensionNameSchema, packageRequestSchema, type DimsumSettings } from "../../shared/dimsum";
import type { PackageFinding, PackageListing, PackageState } from "../../shared/extension-packages";
import { readLayers } from "../config-layers";
import { dimsumHome } from "../dimsum-home";
import { packageFolders } from "../extensions/catalog";
import { writeExtensionStatus } from "../extensions/status";
import { handle } from "../ipc";
import { askAboutPackage, unreviewedPackagesAllowed } from "./approval";
import type { ExtensionKind } from "./kinds";
import { bundleLogic } from "./logic";
import { parseManifest, type PackageManifest } from "./manifest";
import { Receipts } from "./receipts";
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
  /** What the person allowed last, with its program's place: the approved version, or one whose program has moved since. */
  allowed?: { checked: CheckedPackage; program?: string };
}
interface RunningPackage { digest: string; dispose: () => void }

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

  constructor(private readonly options: { folder: () => string; seal: Seal; reservedNames: () => string[]; kinds: readonly ExtensionKind[] }) {
    this.kinds = new Map(options.kinds.map((kind) => [kind.id, kind]));
    this.store = new PackageStore(options.folder);
    this.receipts = new Receipts(options.folder, options.seal);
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
    if (!unreviewedPackagesAllowed()) throw new Error("This extension needs a review first, which this version of DimSum can't do yet.");
    const place = candidate.kind.program?.(candidate.manifest);
    if (place && place.path === undefined) throw new Error(place.finding.message);
    const { allowed } = record;
    const before = allowed && allowed.checked.kind.id === candidate.kind.id ? allowed.checked.kind.approval(allowed.checked.manifest, allowed.program) : undefined;
    if (!await askAboutPackage(candidate.manifest.name, candidate.digest, candidate.kind.approval(candidate.manifest, place?.path), before, allowed && allowed.checked.digest !== candidate.digest)) return false;
    await this.exclusively(async () => {
      // The folder may have changed meanwhile, and its copy with it.
      await this.store.put(folder, candidate.snapshot);
      await this.receipts.write({ version: 1, package: folder, digest: candidate.digest, kind: candidate.kind.id, rules: candidate.kind.rules, ...(place ? { program: place.path } : {}), approvedAt: new Date().toISOString() });
    });
    await this.refresh();
    return true;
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
    await this.apply(folder, approved, on, allowed?.program);
    const failure = this.failed.get(folder);
    const next: PackageListing["next"] = findings.length && !candidate ? "draft" : !candidate ? undefined : unreviewedPackagesAllowed() ? "waiting-for-approval" : "needs-review";
    const state: PackageState = !approved ? next ?? "draft"
      : !unreviewedPackagesAllowed() ? "needs-review"
      : !on ? "off" : this.running.has(folder) ? "on" : failure?.stopped ? "stopped" : "failed";
    const shown = approved ?? candidate;
    const error = approved ? state === "failed" || state === "stopped" ? failure?.error : undefined : problem;
    return {
      approved, candidate, allowed,
      listing: {
        id, folder, title: shown?.manifest.name ?? title ?? folder, state, findings,
        ...(shown ? { kind: shown.kind.label } : {}), ...(shown?.manifest.icon ? { icon: shown.manifest.icon } : {}),
        ...(approved && next ? { next } : {}), ...(error ? { error } : {}),
      },
    };
  }

  /** The version the person approved, if its receipt and its copy both still count, and its program is where it was. */
  private async approvedVersion(folder: string): Promise<{ approved?: CheckedPackage; problem?: string; allowed?: PackageRecord["allowed"] }> {
    const receipt = await this.receipts.read(folder);
    if (!receipt) return {};
    const snapshot = await this.store.get(folder, receipt.digest);
    if (!snapshot) return { problem: "The approved copy is missing or was altered, so it has to be approved again." };
    const result = await this.check(folder, snapshot);
    // An update of the app may judge it by stricter rules than it was approved under.
    if (!result.ok) return { problem: `The approved version no longer passes the checks: ${result.findings[0]?.message ?? "unknown"}` };
    if (result.checked.kind.id !== receipt.kind || result.checked.kind.rules !== receipt.rules) return { problem: "This version of DimSum has newer rules for this kind of extension, so it has to be approved again." };
    const allowed = { checked: result.checked, ...(receipt.program ? { program: receipt.program } : {}) };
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
    const wanted = on && approved && unreviewedPackagesAllowed() ? approved : undefined;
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
        stopped: (error) => {
          if (this.running.get(folder) !== started) return;
          this.stop(folder);
          this.failed.set(folder, { digest: wanted.digest, error, stopped: true });
          void this.refresh();
        },
      });
      started.dispose = () => active.dispose();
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
  private async report({ id, folder, state, next, findings, error }: PackageListing): Promise<void> {
    const report = { status: state, ...(next ? { next } : {}), ...(findings.length ? { findings } : {}), ...(error ? { error } : {}) };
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

const untitled = (folder: string) => ({ id: `user:${folder}`, folder, title: folder });

/** Ids turned off in `~/.dimsum/settings.json`; undefined while that file can't be read. It can turn off, never approve. */
async function turnedOff(): Promise<ReadonlySet<string> | undefined> {
  const { user } = await readLayers("settings");
  if (user?.status === "invalid") return undefined;
  return new Set((user?.value as DimsumSettings | undefined)?.extensions?.disabled ?? []);
}

/** The store's folder in the profile, which only DimSum writes. */
export const extensionStoreFolder = () => path.join(app.getPath("userData"), "extension-store");

/** What the window may do: see the states, and ask for the person to be asked. It can't approve or start anything. */
export function registerExtensionPackages(packages: ExtensionPackages): void {
  handle(DIMSUM_IPC.packagesList, () => packages.list());
  handle(DIMSUM_IPC.packagesRequestApproval, (_event, input) => packages.requestApproval(packageRequestSchema.parse(input).folder));
}
