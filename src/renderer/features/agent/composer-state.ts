import { reviewSettingsSchema } from "../../../shared/adversarial-review";
import { PERSONA_OPTION } from "../personas/persona-option";
import { planReviewOption, reviewChoice, reviewOption, REVIEW_OVERRIDE } from "../adversarial-review/options";
import { create } from "zustand";
import { getPreferences } from "../../state/preferences";
import { enabledCliChoice } from "../settings/default-cli";
import type { AgentDeliveryResult, AgentModelSettings, AgentPromptRequest, AgentViewState, PromptAttachment } from "../../../shared/models";
import { resumeRequest, savedConversation } from "../../../shared/agent-conversations";
import { attachmentsPrompt, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS } from "../../../shared/prompt-attachments";
import { repositoryIdOf } from "../../../shared/workspace-tree";
import { controlContributions, resolveLayout, savedLayout } from "./prompt-menus/layout";
import { resetSelections, toggleDetailValue, type PromptSelections } from "../../../shared/prompt-options";
import { sessionTitleDraft } from "../../../shared/session-title";
import type { AssembledPrompt } from "../../core/prompt-assembler";
import { errorMessage } from "../../core/errors";
import { showNotification } from "../../core/notifications";
import { services } from "../../core/services";
import { closeAgentRuntime, isUnusedConversation, markAgentPrompted, startAgentRuntime, untilSubmittable, useAgentRuntimes, type AgentRuntime } from "../../core/agent-runtimes";
import { useWorkbenchStore } from "../../state/workbench-store";
import { agentProvidersReady, missingProviderReason } from "./agent-providers";
import { modelSettings, needsModelChoice, workspaceHarness } from "./agent-models";
import { confirmDestructive } from "../../ui/confirm";
import { SendIcon } from "../../ui/icons";
import { createElement } from "react";
import { createWorktree } from "../worktrees/worktrees";
import { z } from "zod";
import { useComposerFocus } from "./send-selection";

export interface ComposerTarget { workspaceId: string; viewId: string; }
export interface PromptPreview extends AssembledPrompt { intent: AgentPromptRequest["intent"]; }
/** A prompt on its way out: what the person wrote and attached, and the prompt it makes with what the composer adds. */
interface Outgoing {
  draft: string;
  attachments: PromptAttachment[];
  preview: PromptPreview;
}
interface FirstTitle {
  fallback: string;
  draft?: string;
}
interface ComposerRuntime {
  sending: boolean;
  launching: boolean;
  /** Files still being stored; the prompt can't go until they are. */
  attaching: number;
  result?: AgentDeliveryResult;
  /** An uncertain delivery whose Enter went: main may still see the CLI take it (`confirmedDeliveries` rises). */
  unconfirmed?: { prompt: string; revision: number; controller: AgentRuntime["controller"]; confirmedBefore: number; firstTitle?: FirstTitle };
  resumeError?: string;
}
const emptyRuntime: ComposerRuntime = { sending: false, launching: false, attaching: 0 };
export const useComposerState = create<{ views: Record<string, ComposerRuntime> }>(() => ({ views: {} }));
export const emptyComposerRuntime = emptyRuntime;

/**
 * Where the view is now. A tab can move to another workspace while it works (a session starting in a new worktree
 * moves into it), so a target captured earlier is looked up again by its view.
 */
