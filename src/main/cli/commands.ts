import { randomUUID } from "node:crypto";
import type { WebContents } from "electron";
import { AGENT_COMMANDS_IPC, agentCommandReplySchema, type AgentCommandReply, type AgentCommandRequest } from "../../shared/agent-commands";
import { handle } from "../ipc";

type Body = { action: "list" } | { action: "call"; id: string; args?: unknown };

interface Pending {
  owner: WebContents;
  resolve: (reply: Omit<AgentCommandReply, "requestId">) => void;
  timer: ReturnType<typeof setTimeout>;
  forget: () => void;
}

const LIST_TIMEOUT_MS = 10_000;
const CALL_TIMEOUT_MS = 10 * 60_000;

/**
 * Agent commands live in the window that owns a session (extensions register them there), so `dimsum command` asks
 * that window and waits for its answer. Only that window's answer counts, and one that reloads or closes meanwhile
 * fails the call.
 */
export class AgentCommandsBridge {
  private readonly pending = new Map<string, Pending>();

  constructor() {
    handle(AGENT_COMMANDS_IPC.reply, (event, input) => {
      const reply = agentCommandReplySchema.parse(input);
      const pending = this.pending.get(reply.requestId);
      if (!pending || pending.owner !== event.sender) return;
      this.settle(reply.requestId, { result: reply.result, error: reply.error });
    });
  }

  /** The window's answer: the result as JSON (undefined when the command returned nothing), or an error. */
  async ask(owner: WebContents, viewId: string, body: Body, signal: AbortSignal): Promise<string | undefined> {
    if (owner.isDestroyed()) throw new Error("The window that owns this session has closed.");
    // Stopped before it was asked (while its workspace was looked up): the command never runs.
    if (signal.aborted) throw new Error("Stopped.");
    const requestId = randomUUID();
    const reply = await new Promise<Omit<AgentCommandReply, "requestId">>((resolve) => {
      const gone = () => this.settle(requestId, { error: "The window that owns this session reloaded or closed." });
      const aborted = () => this.settle(requestId, { error: "Stopped." });
      // The page itself, not a frame in it: a preview navigating is not the window reloading.
      owner.once("destroyed", gone);
      owner.once("did-navigate", gone);
      owner.once("render-process-gone", gone);
      signal.addEventListener("abort", aborted, { once: true });
      const timeout = body.action === "list" ? LIST_TIMEOUT_MS : CALL_TIMEOUT_MS;
      this.pending.set(requestId, {
        owner, resolve, timer: setTimeout(() => this.settle(requestId, { error: `No answer within ${timeout / 1000} seconds.` }), timeout),
        forget: () => {
          owner.off("destroyed", gone);
          owner.off("did-navigate", gone);
          owner.off("render-process-gone", gone);
          signal.removeEventListener("abort", aborted);
        },
      });
      const request: AgentCommandRequest = { requestId, viewId, ...body };
      owner.send(AGENT_COMMANDS_IPC.request, request);
    });
    if (reply.error !== undefined) throw new Error(reply.error);
    return reply.result;
  }

  private settle(requestId: string, reply: Omit<AgentCommandReply, "requestId">): void {
    const pending = this.pending.get(requestId);
    if (!pending) return;
    this.pending.delete(requestId);
    clearTimeout(pending.timer);
    pending.forget();
    pending.resolve(reply);
  }
}
