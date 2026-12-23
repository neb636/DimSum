import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  Button as AriaButton,
  Checkbox,
  CheckboxGroup,
  Dialog,
  DialogTrigger,
  Input,
  Label,
  ListBox,
  ListBoxItem,
  Modal,
  ModalOverlay,
  Popover,
  Select,
  SelectValue,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
} from "react-aria-components";
import {
  createEvaluator, detailKey, toggleDetailValue,
  resolveOptions,
  type PromptOptionDefinition,
  type PromptOptionEvaluator,
  type PromptOptionValue,
  type PromptSelections,
} from "../../../../shared/prompt-options";
import type { PromptMenuDefinition, PromptOptionTag } from "../../../core/prompt-menu-registry";
import { useMenuUpdates } from "./use-menu-updates";
import { describeToggle, isGroup, isInstruction, layoutIcons, optionKey, type ToolbarControl } from "./layout";
import { PERSONA_OPTION } from "../../personas/persona-option";
import { openSettings } from "../../settings/settings-dialog";
import { Button } from "../../../ui/controls";
import { CheckIcon, ChevronDownIcon } from "../../../ui/icons";
import { harnessOf, promptMenusFor, setPromptSelections, type ComposerTarget } from "../composer-state";
import type { PromptConditionContext } from "../../../../shared/prompt-options";
import { usePreferences } from "../../../state/preferences";

function groupByCategory(options: PromptOptionDefinition[]): [string, PromptOptionDefinition[]][] {
  // Keep the configured order even when two controls in the same category are separated.
  const groups: [string, PromptOptionDefinition[]][] = [];
  for (const option of options) {
    const category = option.category ?? "";
    const last = groups.at(-1);
    if (last?.[0] === category) last[1].push(option);
    else groups.push([category, [option]]);
  }
  return groups;
}

function OptionTag({ tag }: { tag?: PromptOptionTag }) {
  if (!tag) return null;
  const Icon = tag.icon;
  return <span className="prompt-option-tag" title={tag.label}><Icon size={11} /><span className="visually-hidden">{tag.label}</span></span>;
}

function OptionControl({ option, value, onChange, tag, inlineIcon }: {
  option: PromptOptionDefinition;
  value: PromptOptionValue;
  onChange: (value: PromptOptionValue) => void;
  tag?: PromptOptionTag;
  inlineIcon?: ReactNode;
}) {
  const title: ReactNode = <span className="prompt-option-title">{inlineIcon}<span>{option.label}</span><OptionTag tag={tag} /></span>;
  switch (option.kind) {
    case "toggle":
      return <Switch className="prompt-option prompt-switch" isDisabled={option.disabled} isSelected={value === true} onChange={onChange}>
        <span className="prompt-option-copy">{title}{option.description && <small>{option.description}</small>}</span>
        <span className="switch-track" aria-hidden="true"><span className="switch-thumb" /></span>
      </Switch>;
    case "select": {
      const display = option.display ?? (option.choices.length <= 4 ? "segmented" : "dropdown");
      if (display === "list") {
        return <ListBox aria-label={option.label} className="prompt-choice-list" selectionMode="single" disallowEmptySelection
          selectedKeys={[String(value)]} onSelectionChange={(keys) => { if (keys !== "all" && keys.size) onChange(String([...keys][0])); }}>
          {option.choices.map((choice) => <ListBoxItem key={choice.id} id={choice.id} textValue={choice.label} className="prompt-choice">
            {({ isSelected }) => <>
              <span className="prompt-option-copy"><span>{choice.label}</span>{choice.description && <small>{choice.description}</small>}</span>
              {isSelected && <CheckIcon size={14} />}
            </>}
          </ListBoxItem>)}
        </ListBox>;
      }
      if (display === "segmented") {
        return <div className="prompt-option prompt-segmented-option">
          <span className="prompt-option-copy">{title}{option.description && <small>{option.description}</small>}</span>
          <ToggleButtonGroup aria-label={option.label} className="segmented" selectionMode="single" disallowEmptySelection
            selectedKeys={[String(value)]} onSelectionChange={(keys) => { if (keys.size) onChange(String([...keys][0])); }}>
            {option.choices.map((choice) => <ToggleButton key={choice.id} id={choice.id} className="segment">{choice.label}</ToggleButton>)}
          </ToggleButtonGroup>
        </div>;
      }
      return <Select className="prompt-option prompt-select" selectedKey={String(value)} onSelectionChange={(key) => onChange(String(key))}>
        <Label className="prompt-option-copy">{title}{option.description && <small>{option.description}</small>}</Label>
        <AriaButton className="select-trigger"><SelectValue>{({ selectedText }) => selectedText}</SelectValue><ChevronDownIcon size={13} /></AriaButton>
        <Popover className="wb-popover prompt-select-popover"><ListBox>{option.choices.map((choice) => <ListBoxItem key={choice.id} id={choice.id} textValue={choice.label}>
          <div><span>{choice.label}</span>{choice.description && <small>{choice.description}</small>}</div>
        </ListBoxItem>)}</ListBox></Popover>
      </Select>;
    }
    case "multiSelect":
      return <CheckboxGroup className="prompt-option prompt-checkbox-group" value={Array.isArray(value) ? value : []} onChange={onChange}>
        <Label className="prompt-option-copy">{title}{option.description && <small>{option.description}</small>}</Label>
        <div className="prompt-checkboxes">{option.choices.map((choice) => <Checkbox key={choice.id} value={choice.id} className="wb-checkbox">
          <span className="checkbox-box"><CheckIcon size={11} /></span><span>{choice.label}</span>
        </Checkbox>)}</div>
      </CheckboxGroup>;
    case "text":
      return <TextField className="prompt-option prompt-text-option" value={typeof value === "string" ? value : ""} maxLength={option.maxLength} onChange={onChange}>
        <Label className="prompt-option-copy">{title}{option.description && <small>{option.description}</small>}</Label>
        <Input placeholder={option.placeholder} />
      </TextField>;
  }
}