function current(target: ComposerTarget): ComposerTarget {
  const owner = useWorkbenchStore.getState().workspaces.find((w) => w.views.some((v) => v.id === target.viewId));
  return owner && owner.id !== target.workspaceId ? { workspaceId: owner.id, viewId: target.viewId } : target;
}
function stateFor(target: ComposerTarget): AgentViewState | undefined {
  const { workspaceId, viewId } = current(target);
  return useWorkbenchStore.getState().workspaces.find((w) => w.id === workspaceId)?.views.find((v) => v.id === viewId)?.state as AgentViewState | undefined;
}
function patchView(target: ComposerTarget, patch: Partial<AgentViewState>): void {
  const { workspaceId, viewId } = current(target);
  useWorkbenchStore.getState().updateViewState(workspaceId, viewId, patch);
}
export function patchComposer(target: ComposerTarget, patch: Pick<AgentViewState, "draft" | "attachments" | "intent" | "modelSettings">): void {
  patchView(target, { ...patch, composerRevision: (stateFor(target)?.composerRevision ?? 0) + 1 });
}
export function setPromptSelections(target: ComposerTarget, promptSelections: PromptSelections): void {
  patchView(target, { promptSelections });
}
/** The agent harness this composer sends to: the running CLI's, else the one chosen for the view, else the workspace's. */
export function harnessOf(target: ComposerTarget): string | undefined {
  return useAgentRuntimes.getState().sessions[target.viewId]?.providerId ?? stateFor(target)?.providerId ?? workspaceHarness(current(target).workspaceId);
}
/** The composer menus for this view, with what their conditions may ask about. Menus hidden in Settings are left out. */
export function promptMenusFor(target: ComposerTarget) {
  const repository = repositoryIdOf(useWorkbenchStore.getState().workspaces, target.workspaceId);
  const menus = services.promptMenus.resolve({ ...target, providerId: harnessOf(target) }).map(({ menu, options }) => ({
    menu, options: options.filter((option) => option === reviewOption || (option.id !== reviewOption.id && option.id !== REVIEW_OVERRIDE)),
  }));
  const controls = resolveLayout(savedLayout(getPreferences().composer, repository), menus);
  if (stateFor(target)?.intent !== "plan") return controls;
  return controls.map((control) => ({ ...control, options: control.options.map((option) => option === reviewOption ? planReviewOption : option) }));
}

function requestedReview(target: ComposerTarget) {
  const selections = stateFor(target)?.promptSelections ?? {};
  return selections[reviewOption.id] === true && promptMenusFor(target).some(({ options }) => options.includes(reviewOption))
    ? reviewSettingsSchema.safeParse(reviewChoice(toggleDetailValue(selections, reviewOption.id))) : undefined;
}
const targetArgs = { workspaceId: z.string().min(1), viewId: z.string().min(1) };
/** The agent view a command names, which must be in the workspace it says. */
function agentView(target: ComposerTarget): AgentViewState {
  const view = useWorkbenchStore.getState().workspaces.find((w) => w.id === target.workspaceId)?.views.find((v) => v.id === target.viewId);
  if (view?.type !== "agent") throw new Error("There is no such agent session in that workspace.");
  return (view.state ?? {}) as AgentViewState;
}
function exists(target: ComposerTarget): boolean {
  const { workspaceId, viewId } = current(target);
  return Boolean(useWorkbenchStore.getState().workspaces.find((w) => w.id === workspaceId)?.views.some((v) => v.id === viewId));
}
function updateRuntime(viewId: string, patch: Partial<ComposerRuntime>): void {
  useComposerState.setState((state) => ({ views: { ...state.views, [viewId]: { ...(state.views[viewId] ?? emptyRuntime), ...patch } } }));
}
/** A new choice (model, effort) makes the last delivery's message stale. */
export function clearComposerResult(viewId: string): void {
  if (useComposerState.getState().views[viewId]?.result) updateRuntime(viewId, { result: undefined });
}
export function clearComposerRuntime(viewId: string): void {
  useComposerState.setState((state) => { const views = { ...state.views }; delete views[viewId]; return { views }; });
}
export function composedPrompt(target: ComposerTarget): PromptPreview {
  const state = stateFor(target);
  return { ...services.promptAssembler.assemble(state?.draft ?? "", services.promptContributors.collect(current(target))), intent: state?.intent ?? "default" };
}
function outgoing(target: ComposerTarget): Outgoing {
  const state = stateFor(target);
  return { draft: state?.draft ?? "", attachments: [...(state?.attachments ?? [])], preview: composedPrompt(target) };
}
function notSent(viewId: string, message: string): void {
  updateRuntime(viewId, { result: { outcome: "not-sent", stage: "none", message } });
}

