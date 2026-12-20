import type { ComponentType } from "react";
import type { AgentProvider } from "../../core/session-provider-registry";
import type { AgentFeedItem, AgentSessionEvent, AgentSessionStatus, AgentSessionUsage, AgentTurn } from "../../../shared/models";
import { onAgentSessionEvent } from "../../core/session-events";

export function cliAgentProvider(id: string, label: string, icon?: ComponentType<{ size?: number }>): AgentProvider {
  return { id, label, icon, kind: "agent", async create(context) {
    if (!context.viewId) throw new Error("Agent sessions require an owning view.");
    const sessionId = await window.workbench.agent.create({ providerId: id, workspacePath: context.workspacePath,
      viewId: context.viewId, cols: context.cols ?? 100, rows: context.rows ?? 24, resume: context.resume, settings: context.settings });
    let status: AgentSessionStatus | undefined;
    let statusSequence = 0;
    let conversationId: string | undefined;
    const listeners = new Set<(status: AgentSessionStatus) => void>();
    const attachments = new Set<() => void>();
    // The latest version of each turn, oldest first. One heard after the snapshot was taken is newer than its copy there.
    const turns = new Map<string, AgentTurn>();
    const heardAt = new Map<string, number>();
    const turnListeners = new Set<(turn: AgentTurn) => void>();
    let usage: AgentSessionUsage | null = null;
    let usageSequence = 0;
    const usageListeners = new Set<(usage: AgentSessionUsage | null) => void>();
    // The feed by entry id. Until its snapshot is in, changes heard are kept to apply over it.
    const feed = new Map<string, AgentFeedItem>();
    let early: Extract<AgentSessionEvent, { type: "feed" }>[] | undefined = [];
    const feedListeners = new Set<(items: AgentFeedItem[], dropped: string[]) => void>();
    const changeFeed = (items: AgentFeedItem[], dropped: string[]) => {
      for (const id of dropped) feed.delete(id);
      for (const item of items) feed.set(item.id, item);
      feedListeners.forEach((listener) => listener(items, dropped));
    };
    const off = onAgentSessionEvent(sessionId, (event) => {
      if (event.type === "status") {
        statusSequence = event.sequence;
        status = event.status;
        listeners.forEach((listener) => listener(event.status));
      } else if (event.type === "turn") {
        turns.set(event.turn.id, event.turn);
        heardAt.set(event.turn.id, event.sequence);
        turnListeners.forEach((listener) => listener(event.turn));
      } else if (event.type === "usage") {
        usageSequence = event.sequence;
        usage = event.usage;
        usageListeners.forEach((listener) => listener(event.usage));
      } else if (event.type === "feed") {
        if (early) early.push(event); else changeFeed(event.items, event.dropped ?? []);
      }
    });
    try {
      const initial = await window.workbench.agent.attach(sessionId);
      if (initial.sequence >= statusSequence) status = initial.status;
      if (initial.sequence >= usageSequence) usage = initial.usage ?? null;
      conversationId = initial.conversationId;
      const heard = new Map(turns);
      turns.clear();
      const newer = (id: string) => (heardAt.get(id) ?? 0) > initial.sequence ? heard.get(id) : undefined;
      for (const turn of initial.turns) turns.set(turn.id, newer(turn.id) ?? turn);
      for (const [id, turn] of heard) if (!turns.has(id)) turns.set(id, turn);
      // What the feed held before this listened (a resumed conversation's record is read at once), then what was heard since.
      const snapshot = await window.workbench.agent.feed(sessionId);
      const later = early!.filter((event) => event.sequence > snapshot.sequence);
      early = undefined;
      changeFeed(snapshot.items, []);
      for (const event of later) changeFeed(event.items, event.dropped ?? []);
    } catch (error) { off(); window.workbench.agent.terminate(sessionId); throw error; }
    return {
      id: sessionId,
      kind: "agent",
      conversationId,
      input: (data) => window.workbench.agent.input(sessionId, data),
      resize: (cols, rows) => window.workbench.agent.resize(sessionId, cols, rows),
      sendPrompt: (request) => window.workbench.agent.sendPrompt(sessionId, request),
      interrupt: () => window.workbench.agent.interrupt(sessionId),
      onStatus: (listener) => { listeners.add(listener); if (status) listener(status); return () => { listeners.delete(listener); }; },
      onTurn: (listener) => { turnListeners.add(listener); turns.forEach((turn) => listener(turn)); return () => { turnListeners.delete(listener); }; },
      onUsage: (listener) => { usageListeners.add(listener); if (usage) listener(usage); return () => { usageListeners.delete(listener); }; },
      onFeed: (listener) => { feedListeners.add(listener); if (feed.size) listener([...feed.values()], []); return () => { feedListeners.delete(listener); }; },
      attach: (onSnapshot, onData, onError) => {
        let active = true;
        let sequence: number | undefined;
        const pending: AgentSessionEvent[] = [];
        const consume = (event: AgentSessionEvent) => {
          if (!active) return;
          if (sequence === undefined) { pending.push(event); return; }
          if (event.sequence <= sequence) return;
          sequence = event.sequence;
          if (event.type === "data") onData(event.data);
        };
        const unsubscribe = onAgentSessionEvent(sessionId, consume);
        const detach = () => { active = false; unsubscribe(); attachments.delete(detach); };
        attachments.add(detach);
        void window.workbench.agent.attach(sessionId).then((snapshot) => {
          if (!active) return;
          onSnapshot(snapshot);
          sequence = snapshot.sequence;
          pending.splice(0).forEach(consume);
        }).catch((error: unknown) => { if (active) onError(String(error)); detach(); });
        return detach;
      },
      dispose: () => { off(); attachments.forEach((detach) => detach()); listeners.clear(); turnListeners.clear(); usageListeners.clear(); feedListeners.clear(); },
      terminate: () => window.workbench.agent.terminate(sessionId),
    };
  } };
}
