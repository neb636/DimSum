import { useState, type DragEvent, type ReactNode } from "react";
import { Button as AriaButton, Input, Label, Switch, Tab, TabList, TabPanel, Tabs, TextArea, TextField } from "react-aria-components";
import { repositoryOf } from "../../../shared/workspace-tree";
import type { ComposerItem, ComposerLayout } from "../../../shared/models";
import type { PromptSelections } from "../../../shared/prompt-options";
import { createId } from "../../core/id";
import { services } from "../../core/services";
import { updatePreferences, usePreferences } from "../../state/preferences";
import { useWorkbenchStore } from "../../state/workbench-store";
import { useChoiceDialog } from "../../ui/ChoiceDialog";
import { Button, IconButton } from "../../ui/controls";
import { ArrowDownIcon, ArrowUpIcon, ChevronDownIcon, ChevronRightIcon, CloseIcon, LayersIcon, PlusIcon, UndoIcon } from "../../ui/icons";
import { harnessOf } from "../agent/composer-state";
import { useMenuUpdates } from "../agent/prompt-menus/use-menu-updates";
import { ControlBar } from "../agent/prompt-menus/PromptMenuBar";
import { completeLayout, controlContributions, home, isGroup, isInstruction, layoutIcons, optionKey, resolveLayout, savedLayout } from "../agent/prompt-menus/layout";
import { InstructionsManager, type ControlType } from "../instructions/InstructionsManager";
import { workspaceInstructions } from "../instructions/instructions-menu";
import { PersonaManager } from "../personas/PersonaManager";
import { PERSONA_OPTION } from "../personas/persona-option";
import { useSettingsDialog } from "./settings-dialog";
import "../../theme/composer-settings.css";

export function ComposerSettings({ workspaceId }: { workspaceId: string }) {
  const selected = useSettingsDialog((state) => state.composerTab ?? "layout");
  return <Tabs className="composer-settings" selectedKey={selected} onSelectionChange={(key) => {
    useSettingsDialog.setState({ composerTab: key === "instructions" || key === "personas" ? key : undefined });
  }}>
    <TabList aria-label="Prompt composer" className="layout-tabs">
      <Tab id="layout">Layout</Tab><Tab id="instructions">Instructions</Tab><Tab id="personas">Personas</Tab>
    </TabList>
    <TabPanel id="layout"><LayoutEditor workspaceId={workspaceId} key={workspaceId} /></TabPanel>
    <TabPanel id="instructions"><InstructionsManager workspaceId={workspaceId} close={() => useSettingsDialog.setState({ open: false })} /></TabPanel>
    <TabPanel id="personas"><PersonaManager workspaceId={workspaceId} /></TabPanel>
  </Tabs>;
}

const types: [ControlType, string][] = [
  ["toggle", "Toggle"], ["select", "Dropdown choice"], ["segmented", "Segmented control"], ["multiSelect", "Multi-select"], ["text", "Text field"],
];
const mime = "application/x-dimsum-composer";
type Inspector = { key: string; edit?: boolean } | { create: ControlType };
type Destination = { parent?: string; before?: string };

function move(layout: ComposerLayout, key: string, { parent, before }: Destination): ComposerLayout {
  const item = layout.find((entry) => entry.key === key);
  if (!item || before === key || (parent && (!isInstruction(key) || !isGroup(parent)))) return layout;
  const rest = layout.filter((entry) => entry !== item);
  const index = rest.findIndex((entry) => entry.key === before);
  rest.splice(index < 0 ? rest.length : index, 0, { ...item, parent });
  return rest;
}

