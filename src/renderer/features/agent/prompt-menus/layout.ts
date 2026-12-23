import type { ComposerItem, ComposerLayout, Preferences, PromptContribution } from "../../../../shared/models";
import { resolveOptions, toggleDetailValue, type PromptSelections } from "../../../../shared/prompt-options";
import type { PromptMenuOptions } from "../../../core/prompt-menu-registry";
import { PERSONA_OPTION } from "../../personas/persona-option";
import { CheckIcon, LayersIcon, ListChecksIcon, SparkIcon } from "../../../ui/icons";

export const layoutIcons = { list: ListChecksIcon, spark: SparkIcon, check: CheckIcon, layers: LayersIcon };
export const home = "menu:instructions";
export const isInstruction = (key: string) => key.startsWith("option:");
export const isGroup = (key: string) => key === home || key.startsWith("group:");
export const optionKey = (id: string) => "option:" + id;

export function savedLayout(settings: Preferences["composer"], repository?: string): ComposerLayout {
  return (repository && settings.repositories?.[repository]) || settings.layout ||
    settings.hiddenMenus.map((id) => ({ key: "menu:" + id, hidden: true }));
}

/** Keep absent references for other checkouts. New menus and unplaced instructions join automatically. */
export function completeLayout(saved: ComposerLayout, menus: PromptMenuOptions[]): ComposerLayout {
  const layout = new Map(saved.map((item) => [item.key, item]));
  const add = (item: ComposerItem) => { if (!layout.has(item.key)) layout.set(item.key, item); };
  // Persona was a menu of its own before it moved into Instructions. Someone who hid it keeps it hidden.
  const personaMenu = layout.get("menu:persona");
  layout.delete("menu:persona");
  if (personaMenu?.hidden) add({ key: optionKey(PERSONA_OPTION), parent: home, hidden: true });
  for (const { menu, options } of menus) {
    add({ key: "menu:" + menu.id });
    if (menu.id === "instructions") for (const option of options) add({ key: optionKey(option.id), parent: home });
  }
  return [...layout.values()];
}

export interface ToolbarControl extends PromptMenuOptions {
  key: string;
  inline?: boolean;
  icon?: ComposerItem["icon"];
}

/** Only instructions can move out of their registered menu. Extension menus keep their own options and policies. */
export function resolveLayout(saved: ComposerLayout, menus: PromptMenuOptions[]): ToolbarControl[] {
  const layout = completeLayout(saved, menus);
  const registered = new Map(menus.map((entry) => ["menu:" + entry.menu.id, entry]));
  const source = registered.get(home);
  const definitions = new Map(source?.options.map((option) => [optionKey(option.id), option]));
  const optionsFor = (items: ComposerLayout) => items.flatMap((item) => {
    const option = definitions.get(item.key);
    if (!option || item.hidden) return [];
    if (Object.hasOwn(source?.menu.toggleDetails ?? {}, option.id)) return [option];
    return [option.kind === "toggle" && item.defaultOn !== undefined ? { ...option, defaultOn: item.defaultOn } : option];
  });
  const controls: ToolbarControl[] = [];
  for (const item of layout) {
    const { key, icon } = item;
    if (item.hidden || item.parent) continue;
    if (source && (isGroup(key) || isInstruction(key))) {
      const inline = isInstruction(key);
      const options = optionsFor(inline ? [item] : layout.filter((child) => child.parent === key));
      if (key !== home && !options.length) continue;
      const menu = key === home ? source.menu : {
        ...source.menu, id: key, label: inline ? options[0].label : item.label || "Menu",
        icon: layoutIcons[icon ?? "layers"],
      };
      controls.push({ key, menu, options, inline, icon });
    } else {
      const entry = registered.get(key);
      if (entry) controls.push({ key, ...entry });
    }
  }
  return controls;
}

export function describeToggle({ menu, options }: PromptMenuOptions, id: string, selections: PromptSelections) {
  if (!menu.toggleDetails || !Object.hasOwn(menu.toggleDetails, id) || !options.some((o) => o.id === id && o.kind === "toggle")) return;
  return menu.toggleDetails[id].describe?.(toggleDetailValue(selections, id));
}

export function controlContributions(controls: ToolbarControl[], selections: PromptSelections, providerId?: string): PromptContribution[] {
  const all = controls.flatMap((entry) => entry.options);
  return controls.flatMap(({ menu, options, inline }) =>
    resolveOptions(options, selections, all, { providerId }).map((resolved) => ({
      id: menu.id + ":" + resolved.id, source: inline ? resolved.summary : menu.label + ": " + resolved.summary,
      kind: menu.kind, content: describeToggle({ menu, options }, resolved.id, selections)?.text ?? resolved.text, enabled: true,
      placement: options.find((option) => option.id === resolved.id)?.placement ?? menu.placement,
    })));
}
