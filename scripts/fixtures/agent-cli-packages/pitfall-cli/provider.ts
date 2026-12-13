import { defineProviderLogic, lastLine, type Screen, type ScreenAnswer } from "@dimsum/sdk/agent-provider";

// Deliberately wrong, for QA: it never looks whether the CLI asks something. DimSum's own rules have to notice.
function detect(screen: Screen): ScreenAnswer {
  if (screen.lines.join("").includes("make the logic throw")) throw new Error("It can't read this screen.");
  if (screen.lines.join("").includes("make the logic hang")) [].includes.call({ length: 2 ** 53 - 1 }, 1 as never);
  if (/esc to interrupt/.test(lastLine(screen))) return { activity: "working", input: "empty", rule: "working", reason: "Working." };
  return { activity: "ready", input: screen.pasted === undefined ? "empty" : "draft", rule: "always", reason: `Ready${String.fromCharCode(0x202e)} for\na prompt.` };
}

const mode = (screen: Screen): string => /mode: (.+)$/.exec(lastLine(screen).trim())?.[1] ?? "unknown";

export default defineProviderLogic({ detect, mode });
