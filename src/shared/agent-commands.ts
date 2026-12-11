import { z } from "zod";

/**
 * Commands an agent session may run with `dimsum command`: those registered with `agents: true`. They live in the
 * window that owns the session, so main asks it (`request`, main → window) and it answers (`reply`).
 */
export const AGENT_COMMANDS_IPC = {
  request: "agent-commands:request",
  reply: "agent-commands:reply",
} as const;

/** A command as an agent sees it. `args`: its arguments as JSON Schema, when its schema can say. */
export interface AgentCommandInfo {
  id: string;
  title?: string;
  description?: string;
  args?: unknown;
}

/** Main → window: list the commands offered to the agent in `viewId`, or run one. */
export type AgentCommandRequest = { requestId: string; viewId: string } & ({ action: "list" } | { action: "call"; id: string; args?: unknown });

/** What the window answers: the list or the command's result, as JSON, or why it couldn't. */
export const agentCommandReplySchema = z.object({
  requestId: z.string().uuid(),
  result: z.string().max(1024 * 1024).optional(),
  error: z.string().max(4000).optional(),
});
export type AgentCommandReply = z.infer<typeof agentCommandReplySchema>;

export interface AgentCommandsApi {
  /** Answers main's requests for agents' `dimsum command` calls. One handler per window; returns unsubscribe. */
  serve: (handler: (request: AgentCommandRequest) => Promise<Omit<AgentCommandReply, "requestId">>) => () => void;
}
