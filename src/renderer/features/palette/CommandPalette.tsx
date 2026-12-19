import { useState, type ReactNode } from "react";
import { Autocomplete, Button as AriaButton, Dialog, FieldError, Input, Label, ListBox, ListBoxItem, Modal, ModalOverlay, SearchField, Text, TextField, type Selection } from "react-aria-components";
import type { PromptPickItem } from "@dimsum/sdk";
import { formatKey } from "../../../shared/keybindings";
import { errorMessage } from "../../core/errors";
import { isMac, shortcutLabel, useKeymap, usePendingKeys } from "../../core/keymap";
import { showNotification } from "../../core/notifications";
import { runPersonCommand } from "../../core/person-commands";
import { answerPrompt, usePrompts, type PromptRequest } from "../../core/prompts";
import { useContributions } from "../../core/registry";
import { services } from "../../core/services";
import { useWorkbenchStore } from "../../state/workbench-store";
import { CheckIcon, SearchIcon } from "../../ui/icons";
import { matchScore, noteCommandRun, recentCommands, usePalette } from "./palette-store";

/** The box the palette and the app's questions share: over the workbench, near the top, dismissed with Escape or a click outside. */
function Box({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  return <ModalOverlay className="wb-modal-overlay quick-open-overlay" isOpen isDismissable onOpenChange={(open) => { if (!open) onClose(); }}>
    <Modal className="wb-modal quick-open command-palette">
      <Dialog aria-label={label} className="wb-dialog">{children}</Dialog>
    </Modal>
  </ModalOverlay>;
}

/** Every command with a title, in the workspace on screen: type to narrow, Enter to run. */
function Commands({ workspaceId }: { workspaceId?: string }) {
  useContributions();
  const keymap = useKeymap();
  const [query, setQuery] = useState("");
  const close = () => usePalette.setState({ open: false });
  const recent = recentCommands();
  const text = query.trim();
  const items = services.commands.personCommands(workspaceId).filter((command) => command.listed).flatMap((command) => {
    const label = command.category ? `${command.category}: ${command.title}` : command.title;
    const used = recent.indexOf(command.id);
    // Before anything is typed, the commands run lately lead; after that, the best match does.
    const score = text ? matchScore(text, label, `${command.id} ${command.keywords.join(" ")} ${command.description ?? ""}`) : used >= 0 ? recent.length - used : 0;
    return score === undefined ? [] : [{ ...command, label, score, shortcut: shortcutLabel(keymap, command.id), recent: !text && used >= 0 }];
  }).sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));
  const run = (id: string) => {
    close();
    noteCommandRun(id);
    const title = items.find((item) => item.id === id)?.title ?? id;
    void runPersonCommand(id, undefined, workspaceId).catch((error: unknown) => showNotification({ title: `${title} didn't run`, body: errorMessage(error), tone: "error" }));
  };
  return <Box label="Command palette" onClose={close}>
    <Autocomplete inputValue={query} onInputChange={setQuery}>
      <SearchField aria-label="Command" className="panel-search quick-open-search" autoFocus>
        <SearchIcon size={14} /><Input placeholder="Run a command…" />
      </SearchField>
      <ListBox aria-label="Commands" className="quick-open-list" items={items} onAction={(key) => run(String(key))}
        renderEmptyState={() => <p className="panel-empty">No command matches “{query}”.</p>}>
        {(item) => <ListBoxItem id={item.id} textValue={item.label} className="quick-open-item palette-item">
          <span className="palette-item-text">
            <span className="palette-item-title">{item.category && <span className="palette-item-category">{item.category}</span>}{item.title}</span>
            {item.description && <small>{item.description}</small>}
          </span>
          {item.recent && <small className="palette-item-note">recently used</small>}
          {item.shortcut && <kbd className="palette-key">{item.shortcut}</kbd>}
        </ListBoxItem>}
      </ListBox>
    </Autocomplete>
  </Box>;
}

function InputPrompt({ request }: { request: Extract<PromptRequest, { kind: "input" }> }) {
  const { options } = request;
  const [value, setValue] = useState(options.value ?? "");
  const [tried, setTried] = useState(false);
  const problem = options.validate?.(value);
  const accept = () => { if (problem) setTried(true); else answerPrompt(request.id, value); };
  return <Box label={options.title} onClose={() => answerPrompt(request.id, undefined)}>
    <form className="prompt-form" onSubmit={(event) => { event.preventDefault(); accept(); }}>
      <TextField autoFocus value={value} onChange={setValue} isInvalid={tried && Boolean(problem)} className="prompt-field">
        <Label className="prompt-title">{options.title}</Label>
        <Input className="prompt-input" placeholder={options.placeholder} onFocus={(event) => event.currentTarget.select()} />
        {options.description && <Text slot="description" className="prompt-description">{options.description}</Text>}
        <FieldError className="prompt-error">{problem}</FieldError>
      </TextField>
      <p className="prompt-hint"><kbd>↩</kbd> accept <kbd>esc</kbd> cancel</p>
    </form>
  </Box>;
}