function LayoutEditor({ workspaceId }: { workspaceId: string }) {
  useMenuUpdates(workspaceId);
  const { composer } = usePreferences();
  const workspace = useWorkbenchStore((state) => state.workspaces.find((w) => w.id === workspaceId));
  const repository = useWorkbenchStore((state) => repositoryOf(state.workspaces, workspace));
  const target = { workspaceId, viewId: workspace?.activeViewId ?? "" };
  const providerId = harnessOf(target);
  const menus = services.promptMenus.resolve({ ...target, providerId });
  const [local, setLocal] = useState(false);
  const repo = local ? repository?.id : undefined;
  const override = repo ? composer.repositories?.[repo] : undefined;
  const layout = completeLayout(savedLayout(composer, repo), menus);
  const controls = resolveLayout(layout, menus);
  const definitions = new Map(workspaceInstructions(workspaceId).filter((entry) => !entry.disabled && !entry.replaced)
    .map((item) => [optionKey(item.option.id), item]));
  const registered = new Map(menus.map(({ menu }) => ["menu:" + menu.id, menu]));
  const [previous, setPrevious] = useState<{ layout?: ComposerLayout }>();
  const [inspect, setInspect] = useState<Inspector>();
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [selections, setSelections] = useState<PromptSelections>({});
  const [dragging, setDragging] = useState<string>();
  const [mark, setMark] = useState<string>();
  const { choose, dialog } = useChoiceDialog();
  const selected = inspect && "key" in inspect ? layout.find((item) => item.key === inspect.key) : undefined;
  const definition = selected && definitions.get(selected.key);
  const isPersona = definition?.option.id === PERSONA_OPTION;
  const fixed = definition && (isPersona || Object.hasOwn(registered.get(home)?.toggleDetails ?? {}, definition.option.id));
  const title = (item: ComposerItem) => definitions.get(item.key)?.option.label ?? registered.get(item.key)?.label ?? (item.label || "Menu");
  const children = (parent?: string) => layout.filter((item) => item.parent === parent &&
    (registered.has(item.key) || definitions.has(item.key) || item.key.startsWith("group:")));
  const save = (next?: ComposerLayout, undo = false) => {
    setPrevious(undo ? undefined : { layout: repo ? override : composer.layout });
    if (repo) {
      const repositories = { ...composer.repositories };
      if (next) repositories[repo] = next;
      else delete repositories[repo];
      updatePreferences({ composer: { ...composer, repositories } });
    } else updatePreferences({ composer: { ...composer, layout: next } });
    setSelections({});
  };
  const patch = (item: ComposerItem, changes: Partial<ComposerItem>) =>
    save(layout.map((entry) => entry === item ? { ...item, ...changes } : entry));
  const reset = async () => {
    const answer = await choose(repo ? "Use global layout?" : "Restore default layout?",
      "Your instructions and personas will stay in the library. This replaces the current arrangement and visibility settings.", ["Cancel", "Reset"]);
    if (answer === "Reset") { save(repo ? undefined : []); setInspect(undefined); }
  };
  const place = (key: string, destination: Destination) => {
    const next = move(layout, key, destination);
    if (next !== layout) save(next);
    if (destination.parent && !expanded.includes(destination.parent)) setExpanded([...expanded, destination.parent]);
    setInspect({ key });
  };
  const drag = (key: string) => ({
    draggable: true,
    onDragStart: (event: DragEvent) => {
      event.stopPropagation();
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData(mime, key);
      setDragging(key);
    },
  });
  const drop = (id: string, destination: Destination) => ({
    "data-drop": mark === id || undefined,
    onDragOver: (event: DragEvent) => {
      if (!dragging || (destination.parent && !isInstruction(dragging))) return;
      event.preventDefault();
      event.stopPropagation();
      setMark(id);
    },
    onDrop: (event: DragEvent) => {
      if (!dragging || event.dataTransfer.getData(mime) !== dragging || (destination.parent && !isInstruction(dragging))) return;
      event.preventDefault();
      event.stopPropagation();
      place(dragging, destination);
      setDragging(undefined);
      setMark(undefined);
    },
  });
  const handle = (key: string) => <span className="layout-grip" aria-hidden="true" {...drag(key)}>⠿</span>;
  const row = (item: ComposerItem, index: number, siblings: ComposerLayout): ReactNode => {
    const { key, parent } = item;
    const group = isGroup(key);
    const open = expanded.includes(key);
    const Icon = registered.get(key)?.icon ?? (item.icon && layoutIcons[item.icon]) ?? LayersIcon;
    return <div key={key}>
      <div className="layout-row" data-current={selected === item || undefined} {...drop("row" + key, { parent, before: key })}>
        {handle(key)}
        {group && <IconButton label={`${open ? "Collapse" : "Expand"} ${title(item)}`} aria-expanded={open}
          onPress={() => setExpanded(open ? expanded.filter((id) => id !== key) : [...expanded, key])}>
          {open ? <ChevronDownIcon /> : <ChevronRightIcon />}
        </IconButton>}
        <div className="layout-destination" {...(group ? drop("into" + key, { parent: key }) : {})}>
          <AriaButton className="layout-name" onPress={() => setInspect({ key })}>
            <Icon size={15} />{title(item)}{group && <small>{children(key).length}</small>}
          </AriaButton>
        </div>
        <IconButton label={`Move ${title(item)} up`} isDisabled={!index} onPress={() => place(key, { parent, before: siblings[index - 1].key })}><ArrowUpIcon size={14} /></IconButton>
        <IconButton label={`Move ${title(item)} down`} isDisabled={index === siblings.length - 1} onPress={() => place(key, { parent, before: siblings[index + 2]?.key })}><ArrowDownIcon size={14} /></IconButton>
        <Switch className="prompt-switch" aria-label={`Show ${title(item)}`} isSelected={!item.hidden} onChange={(visible) => patch(item, { hidden: !visible })}>
          <span className="switch-track" aria-hidden="true"><span className="switch-thumb" /></span>
        </Switch>
      </div>
      {open && group && <div className="layout-children" {...drop("end" + key, { parent: key })}>
        {children(key).map(row)}<small>Drop instructions here</small>
      </div>}
    </div>;
  };
  const preview = services.promptAssembler.assemble(draft, controlContributions(controls, selections, providerId)).content;
  const createMenu = () => {
    const key = "group:" + createId("menu");
    save([...layout, { key, label: "New menu" }]);
    setExpanded([...expanded, key]);
    setInspect({ key });
  };
  const matches = [...definitions].filter(([, entry]) => entry.option.label.toLowerCase().includes(query.toLowerCase()));
  const library = <>
    <h3>Elements</h3>
    <TextField aria-label="Search instructions" value={query} onChange={setQuery}><Input placeholder="Search instructions…" /></TextField>
    {!query && <>
      <h4>Create</h4>
      <Button onPress={createMenu}><PlusIcon size={14} />Dropdown menu</Button>
      {types.map(([create, label]) => <Button key={create} onPress={() => setInspect({ create })}><PlusIcon size={14} />{label}</Button>)}
    </>}
    <h4>Instructions</h4>
    {!matches.length && <p>No matching instructions.</p>}
    {matches.map(([key, { option }]) => {
      const item = layout.find((entry) => entry.key === key);
      const parent = layout.find((entry) => entry.key === item?.parent);
      return <div className="layout-library-item" key={key} {...drag(key)}>
        {handle(key)}
        <AriaButton className="layout-name" onPress={() => setInspect({ key })}>{option.label}<small>{parent ? title(parent) : "Toolbar"}</small></AriaButton>
        {parent && <IconButton label={`Pin ${option.label}`} onPress={() => place(key, {})}><PlusIcon size={14} /></IconButton>}
      </div>;
    })}
  </>;
  const inspector = () => {
    if (!inspect) return library;
    const create = "create" in inspect ? inspect.create : undefined;
    const editing = create || ("edit" in inspect && inspect.edit);
    if (!create && !selected) return library;
    return <>
      <div className="layout-heading"><h3>{selected ? title(selected) : types.find(([type]) => type === create)?.[1]}</h3>
        <IconButton label="Back to elements" onPress={() => setInspect(undefined)}><CloseIcon /></IconButton>
      </div>
      {editing ? <InstructionsManager key={selected?.key ?? create} workspaceId={workspaceId} inspector={{
        initial: { layer: definition?.layer ?? (repo ? "personal" : "global"), id: definition?.option.id }, preset: create,
        saved: (option) => {
          const key = optionKey(option.id);
          if (!selected) save([...layout, { key }]);
          else if (selected.key !== key) save(layout.map((entry) => entry === selected ? { ...entry, key } : entry));
          setSelections({});
          setInspect({ key });
        },
      }} /> : selected && <>
        {selected.key.startsWith("group:") && <>
          <TextField value={selected.label ?? ""} onChange={(label) => patch(selected, { label })}><Label>Menu name</Label><Input autoFocus /></TextField>
          <p>Drag instructions onto this menu in the toolbar outline. Empty menus appear once they have controls.</p>
          <Button onPress={() => {
            save(layout.filter((item) => item !== selected).map((item) => item.parent === selected.key ? { ...item, parent: home } : item));
            setInspect(undefined);
          }}>Remove menu and return items to Instructions</Button>
        </>}
        {(selected.key.startsWith("group:") || (definition && !selected.parent)) && <div className="layout-icons">
          {Object.entries(layoutIcons).map(([id, Icon]) => <IconButton key={id} label={id} aria-pressed={selected.icon === id}
            onPress={() => patch(selected, { icon: selected.icon === id ? undefined : id as ComposerItem["icon"] })}><Icon /></IconButton>)}
        </div>}
        {definition && <>
          <p>{definition.layer === "global" ? "Available everywhere" : definition.layer === "shared" ? "Shared in this checkout" : "Only yours in this repository"}</p>
          <h4>Location</h4>
          <Button aria-pressed={!selected.parent} onPress={() => { if (selected.parent) place(selected.key, {}); }}>Toolbar</Button>
          {children().filter((item) => isGroup(item.key)).map((group) => <Button key={group.key} aria-pressed={selected.parent === group.key}
            onPress={() => { if (selected.parent !== group.key) place(selected.key, { parent: group.key }); }}>{title(group)}</Button>)}
          {!fixed && definition.option.kind === "toggle" && <>
            <Switch className="prompt-option prompt-switch" isSelected={selected.defaultOn ?? definition.option.defaultOn}
              onChange={(defaultOn) => patch(selected, { defaultOn })}>On by default in this layout<span className="switch-track"><span className="switch-thumb" /></span></Switch>
            {selected.defaultOn !== undefined && <Button onPress={() => patch(selected, { defaultOn: undefined })}>Use instruction default</Button>}
          </>}
          {!fixed && <Button onPress={() => setInspect({ key: selected.key, edit: true })}>Edit instruction</Button>}
          {isPersona && <Button onPress={() => useSettingsDialog.setState({ composerTab: "personas" })}>Edit personas</Button>}
        </>}
        {registered.has(selected.key) && <p>{registered.get(selected.key)?.description}</p>}
      </>}
    </>;
  };
  return <>
    <div className="layout-heading layout-scope">
      <div className="segmented">
        {[false, true].map((value) => <AriaButton key={String(value)} className="segment" aria-pressed={local === value}
          isDisabled={value && !repository} onPress={() => { setLocal(value); setPrevious(undefined); setInspect(undefined); setSelections({}); }}>
          {value ? repository?.name ?? "Workspace" : "Global default"}
        </AriaButton>)}
      </div>
      <IconButton label="Undo layout change" isDisabled={!previous} onPress={() => { save(previous?.layout, true); setInspect(undefined); }}><UndoIcon /></IconButton>
      <Button className="link-button" isDisabled={local && !override} onPress={() => void reset()}>{local ? "Use global layout" : "Restore defaults"}</Button>
    </div>
    <div className="layout-editor" onDragEnd={() => { setDragging(undefined); setMark(undefined); }}>
      <div className="layout-stage">
        <p>{local ? override ? "Personal layout for this repository and its worktrees." : "Using the global layout. Your first change creates a personal copy for this repository." :
          "Applies to every workspace without a custom layout."}</p>
        <div className="layout-preview">
          <TextField aria-label="Preview draft" value={draft} onChange={setDraft}><TextArea placeholder="Try your prompt here…" /></TextField>
          <div className="layout-preview-bar" {...drop("toolbar", {})}>
            <PlusIcon size={16} /><span className="composer-toolbar-divider" />
            <ControlBar target={target} menus={controls} selections={selections} onChange={setSelections}
              wrap={({ key }, element) => <div className="layout-preview-control" {...drop("preview" + key, { before: key })}>
                {handle(key)}<div {...(isGroup(key) ? drop("inside" + key, { parent: key }) : {})}>{element}</div>
              </div>} />
            <ArrowUpIcon />
          </div>
        </div>
        <details className="layout-output"><summary>Prompt preview</summary><pre>{preview || "Type a draft or enable a control to see the result."}</pre></details>
        <h3>Toolbar</h3>
        <p>Drag to reorder, or drop an instruction on a menu to group it. Hidden controls add nothing to prompts.</p>
        <div className="layout-outline" {...drop("outline", {})}>{children().map(row)}</div>
      </div>
      <aside className="layout-library persona-form" aria-label="Composer elements">{inspector()}</aside>
    </div>
    {dialog}
  </>;
}
