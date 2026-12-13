// The SDK's types, the agent guide and the agent reference, shipped with the app so a workspace's `.dimsum/` can be scaffolded from the
// version that will run it.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { build } from "esbuild";

const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
rmSync("dist-electron/sdk", { recursive: true, force: true });
execFileSync(process.execPath, [tsc, "-p", "tsconfig.sdk.json"], { stdio: "inherit" });
mkdirSync("dist-electron/sdk", { recursive: true });
copyFileSync("src/sdk/GUIDE.md", "dist-electron/sdk/GUIDE.md");
// The page bridge's client, for a page an extension shows: beside the guide, and in the types a workspace's
// `.dimsum/.sdk/` is scaffolded from, so an agent can copy it into the page's own source.
copyFileSync("src/page-bridge/page-bridge.ts", "dist-electron/sdk/page-bridge.ts");
copyFileSync("src/page-bridge/page-bridge.ts", "dist-electron/sdk/types/page-bridge.ts");
// The reference every agent session DimSum starts is pointed at (see src/main/agent-briefing.ts).
mkdirSync("dist-electron/sdk/reference", { recursive: true });
for (const file of readdirSync("src/agent-reference").filter((name) => name.endsWith(".md"))) {
  copyFileSync(`src/agent-reference/${file}`, `dist-electron/sdk/reference/${file}`);
}
// What an agent CLI package's logic imports, as one module: main bundles it into each (src/main/extension-packages/kinds/agent-provider).
// Beside main's own code, so it is sealed in the packaged app's archive like the rest.
await build({ entryPoints: ["src/sdk/agent-provider.ts"], outfile: "dist-electron/main/extension-packages/kinds/agent-provider/sdk.js", bundle: true, format: "esm", platform: "neutral", target: "es2022" });
