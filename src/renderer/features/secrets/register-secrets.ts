import { defineExtension } from "@dimsum/sdk";
import { LockIcon } from "../../ui/icons";
import { SECRETS_SECTION } from "./secret-requests";
import { SecretsSettings } from "./SecretsSettings";

/**
 * Secrets: the Settings section where a repository's secrets are set, replaced, imported or deleted. The values live
 * in the main process (`src/main/secrets/`), which puts them into the tasks that list them; no window reads one.
 */
export const secrets = defineExtension({
  name: "Secrets",
  description: "API keys and other secrets for a repository's tasks, stored encrypted and never shown again.",
  activate(ctx) {
    ctx.settings.register({
      id: SECRETS_SECTION, label: "Secrets", order: 35, icon: LockIcon, component: SecretsSettings,
      description: "API keys and other secrets the workspace's tasks use. Shared by the repository's worktrees.",
    });
  },
});
