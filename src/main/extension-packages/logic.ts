import type { Plugin } from "esbuild";
import type { PackageFinding } from "../../shared/extension-packages";
import { loadEsbuild } from "../extensions/bundler";
import type { PackageSnapshot } from "./snapshot";

/**
 * Bundles a package's logic into one script for the sandbox (the first half of P7). It is built from the snapshot in
 * memory: esbuild resolves nothing on disk, so nothing outside the package, its settings files included, has a say.
 */
export async function bundleLogic(snapshot: PackageSnapshot, entry: string, modules: Readonly<Record<string, string>> = {}): Promise<{ code: string } | { code?: undefined; findings: PackageFinding[] }> {
  const { build } = await loadEsbuild();
  const contained: Plugin = {
    name: "dimsum-package",
    setup(setup) {
      setup.onResolve({ filter: /.*/ }, (args) => {
        const refuse = (text: string) => ({ errors: [{ text }] });
        if (args.kind === "entry-point") return { path: entry, namespace: "package" };
        if (args.kind !== "import-statement") return refuse("Only import statements at the top of a file are allowed.");
        if (Object.hasOwn(modules, args.path)) return { path: args.path, namespace: "dimsum" };
        const file = /^\.\/([^/]+)$/.exec(args.path)?.[1];
        const found = file && args.namespace === "package" && [file, `${file}.ts`].find((name) => name.endsWith(".ts") && snapshot.files.has(name));
        return found ? { path: found, namespace: "package" }
          : refuse(`"${args.path}" can't be imported. The logic may import .ts files of its own package${Object.keys(modules).length ? ` and ${Object.keys(modules).join(", ")}` : ""}.`);
      });
      setup.onLoad({ filter: /.*/, namespace: "package" }, (args) => ({ contents: snapshot.files.get(args.path), loader: "ts" }));
      setup.onLoad({ filter: /.*/, namespace: "dimsum" }, (args) => ({ contents: modules[args.path], loader: "ts" }));
    },
  };
  try {
    const result = await build({
      entryPoints: [entry], bundle: true, write: false, format: "iife", globalName: "__logic", platform: "neutral", target: "es2022",
      logLevel: "silent", tsconfigRaw: "{}", legalComments: "none", plugins: [contained],
    });
    return { code: result.outputFiles[0]!.text };
  } catch (error) {
    const failures = (error as { errors?: { text: string; location?: { file: string; line: number } | null }[] }).errors;
    if (!failures?.length) throw error;
    return { findings: failures.slice(0, 5).map(({ text, location }) => ({ check: "P7", message: text, ...(location ? { file: location.file.replace(/^package:/, ""), line: location.line } : { file: entry }) })) };
  }
}
