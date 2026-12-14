import { execFile } from "node:child_process";
import { readdir, readlink } from "node:fs/promises";
import { executablePath } from "./executables";

/** The files each of these processes has open, by pid; undefined when that can't be told. */
export async function openFiles(pids: number[]): Promise<Map<number, string[]> | undefined> {
  if (!pids.length || process.platform === "win32") return undefined;
  const found = new Map<number, string[]>();
  if (process.platform === "linux") {
    await Promise.all(pids.map(async (pid) => {
      try {
        const folder = `/proc/${pid}/fd`;
        const links = await Promise.all((await readdir(folder)).map((fd) => readlink(`${folder}/${fd}`).catch(() => "")));
        found.set(pid, links.filter((link) => link.startsWith("/")));
      } catch { /* gone, or not ours */ }
    }));
    return found.size ? found : undefined;
  }
  const output = await new Promise<string>((resolve) => {
    // It exits with 1 when any of the pids is gone; what it printed about the others still counts.
    execFile(executablePath("lsof") ?? "/usr/sbin/lsof", ["-nPw", "-a", "-p", pids.join(","), "-Fn"], { timeout: 5000, maxBuffer: 16 * 1024 * 1024 }, (_error, stdout) => resolve(stdout));
  });
  let current: string[] | undefined;
  for (const line of output.split("\n")) {
    if (line.startsWith("p")) found.set(Number(line.slice(1)), current = []);
    else if (line.startsWith("n/")) current?.push(line.slice(1));
  }
  return found.size ? found : undefined;
}
