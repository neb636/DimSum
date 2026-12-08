import type { SettingsSectionDefinition } from "@dimsum/sdk";
import { Registry } from "./registry";

export type { SettingsSectionDefinition } from "@dimsum/sdk";

export class SettingsSectionRegistry extends Registry<SettingsSectionDefinition> {
  ordered(workspaceId?: string): SettingsSectionDefinition[] {
    return this.list(workspaceId).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  }
}