/** Options clear or keep their choice after a send, by their own setting or their menu's. */
function resetMenusAfterSend(target: ComposerTarget): void {
  let selections = stateFor(target)?.promptSelections ?? {};
  for (const { menu, options } of promptMenusFor(target)) selections = resetSelections(options, selections, menu.resetAfterSend, menu.toggleDetails);
  const reset = { ...selections };
  delete reset[REVIEW_OVERRIDE];
  delete reset[reviewOption.id];
  delete reset[PERSONA_OPTION]; // Even while the layout hides it.
  setPromptSelections(target, reset);
}

/** Stores what fits and adds it to the prompt, in order; reports the rest in one error. */
async function attachFiles(target: ComposerTarget, files: File[]): Promise<void> {
  const attaching = () => useComposerState.getState().views[target.viewId]?.attaching ?? 0;
  const room = Math.max(0, MAX_ATTACHMENTS - (stateFor(target)?.attachments?.length ?? 0) - attaching());
  const fitting = files.filter((file) => file.size <= MAX_ATTACHMENT_BYTES);
  const accepted = fitting.slice(0, room);
  const problems: string[] = [];
  if (fitting.length < files.length) problems.push(`Files over ${MAX_ATTACHMENT_BYTES / (1024 * 1024)} MB can’t be attached.`);
  if (accepted.length < fitting.length) problems.push(`A prompt can hold ${MAX_ATTACHMENTS} attachments.`);
  updateRuntime(target.viewId, { attaching: attaching() + accepted.length });
  const saved = await Promise.allSettled(accepted.map(async (file) =>
    window.workbench.attachments.save(target.viewId, file.name, new Uint8Array(await file.arrayBuffer()))));
  updateRuntime(target.viewId, { attaching: attaching() - accepted.length });
  const added = saved.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
  if (added.length && exists(target)) patchComposer(target, { attachments: [...(stateFor(target)?.attachments ?? []), ...added] });
  saved.forEach((result, index) => { if (result.status === "rejected") problems.push(`Could not attach ${accepted[index].name}.`); });
  if (problems.length) throw new Error(problems.join(" "));
}

/** Puts an edited copy where the original was on the prompt. The original stays stored: an earlier prompt may name it. */
function replaceAttachment(target: ComposerTarget, id: string, attachment: PromptAttachment): void {
  const attachments = stateFor(target)?.attachments ?? [];
  if (!attachments.some((item) => item.id === id)) throw new Error("That attachment is no longer on the prompt.");
  patchComposer(target, { attachments: attachments.map((item) => item.id === id ? attachment : item) });
}

/**
 * The folder the CLI runs in, creating the session's worktree the first time it is needed.
 * Resuming never creates one: a CLI finds earlier conversations by folder, and a new worktree has none.
 */
export async function prepareSessionFolder(target: ComposerTarget, resume = false): Promise<string> {
  const workspace = useWorkbenchStore.getState().workspaces.find((w) => w.id === current(target).workspaceId);
  const state = stateFor(target);
  if (!workspace) throw new Error("The workspace was removed.");
  if (state?.cwd) return state.cwd;
  const worktree = !resume && state?.runIn?.kind === "worktree" ? state.runIn : undefined;
  if (!worktree) {
    patchView(target, { cwd: workspace.path, runIn: { kind: "checkout" } });
    return workspace.path;
  }
  // The new worktree is listed under the repository, and the session moves into it, as its tab there.
  return (await createWorktree({ workspaceId: workspace.id, branch: worktree.branch, base: worktree.base?.ref, moveViewId: target.viewId })).path;
}

const sameSettings = (a: AgentModelSettings | null, b: AgentModelSettings | null) => a?.model === b?.model && a?.effort === b?.effort;
/**
 * The composer's model and effort when they differ from what the running conversation was launched with.
 * Undefined when nothing is pending, or for a resumed conversation, whose settings are its own.
 */
