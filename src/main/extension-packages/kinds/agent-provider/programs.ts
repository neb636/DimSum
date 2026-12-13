import { lstatSync, readlinkSync, realpathSync } from "node:fs";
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
  const places = placesOf(found);
  for (const place of places) {
    if ([dimsumHome(), path.join(os.homedir(), APP_DIR)].some((folder) => within(place, real(folder)))) return refuse(`is inside ${APP_DIR}, where agents write extensions.`);
    if (temporaryFolders().some((folder) => within(place, folder) || within(place, real(folder)))) return refuse("is in a temporary folder.");
    const workspace = workspaces.find((folder) => within(place, path.resolve(folder)) || within(place, real(folder)));
    if (workspace) return refuse(`is inside the workspace ${workspace}, where agents can change it.`);
  }
  const loose = process.platform === "win32" ? undefined : places.find(othersCanChange);
  return loose ? refuse(`can be changed by other users of this computer, at ${loose}.`) : { path: found };
}

/**
 * Every folder, link and file that decides which program `file` is, from the root down: whoever can change one of them
 * can put another program there.
 */
function placesOf(file: string): string[] {
  const { root } = path.parse(file);
  const rest = file.slice(root.length).split(path.sep).filter(Boolean);
  const places = new Set([file, root]);
  let current = root;
  // A link's target may be a link again. More steps than any real path has is a circle, and can't be judged.
  for (let steps = 0; rest.length; steps++) {
    if (steps > 1_000) throw new Error(`${file} can't be followed.`);
    const part = rest.shift()!;
    if (part === ".") continue;
    if (part === "..") { current = path.dirname(current); continue; }
    const next = path.join(current, part);
    places.add(next);
    if (!lstatSync(next).isSymbolicLink()) { current = next; continue; }
    const target = readlinkSync(next);
    if (path.isAbsolute(target)) current = path.parse(target).root;
    rest.unshift(...target.slice(path.isAbsolute(target) ? current.length : 0).split(path.sep).filter(Boolean));
  }
  return [...places];
}

/** Whether another account could change or replace what is at `place`. One that can't be looked at counts as such. */
function othersCanChange(place: string): boolean {
  const me = process.getuid?.();
  let stat;
  try { stat = lstatSync(place); } catch { return true; }
  if (stat.uid !== 0 && stat.uid !== me) return true;
  // The permissions of a link mean nothing. In a folder with the sticky bit, each may replace only their own files.
  if (stat.isSymbolicLink() || (stat.isDirectory() && (stat.mode & 0o1000) !== 0)) return false;
  return (stat.mode & 0o002) !== 0 || ((stat.mode & 0o020) !== 0 && !ownGroup(stat.gid));
}

/**
 * A group that gives nobody else a say: root's, macOS's administrators, who can become root anyway and own Homebrew's
 * folders, and the group of one's own that many Linux systems give each account.
 */
function ownGroup(gid: number): boolean {
  return gid === 0 || (process.platform === "darwin" ? gid === 80 : gid === process.getgid?.() && gid === process.getuid?.());
}
