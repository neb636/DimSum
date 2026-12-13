import { realpathSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { APP_DIR, APP_NAME } from "../../../../shared/app-identity";
import { dimsumHome } from "../../../dimsum-home";
import { executablePath } from "../../../executables";
import { isInside } from "../../../workspace-files";

/**
 * P5: programs whose job is to run or fetch something else. With one of these, the arguments would say what runs, and
 * the approval would say nothing.
 */
const CARRIERS = new Set([
  // Shells.
  "sh bash zsh fish dash ksh mksh csh tcsh ash nu elvish xonsh rc pwsh powershell cmd busybox toybox",
  // Languages.
  "node nodejs deno bun python pythonw pypy ipython ruby irb perl raku php lua luajit tclsh wish expect r rscript julia java jshell kotlin scala groovy go swift dotnet mono erl elixir iex ghc ghci runghc ocaml guile racket clojure clj sbcl awk gawk mawk nawk sed gsed bc osascript",
  // Package runners and build tools.
  "npx npm pnpm pnpx yarn corepack bunx uv uvx pipx pip poetry pdm hatch conda mamba micromamba pixi rye gem bundle bundler composer brew port apt apt-get dnf yum pacman zypper apk nix nix-shell nix-env guix cargo make gmake cmake ninja just task rake gradle mvn ant bazel docker podman nerdctl kubectl vagrant mise asdf volta fnm nvm rbenv pyenv direnv",
  // Starters, schedulers and wrappers.
  "env sudo doas su runuser chroot open xdg-open start automator shortcuts xargs find fd parallel time timeout gtimeout nohup nice ionice setsid stdbuf script screen tmux zellij watch entr caffeinate arch command exec eval launchctl systemctl systemd-run at batch cron crontab strace dtruss ltrace lldb gdb rlwrap ld",
  // Networks, and tools that run others.
  "ssh scp sftp mosh telnet nc ncat netcat socat curl wget aria2c http xh rsync git gh hg svn vi vim nvim emacs nano ed ex less more man",
].join(" ").split(" "));

const bare = (name: string) => name.toLowerCase().replace(/\.(?:exe|cmd|bat|com|ps1)$/, "");
/** `python3.12` and `bash-5` are still what they are. */
const unversioned = (name: string) => name.replace(/[-_.]?v?\d[\d._-]*$/, "");

/** What is wrong with the name of a program, wherever it is. `builtin` are the commands of the harnesses DimSum ships. */
export function commandProblem(command: string, builtin: readonly string[]): string | undefined {
  const names = [bare(command), unversioned(bare(command))];
  if (names.some((name) => CARRIERS.has(name))) return `${command} runs or fetches other programs, so an extension can't use it.`;
  if (names.some((name) => builtin.includes(name))) return `${command} is a harness ${APP_NAME} already has.`;
  return undefined;
}

/** Folders anything on the computer writes to. */
function temporaryFolders(): string[] {
  return [os.tmpdir(), "/tmp", "/var/tmp", "/private/tmp", "/private/var/tmp", "/private/var/folders", "/var/folders", "/dev/shm", ...["TMPDIR", "TEMP", "TMP"].map((name) => process.env[name] ?? "")].filter(path.isAbsolute);
}
const real = (file: string) => { try { return realpathSync.native(file); } catch { return path.resolve(file); } };
const within = (file: string, folder: string) => file === folder || isInside(file, folder);

export type LocatedProgram = { path: string; problem?: undefined } | { path?: undefined; problem?: string };

/**
 * The program a command names now, found as DimSum finds the built-in CLIs, or why the one that is there must not run.
 * Neither is set when there is none. The path is the one it was found at: a link there may point to another file after
 * the CLI updates itself, and that file is judged again every time.
 */
export function locateProgram(command: string, { builtin, workspaces }: { builtin: readonly { command: string; program: string }[]; workspaces: readonly string[] }): LocatedProgram {
  const found = executablePath(command);
  if (!found) return {};
  const file = real(found);
  const refuse = (why: string): LocatedProgram => ({ problem: `${found}${file === found ? "" : ` (a link to ${file})`} ${why}` });
  const named = commandProblem(path.basename(file), builtin.map((item) => item.command));
  if (named) return refuse(`can't be used: ${named}`);
  if (builtin.some(({ program }) => { const other = executablePath(program); return other && real(other) === file; })) return refuse(`is a harness ${APP_NAME} already has.`);
  for (const place of new Set([found, path.join(real(path.dirname(found)), path.basename(found)), file])) {
    if ([dimsumHome(), path.join(os.homedir(), APP_DIR)].some((folder) => within(place, real(folder)))) return refuse(`is inside ${APP_DIR}, where agents write extensions.`);
    if (temporaryFolders().some((folder) => within(place, folder) || within(place, real(folder)))) return refuse("is in a temporary folder.");
    const workspace = workspaces.find((folder) => within(place, path.resolve(folder)) || within(place, real(folder)));
    if (workspace) return refuse(`is inside the workspace ${workspace}, where agents can change it.`);
  }
  const loose = process.platform === "win32" ? undefined : writableByOthers(file) ?? writableByOthers(real(path.dirname(found)));
  return loose ? refuse(`can be changed by other users of this computer, at ${loose}.`) : { path: found };
}

/** The first part of `file`'s path, itself included, that another account could change or replace. */
function writableByOthers(file: string): string | undefined {
  const me = process.getuid?.();
  for (let part = file, program = true; ; part = path.dirname(part), program = false) {
    let stat;
    try { stat = statSync(part); } catch { return part; }
    if (program && stat.isFile() && ((stat.mode & 0o022) !== 0 || (stat.uid !== 0 && stat.uid !== me))) return part;
    // A folder for everyone is safe only with the sticky bit, where each may remove only their own files.
    if (stat.isDirectory() && (stat.mode & 0o1002) === 0o002) return part;
    if (part === path.dirname(part)) return undefined;
  }
}