export function pendingSettings(runtime: AgentRuntime | undefined, state: AgentViewState | undefined): AgentModelSettings | undefined {
  if (!runtime || runtime.settings === undefined) return undefined;
  const wanted = modelSettings(runtime.providerId, state?.modelSettings?.[runtime.providerId]);
  return wanted && !sameSettings(wanted, runtime.settings) ? wanted : undefined;
}
function launchSettings(providerId: string, target: ComposerTarget): AgentModelSettings | undefined {
  return modelSettings(providerId, stateFor(target)?.modelSettings?.[providerId]) ?? undefined;
}

/** The provider and launch request that reopen this view's saved conversation, if it has one. */
function reopening(target: ComposerTarget) {
  const state = stateFor(target);
  const siblings = useWorkbenchStore.getState().workspaces.flatMap((w) => w.views.filter((v) => v.type === "agent").map((v) => (v.state ?? {}) as AgentViewState));
  const provider = services.sessions.get(savedConversation(state)?.providerId ?? "");
  const resume = resumeRequest(state, siblings);
  return resume && provider?.kind === "agent" ? { provider, resume } : undefined;
}

/**
 * Remembers a running conversation once something has happened in it, from the composer or typed in the terminal.
 * Until then a CLI has saved nothing, so there would be nothing to resume.
 */
function rememberConversations(): void {
  useAgentRuntimes.subscribe((state, previous) => {
    if (state.sessions === previous.sessions) return;
    for (const [viewId, runtime] of Object.entries(state.sessions)) {
      if (!runtime.prompted && !runtime.status?.started) continue;
      const workspace = useWorkbenchStore.getState().workspaces.find((w) => w.views.some((v) => v.id === viewId));
      if (!workspace) continue;
      const target = { workspaceId: workspace.id, viewId };
      const id = runtime.controller.conversationId;
      const saved = stateFor(target)?.conversation;
      if (saved?.providerId !== runtime.providerId || saved.id !== id) patchView(target, { conversation: { providerId: runtime.providerId, id } });
    }
  });
}

function titleFromPrompt(draft: string): string {
  const line = draft.trim().split("\n")[0].trim();
  return line.length > 40 ? `${line.slice(0, 39).trimEnd()}…` : line;
}

let lastTitleFailureNotice = -Infinity;

function nameSession(target: ComposerTarget, controller: AgentRuntime["controller"], { fallback, draft }: FirstTitle): void {
  const runtime = useAgentRuntimes.getState().sessions[target.viewId];
  if (runtime?.controller !== controller || !stateFor(target)?.autoTitle) return;
  const store = useWorkbenchStore.getState();
  store.renameView(current(target).workspaceId, target.viewId, fallback);
  patchView(target, { autoTitle: false });
  const { automaticallyNameSessions, disabledAgentProviders, fallbackAgentProviderId } = getPreferences();
  if (!draft || runtime.settings === undefined || !automaticallyNameSessions) return;
  const primary = enabledCliChoice(store.defaultAgentProviderId, disabledAgentProviders);
  const fallbackCli = enabledCliChoice(fallbackAgentProviderId, disabledAgentProviders);
  void window.workbench.agent.generateTitle(draft, primary, fallbackCli).then(({ title, providerFailed }) => {
    if (!getPreferences().automaticallyNameSessions || useAgentRuntimes.getState().sessions[target.viewId]?.controller !== controller) return;
    const { workspaceId, viewId } = current(target);
    const latest = useWorkbenchStore.getState();
    const view = latest.workspaces.find((item) => item.id === workspaceId)?.views.find((item) => item.id === viewId);
    if (view?.title !== fallback) return;
    if (title) {
      latest.renameView(workspaceId, viewId, title);
    } else if (providerFailed && performance.now() - lastTitleFailureNotice >= 60_000) {
      lastTitleFailureNotice = performance.now();
      showNotification({
        title: "Built-in AI couldn’t name the session",
        body: "The session kept its prompt excerpt. Check your CLI choices under Settings → General → Built-in AI.",
      });
    }
  }).catch(() => { /* Keep the excerpt if the request couldn't reach Built-in AI. */ });
}

