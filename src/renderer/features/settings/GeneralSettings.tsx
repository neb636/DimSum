import { useState } from "react";
import { Button } from "../../ui/controls";
import { Button as AriaButton, Label, ListBox, ListBoxItem, Popover, Select, SelectValue, Switch, ToggleButton, ToggleButtonGroup } from "react-aria-components";
import { services } from "../../core/services";
import { useContributions } from "../../core/registry";
import { useWorkbenchStore } from "../../state/workbench-store";
import { updatePreferences, usePreferences } from "../../state/preferences";
import { ActivityIcon, ChevronDownIcon, LockIcon, PullRequestIcon, SparkIcon } from "../../ui/icons";
import { SettingsCard, SettingsRow } from "./settings-ui";
import { relistWorkspaceExtensions } from "../../extensions/workspace-extensions";
import { useDefaultCli } from "./default-cli";
import type { AgentProviderInfo } from "../../../shared/models";

function CliSelect({ label, agents, selected, onChange, allowNone }: {
  label: string;
  agents: AgentProviderInfo[];
  selected?: string;
  onChange: (id: string | undefined) => void;
  allowNone?: boolean;
}) {
  const options = agents.map((agent) => ({ ...agent, key: `cli:${agent.id}` }));
  const none = { key: "none", id: undefined, label: "None", available: true };
  return <Select className="settings-select" placeholder={selected ? "Unavailable CLI" : "No CLI installed"}
    selectedKey={selected ? `cli:${selected}` : allowNone ? none.key : null}
    onSelectionChange={(key) => { if (key !== null) onChange(options.find((option) => option.key === key)?.id); }}>
    <Label className="visually-hidden">{label}</Label>
    <AriaButton className="select-trigger"><SelectValue /><ChevronDownIcon size={14} /></AriaButton>
    <Popover className="wb-popover">
      <ListBox items={allowNone ? [none, ...options] : options}>
        {(option) => <ListBoxItem id={option.key} textValue={option.label} isDisabled={!option.available}>
          <div><span>{option.label}</span>{!option.available && <small>Not installed</small>}</div>
        </ListBoxItem>}
      </ListBox>
    </Popover>
  </Select>;
}

export function GeneralSettings() {
  useContributions();
  const [storageNotice, setStorageNotice] = useState("");
  const { agents, current } = useDefaultCli();
  const { automaticallyNameSessions, fallbackAgentProviderId, sessionDisplay, showPullRequests } = usePreferences();
  const setDefaultAgentProvider = useWorkbenchStore((state) => state.setDefaultAgentProvider);
  // Settings are app-wide; a workspace extension's section shows while its workspace is the active one.
  const activeWorkspaceId = useWorkbenchStore((state) => state.activeWorkspaceId ?? state.workspaces[0]?.id);
  return <div className="settings-stack general-settings">
    <SettingsCard title="Built-in AI" description="Runs built-in AI actions, such as writing commit messages. Agent sessions are chosen when you start them." icon={<SparkIcon size={16} />}>
      <SettingsRow label="Default CLI">
        <CliSelect label="Default CLI" agents={agents} selected={current?.id} onChange={(id) => { if (id) setDefaultAgentProvider(id); }} />
      </SettingsRow>
      <SettingsRow label="Fallback CLI" help="Receives the same request if the Default CLI fails, for example when you hit a plan limit.">
        <CliSelect label="Fallback CLI" agents={agents.filter((agent) => agent.id !== current?.id)}
          selected={fallbackAgentProviderId === current?.id ? undefined : fallbackAgentProviderId}
          onChange={(id) => updatePreferences({ fallbackAgentProviderId: id })} allowNone />
      </SettingsRow>
      <Switch className="settings-switch-row" isSelected={automaticallyNameSessions} onChange={(enabled) => updatePreferences({ automaticallyNameSessions: enabled })}>
        <span className="settings-row-copy">
          <span className="settings-row-label">Automatically name sessions</span>
          <span className="settings-row-help">Uses text from the first prompt. Built-in AI may use a different CLI from the session harness.</span>
        </span>
        <span className="switch-track" aria-hidden="true"><span className="switch-thumb" /></span>
      </Switch>
    </SettingsCard>
    <SettingsCard title="Agent sessions" description="What the workbench does around the agent sessions you start." icon={<ActivityIcon size={16} />}>
      <SettingsRow label="Show sessions as" help="Overview is a readable digest of the session. Terminal is the CLI itself. Switch any session with the control above it.">
        <ToggleButtonGroup aria-label="Show sessions as" className="segmented" selectionMode="single" disallowEmptySelection selectedKeys={[sessionDisplay]}
          onSelectionChange={(keys) => { const key = [...keys][0]; if (key) updatePreferences({ sessionDisplay: key === "terminal" ? "terminal" : "overview" }); }}>
          <ToggleButton id="overview" className="segment">Overview</ToggleButton>
          <ToggleButton id="terminal" className="segment">Terminal</ToggleButton>
        </ToggleButtonGroup>
      </SettingsRow>
    </SettingsCard>
    <SettingsCard title="Pull requests" description="Finds each checkout's pull request with the GitHub CLI (gh) and its sign-in, and names worktrees in the sidebar after it." icon={<PullRequestIcon size={16} />}>
      <Switch className="settings-switch-row" isSelected={showPullRequests} onChange={(enabled) => updatePreferences({ showPullRequests: enabled })}>
        <span className="settings-row-copy">
          <span className="settings-row-label">Show pull requests</span>
          <span className="settings-row-help">Asks GitHub about checkouts shown in the sidebar when they appear, when DimSum is focused, and after a push.</span>
        </span>
        <span className="switch-track" aria-hidden="true"><span className="switch-thumb" /></span>
      </Switch>
    </SettingsCard>
    <SettingsCard title="Storage and trust" description="DimSum stores drafts and attachment copies on this computer. Attachments remain available to saved conversations while their view exists. CLI conversation storage is managed by the CLI." icon={<LockIcon size={16} />}>
      <SettingsRow label="Attachments" help="Frees the space used by views you have closed.">
      <Button onPress={() => { void window.workbench.app.storageMaintenance(true).then((bytes) => setStorageNotice(`${Math.ceil(bytes / 1024 / 1024)} MB of attachments retained for open views.`)).catch(() => setStorageNotice("Could not clean attachment storage.")); }}>Remove attachments for closed views</Button>
      </SettingsRow>
      <SettingsRow label="Execution trust" help="Each workspace asks again before running its own extensions.">
      <Button onPress={() => { void window.workbench.app.revokeExecutionTrust().then(() => relistWorkspaceExtensions()).then(() => setStorageNotice("Workspace execution trust cleared. Workspace extensions stopped; running sessions keep their native permissions.")).catch(() => setStorageNotice("Could not clear execution trust.")); }}>Reset workspace execution trust</Button>
      </SettingsRow>
      {storageNotice && <p role="status" className="settings-notice">{storageNotice}</p>}
    </SettingsCard>
    {services.widgets.forSlot("settings.general", activeWorkspaceId).map(({ id, component: Section }) => <section key={id} className="settings-card settings-card-widget"><Section workspaceId={activeWorkspaceId} /></section>)}
  </div>;
}
