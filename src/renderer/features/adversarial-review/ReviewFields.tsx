import { Button as AriaButton, Label, Select, SelectValue, ListBox, ListBoxItem, Popover } from "react-aria-components";
import { reviewSettingsSchema } from "../../../shared/adversarial-review";
import { ChevronDownIcon } from "../../ui/icons";
import { Button } from "../../ui/controls";
import { useWorkbenchStore } from "../../state/workbench-store";
import { usePreferences } from "../../state/preferences";
import { useAgentProviders } from "../agent/agent-providers";
import { openSettings } from "../settings/settings-dialog";
import { defaults, reviewChoice, REVIEW_ID } from "./options";

type Choice = ReturnType<typeof defaults>;
type Item = { id: string; label: string; available?: boolean };
function Field({ label, items, value, change }: { label: string; items: Item[]; value?: string; change: (key: string) => void }) {
  return <Select className="review-field" placeholder={value ? "Unavailable" : "Choose…"} isDisabled={!items.length}
    selectedKey={items.some((item) => item.id === value) ? value : null}
    onSelectionChange={(key) => { if (key !== null) change(String(key)); }}>
    <Label>{label}</Label>
    <AriaButton className="select-trigger"><SelectValue /><ChevronDownIcon size={13} /></AriaButton>
    <Popover className="wb-popover"><ListBox items={items}>
      {(item) => <ListBoxItem id={item.id} isDisabled={item.available === false} textValue={item.label}>
        {item.label}{item.available === false && " · Not installed"}
      </ListBoxItem>}
    </ListBox></Popover>
  </Select>;
}

const items = (keys: string[]) => keys.map((id) => ({ id, label: id }));
function ReviewFields({ choice, change, composer }: { choice: Choice; change: (next: Choice) => void; composer?: boolean }) {
  const { disabledAgentProviders } = usePreferences();
  const { items: providers = [] } = useAgentProviders();
  const reviewers = providers.filter((p) => p.source === "builtin" && p.supportsInternalAi && p.models?.length && !disabledAgentProviders.includes(p.id));
  const provider = reviewers.find((p) => p.id === choice.providerId && p.available);
  const model = provider?.models?.find((m) => m.id === choice.model);
  const efforts = model?.efforts ?? [];
  const problem = !reviewers.some((p) => p.available) ? "Install or enable a review provider." :
    !provider || !model || !reviewSettingsSchema.safeParse(choice).success || (efforts.length && !efforts.includes(choice.effort ?? "")) ?
      "Choose an available provider and model." : undefined;
  return <div className="review-fields">
    <Field label="Review provider" value={choice.providerId} items={reviewers}
      change={(providerId) => change({ providerId, rounds: choice.rounds })} />
    <Field label="Review model" value={choice.model} items={provider?.models ?? []} change={(id) => {
      const levels = provider?.models?.find((m) => m.id === id)?.efforts ?? [];
      change({ ...choice, model: id, effort: levels.includes("medium") ? "medium" : levels[0] });
    }} />
    {efforts.length > 0 && <Field label="Review effort" value={choice.effort} items={items(efforts)} change={(effort) => change({ ...choice, effort })} />}
    <Field label="Maximum rounds" value={String(choice.rounds)} items={items(["1", "2", "3", "4", "5"])} change={(value) => change({ ...choice, rounds: Number(value) })} />
    <p>{composer ? "For this prompt only. " : "Enable in Instructions for each prompt. "}The reviewer receives your task, session diff and relevant code. Uses your provider’s allowance.</p>
    {problem && (composer || choice.providerId || !reviewers.some((p) => p.available)) && <p role="status">{problem} {composer &&
      <Button className="link-button" onPress={() => openSettings()}>Settings</Button>}</p>}
  </div>;
}

export function ReviewOverrides({ value, onChange }: { value?: string; onChange: (value: string) => void }) {
  const settings = useWorkbenchStore((s) => s.featureSettings);
  return <ReviewFields composer choice={reviewChoice(value, settings)} change={(next) => onChange(JSON.stringify(next))} />;
}

export function ReviewDefaults() {
  const settings = useWorkbenchStore((s) => s.featureSettings);
  return <div className="review-defaults">
    <h3>Adversarial review</h3>
    <ReviewFields choice={defaults(settings)} change={(choice) => useWorkbenchStore.getState().setFeatureSettings(REVIEW_ID, choice)} />
  </div>;
}