/** After the CLI takes a prompt: menus reset, the view is titled, and the composer clears unless edited meanwhile. */
function finishSubmitted(target: ComposerTarget, controller: AgentRuntime["controller"], revision: number, prompt: string, firstTitle?: FirstTitle): void {
  services.events.emit("prompt.sent", { ...current(target), providerId: useAgentRuntimes.getState().sessions[target.viewId]?.providerId, prompt });
  resetMenusAfterSend(target);
  if (firstTitle) nameSession(target, controller, firstTitle);
  if ((stateFor(target)?.composerRevision ?? 0) === revision) {
    patchComposer(target, { draft: "", attachments: [], intent: "default" });
  }
}

/** Prompts held until the CLI can take one, by view: aborting one sends it over the draft in the terminal. */
const held = new Map<string, AbortController>();
/** Waits like `untilSubmittable`; true when the person chose not to wait for the draft in the terminal. */
async function holdPrompt(viewId: string, controller: AgentRuntime["controller"], idle = false): Promise<boolean> {
  const hold = new AbortController();
  held.set(viewId, hold);
  try { await untilSubmittable(controller, idle, hold.signal); }
  finally { if (held.get(viewId) === hold) held.delete(viewId); }
  return hold.signal.aborted;
}

/** An uncertain delivery the CLI took after all (seen by main, never guessed here) becomes a submitted one. */
function confirmLate(target: ComposerTarget): void {
  const composer = useComposerState.getState().views[target.viewId];
  const pending = composer?.unconfirmed;
  const runtime = useAgentRuntimes.getState().sessions[target.viewId];
  if (!pending || runtime?.controller !== pending.controller || (runtime.status?.confirmedDeliveries ?? 0) <= pending.confirmedBefore) return;
  updateRuntime(target.viewId, { unconfirmed: undefined, result: { outcome: "submitted", stage: "enter", message: "The CLI took the prompt after all." } });
  if (exists(target)) finishSubmitted(target, pending.controller, pending.revision, pending.prompt, pending.firstTitle);
}
function confirmLateDeliveries(): void {
  useAgentRuntimes.subscribe((state, previous) => {
    if (state.sessions === previous.sessions) return;
    for (const [viewId, composer] of Object.entries(useComposerState.getState().views)) {
      if (!composer.unconfirmed) continue;
      const workspace = useWorkbenchStore.getState().workspaces.find((w) => w.views.some((v) => v.id === viewId));
      if (workspace) confirmLate({ workspaceId: workspace.id, viewId });
    }
  });
}

