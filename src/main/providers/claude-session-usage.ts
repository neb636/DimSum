import type { AgentUsage } from "../agent-provider";
import { plainStatusLine, statusLineIn, theirStatusLine } from "./claude-config";
import { mergeClaudeSettings } from "./claude-hooks";

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
const record = (value: unknown) => typeof value === "object" && value !== null ? value as Record<string, unknown> : undefined;

/** The status line earlier launch arguments set: the plan usage meter's, which already runs the person's own. */
function givenStatusLine(args: string[]) {
  const merged = mergeClaudeSettings(args);
  return merged.map((arg, index) => merged[index - 1] === "--settings" ? statusLineIn(arg) : undefined).find(Boolean);
}

/**
 * Claude Code gives its status line command the session's cost so far, worked out by Claude Code itself at API prices
 * (or the person's own `modelPricing`), on a subscription too. For sessions DimSum starts, that payload also goes to the
 * session's channel; then the status line there already was runs with the same payload, and its output is what shows.
 */
export const claudeSessionUsage: AgentUsage = {
  launchArgs(args, forward, cwd) {
    const current = givenStatusLine(args) ?? theirStatusLine(cwd);
    if (current && !plainStatusLine(current)) return args;
    const script = `payload=$(head -c 1048576); printf '%s' "$payload" | (${forward}); [ -n "$1" ] || exit 0; printf '%s' "$payload" | /bin/sh -c "$1"`;
    const command = `/bin/sh -c ${quote(script)} dimsum ${quote(current ? String(current.command) : "")}`;
    return [...args, "--settings", JSON.stringify({ statusLine: { ...(current ?? { type: "command", padding: 0 }), command } })];
  },
  parse(message) {
    const payload = record(message);
    // Hooks come through the same channel; none of them carries a cost.
    const usd = payload?.hook_event_name === undefined ? record(payload?.cost)?.total_cost_usd : undefined;
    if (typeof usd !== "number" || !Number.isFinite(usd) || usd < 0) return undefined;
    // These two limits are only there for subscribers; a company gateway's spend limit is a window of another name.
    const limits = record(payload?.rate_limits);
    return { cost: { usd, basis: "reported" }, ...(limits?.five_hour || limits?.seven_day ? { subscription: true } : {}) };
  },
};