function MenuOptions({ options, evaluator, onChange, tagOf, selections, details, override }: {
  details: PromptMenuDefinition["toggleDetails"];
  selections: PromptSelections;
  override: (id: string, value: string) => void;
  options: PromptOptionDefinition[];
  evaluator: PromptOptionEvaluator;
  onChange: (option: PromptOptionDefinition, value: PromptOptionValue) => void;
  tagOf: (optionId: string) => PromptOptionTag | undefined;
}) {
  const visible = options.filter((option) => evaluator.isVisible(option.id));
  if (!visible.length) return <p className="prompt-menu-empty">No options available.</p>;
  return <>{groupByCategory(visible).map(([category, items]) => <section className="prompt-menu-group" key={items[0].id} aria-label={category || undefined}>
    {category && <h4>{category}</h4>}
    {items.map((option) => {
      const Detail = option.kind === "toggle" && details && Object.hasOwn(details, option.id) && details[option.id].component;
      const value = evaluator.value(option);
      return <Fragment key={option.id}>
        <OptionControl option={option} value={value} onChange={(next) => onChange(option, next)} tag={tagOf(option.id)} />
        {Detail && value === true && <Detail value={toggleDetailValue(selections, option.id)} onChange={(next) => override(option.id, next)} />}
      </Fragment>;
    })}
  </section>)}</>;
}

function menuSummary(control: ToolbarControl, selections: PromptSelections, everyOption: PromptOptionDefinition[], conditions: PromptConditionContext): string | undefined {
  const { options } = control;
  const resolved = resolveOptions(options, selections, everyOption, conditions);
  if (!resolved.length) return undefined;
  for (const option of resolved) {
    const summary = describeToggle(control, option.id, selections)?.summary;
    if (summary) return resolved.length > 1 ? resolved.length + " · " + summary : summary;
  }
  return options.length === 1 ? resolved[0].summary : String(resolved.length);
}

/** Renders every registered prompt menu as a composer button with an options popover. */
export function PromptMenuBar({ target, selections }: { target: ComposerTarget; selections: PromptSelections }) {
  useMenuUpdates(target.workspaceId);
  usePreferences(); // Showing or hiding a menu in Settings redraws the bar.
  return <ControlBar target={target} menus={promptMenusFor(target)} selections={selections}
    onChange={(next) => setPromptSelections(target, next)} />;
}

/** Measure the real controls, keeping overflow mounted but inert so changes to labels or fonts are reflected. */
function useOverflow(preview: boolean, keys: string) {
  const ref = useRef<HTMLDivElement>(null);
  const [limit, setLimit] = useState(Infinity);
  useLayoutEffect(() => {
    const bar = ref.current;
    if (!bar || preview) return;
    const items = [...bar.querySelectorAll<HTMLElement>(":scope > .toolbar-item")];
    const measure = () => {
      let used = 0;
      const overflow = items.findIndex((item, index) => {
        used += item.offsetWidth + (index ? 2 : 0);
        return used + (index === items.length - 1 ? 0 : 40) > bar.clientWidth;
      });
      setLimit(overflow < 0 ? Infinity : overflow);
    };
    measure();
    const observer = new ResizeObserver(measure);
    [bar, ...items].forEach((item) => observer.observe(item));
    return () => observer.disconnect();
  }, [preview, keys]);
  return { ref, limit };
}

