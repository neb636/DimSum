import { create } from "zustand";
import { openSettings } from "../settings/settings-dialog";

export const SECRETS_SECTION = "secrets";

/** A request to type in a secret (from an extension's `ctx.secrets.set`), answered by Settings ▸ Secrets. */
export interface SecretRequest {
  root: string;
  name: string;
  resolve: (saved: boolean) => void;
}

export const useSecretRequest = create<{ request?: SecretRequest }>(() => ({}));

/**
 * Opens Settings ▸ Secrets with the app's masked field for `name`. Resolves whether a value was saved. The value goes
 * straight from that field to the main process; whoever asked never sees it.
 */
export function requestSecret(root: string, name: string): Promise<boolean> {
  useSecretRequest.getState().request?.resolve(false);
  return new Promise((resolve) => {
    useSecretRequest.setState({ request: { root, name, resolve } });
    openSettings(SECRETS_SECTION);
  });
}

/** Answers the open request, if any. */
export function answerSecretRequest(saved: boolean): void {
  const { request } = useSecretRequest.getState();
  useSecretRequest.setState({ request: undefined });
  request?.resolve(saved);
}