export function registerComposerContributions(): void {
  rememberConversations();
  confirmLateDeliveries();
  services.promptContributors.register({ id: "prompt-menus", contributions: (target) => {
    const selections = stateFor(target)?.promptSelections ?? {};
    return controlContributions(promptMenusFor(target), selections, harnessOf(target));
  } });
  services.promptContributors.register({ id: "attachments", contributions: (target) => {
    const attachments = stateFor(target)?.attachments ?? [];
    return attachments.length ? [{ id: "attachments", kind: "attachment", enabled: true, content: attachmentsPrompt(attachments),
      source: attachments.length === 1 ? attachments[0].name : `${attachments.length} attachments` }] : [];
  } });
  // Context set from elsewhere (an extension's lab): a chip each, sent before the prompt until removed.
  services.promptContributors.register({ id: "composer-context", contributions: (target) =>
    Object.entries(stateFor(target)?.context ?? {}).map(([key, { label, text }]) => ({ id: `context:${key}`, source: label, kind: "context", content: text, enabled: true })) });
  services.commands.register<ComposerTarget & { files: File[] }>("agent.composer.attach", ({ files, ...target }) => attachFiles(target, files));
  services.commands.register<ComposerTarget & { id: string; attachment: PromptAttachment }>("agent.composer.replaceAttachment",
    ({ id, attachment, ...target }) => replaceAttachment(target, id, attachment));
  const attachBytesArgs = z.object({ ...targetArgs, name: z.string().min(1).max(255), bytes: z.instanceof(Uint8Array) });
  services.commands.register<z.infer<typeof attachBytesArgs>>("agent.composer.attachBytes", ({ name, bytes, ...target }) => {
    agentView(target);
    return attachFiles(target, [new File([bytes as Uint8Array<ArrayBuffer>], name)]);
  }, undefined, { description: "Adds bytes (a screenshot, an export) to an agent session's prompt as an attachment.", args: attachBytesArgs });
  const setDraftArgs = z.object({ ...targetArgs, text: z.string().max(500_000), mode: z.enum(["replace", "append"]).optional() });
  services.commands.register<z.infer<typeof setDraftArgs>>("agent.composer.setDraft", ({ text, mode, ...target }) => {
    agentView(target);
    const draft = stateFor(target)?.draft?.replace(/\s+$/, "") ?? "";
    patchComposer(target, { draft: mode === "append" && draft ? `${draft}\n\n${text}` : text });
  }, undefined, { description: "Replaces an agent session's draft, or adds to it with mode \"append\".", args: setDraftArgs });
  const setContextArgs = z.object({ ...targetArgs, key: z.string().min(1).max(100), label: z.string().min(1).max(80).optional(), text: z.string().max(100_000).optional() });
  services.commands.register<z.infer<typeof setContextArgs>>("agent.composer.setContext", ({ key, label, text, ...target }) => {
    const context = { ...agentView(target).context };
    if (text === undefined) delete context[key];
    else context[key] = { label: label ?? key, text };
    patchView(target, { context });
  }, undefined, { description: "Context that goes with every prompt of an agent session until removed (no text removes it), shown as a chip.", args: setContextArgs });
  const focusArgs = z.object(targetArgs);
  services.commands.register<z.infer<typeof focusArgs>>("agent.composer.focus", (target) => {
    if (agentView(target).composerCollapsed) patchView(target, { composerCollapsed: false });
    useComposerFocus.setState({ viewId: target.viewId });
  }, undefined, { args: focusArgs });
  // An earlier prompt, back in the composer. It goes after whatever is there, never over it: a draft in progress isn't
  // lost to a click. Its files are still stored (they stay as long as the view does).
  services.commands.register<ComposerTarget & { text: string; attachments?: PromptAttachment[]; plan?: boolean }>("agent.composer.reuse", ({ text, attachments = [], plan, ...target }) => {
    const state = agentView(target);
    const draft = state.draft?.replace(/\s+$/, "") ?? "";
    const held = state.attachments ?? [];
    const added = attachments.filter((item) => !held.some((other) => other.id === item.id)).slice(0, Math.max(0, MAX_ATTACHMENTS - held.length));
    patchComposer(target, { draft: draft ? `${draft}\n\n${text}` : text, attachments: [...held, ...added], ...(draft || held.length ? {} : { intent: plan ? "plan" : "default" }) });
  });
  const sendDraft = async (sent: ComposerTarget, overDraft = false): Promise<void> => {
    // The first send of a session starting in a new worktree comes from the checkout it just left.
    const target = current(sent);
    const runtime = useAgentRuntimes.getState().sessions[target.viewId];
    // No CLI yet: sending starts one with the harness shown, as the composer's Send does.
    if (!runtime && stateFor(target)?.draft?.trim()) { await services.commands.execute("agent.session.launch", { ...target, providerId: harnessOf(target) }); return; }
    if (!runtime || !stateFor(target)?.draft?.trim() || useComposerState.getState().views[target.viewId]?.sending) return;
    // Model and effort are launch arguments. Nothing has gone to this conversation yet, so start it again with the
    // ones chosen in the composer, then send.
    if (isUnusedConversation(runtime) && pendingSettings(runtime, stateFor(target)) !== undefined) {
      closeAgentRuntime(target.viewId);
      await services.commands.execute("agent.session.launch", { ...target, providerId: runtime.providerId });
      return;
    }
    // The CLI is still starting (or asking something in the terminal): hold the prompt until it can take one.
    // A first Plan prompt can switch modes only while idle. A review must start its own identifiable turn.
    const planningFirst = stateFor(target)?.intent === "plan" && !runtime.prompted;
    const needsIdle = planningFirst || Boolean(requestedReview(target));
    if (!overDraft && (!runtime.status?.canSubmit || (needsIdle && runtime.status.activity !== "ready"))) {
      const lifecycle = runtime.status?.lifecycle;
      if (lifecycle === "exited" || lifecycle === "failed") { notSent(target.viewId, runtime.status?.reason ?? "The CLI stopped."); return; }
      if (useComposerState.getState().views[target.viewId]?.launching) return;
      updateRuntime(target.viewId, { launching: true, result: undefined });
      try { overDraft = await holdPrompt(target.viewId, runtime.controller, needsIdle); }
      catch (error) { updateRuntime(target.viewId, { launching: false }); notSent(target.viewId, errorMessage(error)); return; }
      updateRuntime(target.viewId, { launching: false });
      if (!exists(target)) return;
    }
    const state = stateFor(target);
    if (!state?.draft?.trim()) return;
    const review = requestedReview(target);
    if (review && !review.success) { notSent(target.viewId, "Choose a review provider and model in Instructions or turn off Adversarial review."); return; }
    const entry = outgoing(target);
    const revision = state.composerRevision ?? 0;
    // Before-send guards (built-in and extensions'): one block refuses the send; warnings ask once.
    const findings = services.sendGuards.check({ draft: entry.draft, composed: entry.preview.content, ...target, providerId: runtime.providerId });
    const blocked = findings.find((finding) => finding.severity === "block");
    if (blocked) { notSent(target.viewId, blocked.message); return; }
    const warnings = findings.filter((finding) => finding.severity === "warn");
    if (warnings.length) {
      const send = await confirmDestructive({
        title: "Send this prompt?", message: "Something in this prompt may need a second look before it goes to the agent.",
        warning: warnings.map((warning) => warning.message).join(" "), subject: { icon: createElement(SendIcon, { size: 16 }), name: entry.draft.trim().split("\n")[0].slice(0, 80) },
        confirmLabel: "Send anyway", tone: "caution",
      });
      if (!send || !exists(target) || (stateFor(target)?.composerRevision ?? 0) !== revision) return;
    }
    // A warning approved for the session does not also authorize sending the draft to the Default CLI.
    const firstTitle = state.autoTitle ? { fallback: titleFromPrompt(entry.draft), draft: warnings.length ? undefined : sessionTitleDraft(entry.draft) } : undefined;
    updateRuntime(target.viewId, { sending: true, result: undefined, unconfirmed: undefined });
    const confirmedBefore = useAgentRuntimes.getState().sessions[target.viewId]?.status?.confirmedDeliveries ?? 0;
    let result: AgentDeliveryResult;
    try {
      result = await runtime.controller.sendPrompt({
        review: review?.data ? { settings: review.data, includeTask: !warnings.length } : undefined,
        prompt: entry.preview.content, intent: entry.preview.intent, written: { text: entry.draft, attachments: entry.attachments }, overDraft,
      });
    }
    catch { result = { outcome: "uncertain", stage: "unknown", message: "Delivery could not be confirmed. Inspect the terminal before retrying." }; }
    if (!exists(target)) return;
    const unconfirmed = result.outcome === "uncertain" && result.stage === "enter" ? { prompt: entry.preview.content, revision, controller: runtime.controller, confirmedBefore, firstTitle } : undefined;
    updateRuntime(target.viewId, { sending: false, result, unconfirmed });
    if (result.outcome !== "not-sent") markAgentPrompted(target.viewId);
    // The CLI may already have taken it while the result was on its way.
    if (unconfirmed) confirmLate(target);
    if (result.outcome !== "submitted") return;
    finishSubmitted(target, runtime.controller, revision, entry.preview.content, firstTitle);
  };
  services.commands.register<ComposerTarget>("agent.composer.send", (target) => sendDraft(target));
  // A held prompt goes now, although the terminal's input seems to hold a draft.
  services.commands.register<ComposerTarget>("agent.composer.sendOverDraft", ({ viewId }) => held.get(viewId)?.abort());
  // The CLI starts when the first prompt is sent: prepare its folder, launch it, wait for its input, then deliver.
  // `providerId` is the harness shown as selected, which may be a default that was never saved to the view.
  services.commands.register<ComposerTarget & { providerId?: string }>("agent.session.launch", async ({ providerId, ...target }) => {
    const workspace = useWorkbenchStore.getState().workspaces.find((w) => w.id === current(target).workspaceId);
    const state = stateFor(target);
    const composer = useComposerState.getState().views[target.viewId];
    if (!workspace || !state?.draft?.trim() || composer?.launching || composer?.sending) return;
    // Sending from a conversation that's waiting to be reopened continues it.
    const reopen = reopening(target);
    // Its provider is gone. The prompt belongs to that conversation, so it doesn't start another one elsewhere.
    const saved = savedConversation(state);
    if (saved && !reopen) { notSent(target.viewId, missingProviderReason(saved.providerId)); return; }
    const provider = reopen?.provider ?? services.sessions.get(providerId ?? state.providerId ?? "");
    if (provider?.kind !== "agent") { notSent(target.viewId, "Choose an available harness first."); return; }
    if (!reopen && needsModelChoice(provider.id, state.modelSettings?.[provider.id])) { notSent(target.viewId, "Choose a model first."); return; }
    if (state.providerId !== provider.id) patchView(target, { providerId: provider.id });
    if (!reopen) useWorkbenchStore.getState().rememberAgentProvider(workspace.id, provider.id);
    updateRuntime(target.viewId, { launching: true, result: undefined, resumeError: undefined });
    let overDraft: boolean;
    try {
      const cwd = await prepareSessionFolder(target, Boolean(reopen));
      overDraft = await holdPrompt(target.viewId, await startAgentRuntime(target.viewId, provider, { workspacePath: cwd, resume: reopen?.resume, settings: reopen ? undefined : launchSettings(provider.id, target) }));
    } catch (error) {
      updateRuntime(target.viewId, { launching: false });
      notSent(target.viewId, errorMessage(error));
      return;
    }
    updateRuntime(target.viewId, { launching: false });
    await sendDraft(target, overDraft);
  });
  // A new conversation with the composer's model and effort; the draft stays.
  services.commands.register<ComposerTarget>("agent.session.restart", async (target) => {
    const runtime = useAgentRuntimes.getState().sessions[target.viewId];
    const provider = services.sessions.get(runtime?.providerId ?? "");
    if (!runtime || provider?.kind !== "agent" || useComposerState.getState().views[target.viewId]?.sending) return;
    closeAgentRuntime(target.viewId);
    patchView(target, { conversation: null });
    updateRuntime(target.viewId, { result: undefined });
    try { await startAgentRuntime(target.viewId, provider, { workspacePath: await prepareSessionFolder(target), settings: launchSettings(provider.id, target) }); }
    catch (error) { notSent(target.viewId, errorMessage(error)); }
  });
  // Reopens the saved conversation in its folder. Only a click, or being the view the app opens on, gets here.
  services.commands.register<ComposerTarget>("agent.session.resume", async (target) => {
    // The view the app opens on can ask before the window knows which providers extensions add.
    if (savedConversation(stateFor(target)) && !reopening(target)) await agentProvidersReady();
    const composer = useComposerState.getState().views[target.viewId];
    const reopen = reopening(target);
    if (!reopen || useAgentRuntimes.getState().sessions[target.viewId] || composer?.launching || composer?.sending) return;
    updateRuntime(target.viewId, { launching: true, result: undefined, resumeError: undefined });
    try { await startAgentRuntime(target.viewId, reopen.provider, { workspacePath: await prepareSessionFolder(target, true), resume: reopen.resume }); }
    catch (error) { updateRuntime(target.viewId, { resumeError: errorMessage(error) }); }
    finally { updateRuntime(target.viewId, { launching: false }); }
  });
  // Leaves the saved conversation (or a CLI that failed to reopen it) behind for a new one; the draft stays.
  services.commands.register<ComposerTarget>("agent.session.forget", (target) => {
    closeAgentRuntime(target.viewId);
    updateRuntime(target.viewId, { resumeError: undefined, result: undefined });
    patchView(target, { conversation: null, modelSettings: {} });
  });
}