export function ControlBar({ target, menus, selections, onChange, wrap }: {
  target: ComposerTarget; menus: ToolbarControl[]; selections: PromptSelections;
  onChange: (next: PromptSelections) => void;
  wrap?: (control: ToolbarControl, element: ReactNode) => ReactNode;
}) {
  const [managing, setManaging] = useState<PromptMenuDefinition>();
  const everyOption = menus.flatMap((item) => item.options);
  const conditions = { providerId: harnessOf(target) };
  const evaluator = createEvaluator(everyOption, selections, conditions);
  const change = (option: PromptOptionDefinition, value: PromptOptionValue) => onChange({ ...selections, [option.id]: value });
  const Manager = managing?.manage?.component;
  const visible = menus.filter(({ inline, options }) => !inline || evaluator.isVisible(options[0].id));
  const { ref, limit } = useOverflow(Boolean(wrap), JSON.stringify(visible.map((control) => control.key)));
  const content = ({ menu, options, key }: ToolbarControl, close: () => void) => {
    const section = key === optionKey(PERSONA_OPTION) ? "personas" : isGroup(key) || isInstruction(key) ? "instructions" : undefined;
    return <>
      <header className="prompt-menu-header">
        <div><h3>{menu.label}</h3><p>{menu.description}</p></div>
        {!wrap && (section || menu.manage) && <Button className="link-button" onPress={() => {
          close();
          if (section) openSettings(section);
          else setManaging(menu);
        }}>Manage</Button>}
      </header>
      <div className="prompt-menu-body"><MenuOptions details={menu.toggleDetails} selections={selections}
        override={(id, value) => onChange({ ...selections, [detailKey(id)]: value })} options={options} evaluator={evaluator} onChange={change} tagOf={(id) => menu.optionTag?.(id, target)} /></div>
    </>;
  };
  const render = (control: ToolbarControl) => {
    const { menu, options, inline, icon } = control;
    const option = options[0];
    const Icon = menu.icon;
    const Badge = icon && layoutIcons[icon];
    if (inline && !Object.hasOwn(menu.toggleDetails ?? {}, option.id) && option.kind !== "multiSelect" && !(option.kind === "select" && option.display === "list")) {
      return <OptionControl option={{ ...option, description: undefined }} value={evaluator.value(option)}
        onChange={(value) => change(option, value)} inlineIcon={Badge && <Badge size={14} />} tag={menu.optionTag?.(option.id, target)} />;
    }
    const summary = menuSummary(control, selections, everyOption, conditions);
    return <DialogTrigger>
      <AriaButton className={`composer-chip ${summary ? "is-active" : ""}`} aria-label={summary ? `${menu.label}: ${summary}` : menu.label}>
        <Icon size={14} /><span>{menu.label}</span>{summary && <span className="composer-chip-value">{summary}</span>}<ChevronDownIcon size={12} />
      </AriaButton>
      <Popover className="wb-popover prompt-menu-popover" placement="top start" offset={10}>
        <Dialog aria-label={menu.label} className="prompt-menu-dialog">{({ close }) => content(control, close)}</Dialog>
      </Popover>
    </DialogTrigger>;
  };
  const extra = visible.slice(limit);
  const active = extra.reduce((count, { options }) => count + resolveOptions(options, selections, everyOption, conditions).length, 0);
  return <div className="prompt-menu-bar" ref={ref}>
    {visible.map((control, index) => <div className="toolbar-item" key={control.key} inert={index >= limit}>
      {wrap ? wrap(control, render(control)) : render(control)}
    </div>)}
    {extra.length > 0 && <DialogTrigger>
      <AriaButton className={`composer-chip toolbar-more ${active ? "is-active" : ""}`} aria-label={active ? `More controls, ${active} active` : "More controls"}>•••</AriaButton>
      <Popover className="wb-popover prompt-menu-popover" placement="top start">
        <Dialog aria-label="More controls" className="prompt-menu-dialog toolbar-extra">
          {({ close }) => extra.map((control) => <section key={control.key}>{content(control, close)}</section>)}
        </Dialog>
      </Popover>
    </DialogTrigger>}
    <ModalOverlay className="wb-modal-overlay" isDismissable isOpen={Boolean(managing)} onOpenChange={(open) => { if (!open) setManaging(undefined); }}>
      <Modal className="wb-modal">
        <Dialog aria-label={managing?.manage?.title} className="wb-dialog">
          <div className="dialog-header">
            <div><h2>{managing?.manage?.title}</h2><p>{managing?.manage?.description}</p></div>
            <Button onPress={() => setManaging(undefined)}>Done</Button>
          </div>
          {Manager && <Manager workspaceId={target.workspaceId} close={() => setManaging(undefined)} />}
        </Dialog>
      </Modal>
    </ModalOverlay>
  </div>;
}
