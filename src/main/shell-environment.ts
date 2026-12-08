import { execFileSync } from "node:child_process";

const MARKER = "__WORKBENCH_PATH__";

/**
 * Variables a terminal app sets to name itself and its window. An app started from a terminal
 * (`open DimSum.app`, `npm run dev`) inherits them, and every shell and agent CLI it starts would
 * then believe it runs inside that terminal: a CLI that scripts Terminal.app through AppleScript
 * relaunches it after the person quits it, and the shell's session restore writes into that window's history.
 */
const LAUNCHING_TERMINAL_VARIABLES = [
  "TERM_PROGRAM", "TERM_PROGRAM_VERSION", "TERM_SESSION_ID", "SHELL_SESSION_ID",
  "ITERM_SESSION_ID", "ITERM_PROFILE", "LC_TERMINAL", "LC_TERMINAL_VERSION",
  "KITTY_WINDOW_ID", "KITTY_PID", "WEZTERM_PANE", "WEZTERM_EXECUTABLE", "ALACRITTY_WINDOW_ID", "ALACRITTY_SOCKET",
  "GHOSTTY_RESOURCES_DIR", "VTE_VERSION", "WT_SESSION", "WT_PROFILE_ID",
];

/** Forget the terminal this app was started from, so nothing it starts claims to run in it. */
export function forgetLaunchingTerminal(): void {
  for (const name of LAUNCHING_TERMINAL_VARIABLES) delete process.env[name];
}

/**
 * Apps opened from Finder or the Dock inherit a minimal PATH, so CLIs installed through
 * Homebrew, npm, or version managers (and the `node` they run on) would not be found.
 * Adopt the PATH the user's login shell would have.
 */
export function adoptLoginShellPath(): void {
  if (process.platform === "win32") return;
  const shell = process.env.SHELL || "/bin/zsh";
  try {
    const output = execFileSync(shell, ["-ilc", `printf '${MARKER}%s${MARKER}' "$PATH"`], {
      encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"],
    });
    const path = output.split(MARKER)[1];
    if (path) process.env.PATH = [...new Set([...path.split(":"), ...(process.env.PATH ?? "").split(":")].filter(Boolean))].join(":");
  } catch (error) {
    console.warn("Could not read the login shell PATH", String(error));
  }
}
