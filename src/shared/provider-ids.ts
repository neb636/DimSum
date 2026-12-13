/** The window's own terminal: a session provider that isn't an agent, and that no agent provider may be called. */
export const TERMINAL_PROVIDER_ID = "terminal.local";
/** Ids no extension may take, besides those of the built-in agent providers. */
export const RESERVED_PROVIDER_IDS: readonly string[] = [TERMINAL_PROVIDER_ID];
