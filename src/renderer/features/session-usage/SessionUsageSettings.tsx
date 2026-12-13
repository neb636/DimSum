import { Checkbox } from "react-aria-components";
import { useWorkbenchStore } from "../../state/workbench-store";
import { CheckIcon } from "../../ui/icons";
import { FEATURE_ID, sessionUsageSettings } from "./session-usage-settings";

/** Settings ▸ General: whether model prices may be downloaded. */
export function SessionUsageSettings() {
  const { downloadPrices } = sessionUsageSettings(useWorkbenchStore((state) => state.featureSettings));
  return <div className="session-usage-settings" role="group" aria-labelledby="session-usage-settings-label">
    <span id="session-usage-settings-label" className="session-usage-settings-label">Session usage</span>
    <Checkbox className="wb-checkbox" isSelected={downloadPrices} onChange={(value) => useWorkbenchStore.getState().setFeatureSettings(FEATURE_ID, { downloadPrices: value })}>
      <span className="checkbox-box"><CheckIcon size={11} /></span><span>Download current model prices</span>
    </Checkbox>
    <p className="settings-help">
      Codex reports tokens but no cost, so DimSum estimates it from published API prices. At most once a day it downloads LiteLLM’s public price list from GitHub; nothing about you or your sessions is sent. Off, the prices DimSum already has are used.
    </p>
  </div>;
}
