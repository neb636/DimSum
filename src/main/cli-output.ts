import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { killBackgroundProcess } from "./processes";

const READ_TIMEOUT_MS = 20_000;
const MAX_OUTPUT_CHARS = 8 * 1024 * 1024;

/**
 * What a CLI prints when it is asked something in the background, such as its models or its version. It runs in a
 * neutral folder, so no project's configuration is involved. Output is kept until the CLI has answered.
 */
export function readCliOutput(program: string, request: { args: string[]; input?: string; ready?: (stdout: string) => boolean }): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, request.args, { cwd: tmpdir(), detached: true, stdio: ["pipe", "pipe", "ignore"] });
    let stdout = "";
    const finish = (failure?: Error) => {
      clearTimeout(timer);
      killBackgroundProcess(child);
      if (failure) reject(failure); else resolve(stdout);
    };
    const timer = setTimeout(() => finish(new Error("Timed out.")), READ_TIMEOUT_MS);
    child.on("error", finish);
    child.on("close", (code) => finish(code === 0 ? undefined : new Error(`Exited with code ${code}.`)));
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      if (stdout.length > MAX_OUTPUT_CHARS) finish(new Error("Too much output."));
      else if (request.ready?.(stdout)) finish();
    });
    // A CLI that exits before reading its input is reported through "close".
    child.stdin.on("error", () => undefined);
    if (request.input) child.stdin.write(request.input); else child.stdin.end();
  });
}
