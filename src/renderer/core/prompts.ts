import { create } from "zustand";
import type { PromptInputOptions, PromptPickItem, PromptPickOptions } from "@dimsum/sdk";

/**
 * Questions the app asks the person in its own box (where the command palette shows): a line of text, or a choice from
 * a list. One shows at a time; the others wait their turn. Each resolves with the answer, or undefined when the person
 * dismissed it, so whoever asked can carry on or stop.
 */
export type PromptRequest = { id: number } & (
  | { kind: "input"; options: PromptInputOptions; resolve: (answer: string | undefined) => void }
  | { kind: "pick"; options: PromptPickOptions; resolve: (answer: PromptPickItem[] | undefined) => void }
);

export const usePrompts = create<{ queue: PromptRequest[] }>(() => ({ queue: [] }));
let next = 0;

const enqueue = (request: PromptRequest) => usePrompts.setState((state) => ({ queue: [...state.queue, request] }));
const take = (id: number): PromptRequest | undefined => {
  const request = usePrompts.getState().queue.find((item) => item.id === id);
  if (request) usePrompts.setState((state) => ({ queue: state.queue.filter((item) => item.id !== id) }));
  return request;
};

/** A question still open; `cancel` withdraws it (its asker stopped), answering undefined. */
export interface PendingPrompt<T> { answer: Promise<T | undefined>; cancel: () => void }

export function askInput(options: PromptInputOptions): PendingPrompt<string> {
  const id = ++next;
  const answer = new Promise<string | undefined>((resolve) => enqueue({ id, kind: "input", options, resolve }));
  return { answer, cancel: () => answerPrompt(id, undefined) };
}

export function askPick(options: PromptPickOptions): PendingPrompt<PromptPickItem[]> {
  const id = ++next;
  const answer = new Promise<PromptPickItem[] | undefined>((resolve) => enqueue({ id, kind: "pick", options, resolve }));
  return { answer, cancel: () => answerPrompt(id, undefined) };
}

/** The person's answer to the question on screen (undefined: they dismissed it). */
export function answerPrompt(id: number, answer: string | PromptPickItem[] | undefined): void {
  const request = take(id);
  if (!request) return;
  if (request.kind === "input") request.resolve(typeof answer === "string" ? answer : undefined);
  else request.resolve(Array.isArray(answer) ? answer : undefined);
}

/** One line of text. */
export const promptInput = (options: PromptInputOptions): Promise<string | undefined> => askInput(options).answer;
/** One choice from a list. */
export const promptPick = async (options: Omit<PromptPickOptions, "multiple">): Promise<PromptPickItem | undefined> => (await askPick({ ...options, multiple: false }).answer)?.[0];
