import { defineExtension } from "@dimsum/sdk";
import { useWorkbenchStore } from "../../state/workbench-store";
import { sessionUsageSettings } from "./session-usage-settings";
import { SessionUsage } from "./SessionUsage";
import { SessionUsageSettings } from "./SessionUsageSettings";
import "./session-usage.css";

/** Session usage: what the conversation in an agent tab has used so far, beside the agent's status. */
export const sessionUsage = defineExtension({
  name: "Session usage",
  description: "What each agent session has used, in dollars at API prices or tokens.",
  activate(ctx) {
    ctx.widgets.register({ id: "session-usage", slot: "agent.session.strip", component: SessionUsage });
    ctx.widgets.register({ id: "session-usage-settings", slot: "settings.general", order: 11, component: SessionUsageSettings });
    // Nothing is downloaded until the saved settings have been read.
    let sent: boolean | undefined;
    const send = () => {
      const state = useWorkbenchStore.getState();
      const allowed = state.isHydrated && sessionUsageSettings(state.featureSettings).downloadPrices;
      if (allowed === sent) return;
      sent = allowed;
      void window.workbench.agent.setPriceDownloads(allowed).catch(() => undefined);
    };
    send();
    ctx.subscriptions.push({ dispose: useWorkbenchStore.subscribe(send) });
  },
});