/** The id of the row that offers what the person typed. */
const OTHER = "\u0000other";

function PickPrompt({ request }: { request: Extract<PromptRequest, { kind: "pick" }> }) {
  const { options } = request;
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  /** Choices the person typed in themselves (`allowOther`), kept so several can be chosen. */
  const [typed, setTyped] = useState<PromptPickItem[]>([]);
  const all = [...options.items, ...typed];
  const text = query.trim();
  const matches = all.flatMap((item) => {
    const score = text ? matchScore(text, item.title, `${item.subtitle ?? ""} ${item.detail ?? ""} ${item.keywords?.join(" ") ?? ""}`) : 0;
    return score === undefined ? [] : [{ item, score }];
  }).sort((a, b) => b.score - a.score).map(({ item }) => item);
  const offerTyped = options.allowOther && text && !all.some((item) => item.title.toLowerCase() === text.toLowerCase());
  const rows = offerTyped ? [...matches, { id: OTHER, title: `Use “${text}”` }] : matches;
  const answer = (ids: string[]) => answerPrompt(request.id, ids.map((id) => id === OTHER ? { id: text, title: text } : all.find((item) => item.id === id)).filter((item): item is PromptPickItem => Boolean(item)));
  const change = (keys: Selection) => {
    const next = new Set(keys === "all" ? rows.map((row) => row.id) : [...keys].map(String));
    if (next.delete(OTHER)) { setTyped((items) => [...items, { id: text, title: text }]); next.add(text); setQuery(""); }
    setSelected(next);
  };
  return <Box label={options.title} onClose={() => answerPrompt(request.id, undefined)}>
    <div className="prompt-pick" onKeyDown={(event) => { if (options.multiple && event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); answer([...selected]); } }}>
      <p className="prompt-title">{options.title}</p>
      <Autocomplete inputValue={query} onInputChange={setQuery}>
        <SearchField aria-label={options.title} className="panel-search quick-open-search" autoFocus>
          <SearchIcon size={14} /><Input placeholder={options.placeholder ?? (options.allowOther ? "Choose, or type your own…" : "Type to narrow…")} />
        </SearchField>
        <ListBox aria-label={options.title} className="quick-open-list" items={rows} dependencies={[selected]}
          {...(options.multiple ? { selectionMode: "multiple" as const, selectedKeys: selected, onSelectionChange: change } : { onAction: (key) => answer([String(key)]) })}
          renderEmptyState={() => <p className="panel-empty">{all.length ? `Nothing matches “${query}”.` : "There is nothing to choose from."}</p>}>
          {(item) => <ListBoxItem id={item.id} textValue={item.title} className="quick-open-item palette-item">
            {({ isSelected }) => <>
              {options.multiple && <span className="prompt-check" aria-hidden="true">{isSelected && <CheckIcon size={12} />}</span>}
              {"icon" in item && item.icon ? <span className="prompt-item-icon">{item.icon}</span> : null}
              <span className="palette-item-text">
                <span className="palette-item-title">{item.title}{"subtitle" in item && item.subtitle ? <small>{item.subtitle}</small> : null}</span>
                {"detail" in item && item.detail ? <small>{item.detail}</small> : null}
              </span>
            </>}
          </ListBoxItem>}
        </ListBox>
      </Autocomplete>
      {options.multiple && <div className="prompt-footer">
        <span>{selected.size} chosen</span>
        <AriaButton className="wb-button primary-button" onPress={() => answer([...selected])}>Done</AriaButton>
      </div>}
    </div>
  </Box>;
}

/**
 * The command palette, and the questions the app asks in the same place (`ctx.prompts`). A question comes first: it
 * is usually a command from the palette asking for what it needs.
 */
export function CommandPalette() {
  const open = usePalette((state) => state.open);
  const request = usePrompts((state) => state.queue[0]);
  const workspaceId = useWorkbenchStore((state) => state.activeWorkspaceId ?? state.workspaces[0]?.id);
  if (request?.kind === "input") return <InputPrompt key={request.id} request={request} />;
  if (request?.kind === "pick") return <PickPrompt key={request.id} request={request} />;
  return open ? <Commands workspaceId={workspaceId} /> : null;
}

/** In the status bar while a key sequence is half typed: what was pressed, and that the app waits for the rest. */
export function PendingKeys() {
  const keys = usePendingKeys((state) => state.keys);
  if (!keys) return null;
  return <span className="status-item pending-keys" role="status"><kbd>{formatKey(keys.join(" "), isMac())}</kbd> then…</span>;
}
