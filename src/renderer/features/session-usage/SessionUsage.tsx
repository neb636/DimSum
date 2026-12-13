import { Button as AriaButton, Dialog, DialogTrigger, Popover } from "react-aria-components";
import type { WidgetProps } from "@dimsum/sdk";
import type { AgentSessionUsage } from "../../../shared/models";
import { useAgentRuntimes } from "../../core/agent-runtimes";

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat();

const formatCost = (usd: number) => usd > 0 && usd < 0.01 ? "<$0.01" : `${usd > 0 ? "~" : ""}${dollars.format(usd)}`;
const totalTokens = (tokens: NonNullable<AgentSessionUsage["tokens"]>) => tokens.input + tokens.cachedInput + tokens.cacheWrite + tokens.output;

function summary({ cost, tokens }: AgentSessionUsage): string | undefined {
  if (cost) return formatCost(cost.usd);
  return tokens && `${compact.format(totalTokens(tokens))} tokens`;
}

function basis({ cost }: AgentSessionUsage, agent: string): string {
  if (!cost) return "Tokens used by this conversation.";
  if (cost.basis === "reported") return `${agent}’s own estimate for this conversation, at API prices.`;
  return `Estimated from this conversation’s tokens at published API prices (${new Date(cost.pricesAt).toLocaleDateString(undefined, { dateStyle: "medium" })}).`;
}

/** The conversation's cost so far, or its tokens when there is no price; pressed, what that is made of. */
export function SessionUsage({ viewId }: WidgetProps) {
  const runtime = useAgentRuntimes((state) => state.sessions[viewId ?? ""]);
  const usage = runtime?.usage;
  const label = usage && summary(usage);
  if (!usage || !label) return null;
  const { tokens } = usage;
  return <DialogTrigger>
    <AriaButton className="strip-button session-usage" aria-label={`Session usage: ${label}`}>{label}</AriaButton>
    <Popover className="wb-popover session-usage-popover" placement="top start">
      <Dialog aria-label="Session usage" className="session-usage-dialog">
        <div className="session-usage-head"><span>Session usage</span><strong>{label}</strong></div>
        <p>{basis(usage, runtime.provider.label)}</p>
        {usage.subscription && <p>This session runs on your subscription. {usage.cost ? "The figure is what the same work would cost through the API, not a charge." : ""}</p>}
        {tokens ? <dl className="session-usage-tokens">
          <dt>Input</dt><dd>{whole.format(tokens.input)}</dd>
          <dt>Input read from cache</dt><dd>{whole.format(tokens.cachedInput)}</dd>
          {tokens.cacheWrite > 0 && <><dt>Input written to cache</dt><dd>{whole.format(tokens.cacheWrite)}</dd></>}
          <dt>Output, with reasoning</dt><dd>{whole.format(tokens.output)}</dd>
        </dl> : <p>{runtime.provider.label} doesn’t report token totals here.</p>}
        {usage.notes?.map((note) => <p key={note}>{note}</p>)}
      </Dialog>
    </Popover>
  </DialogTrigger>;
}
