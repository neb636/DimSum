import type { AgentSessionUsage } from "../../../shared/models";

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });

const formatCost = (usd: number) => usd > 0 && usd < 0.01 ? "<$0.01" : `${usd > 0 ? "~" : ""}${dollars.format(usd)}`;
const totalTokens = (tokens: NonNullable<AgentSessionUsage["tokens"]>) => tokens.input + tokens.cachedInput + tokens.cacheWrite + tokens.output;

/** What a conversation has used, in a few characters: its cost, or its tokens when there is no price. */
export function usageSummary({ cost, tokens }: AgentSessionUsage): string | undefined {
  if (cost) return formatCost(cost.usd);
  return tokens && `${compact.format(totalTokens(tokens))} tokens`;
}
