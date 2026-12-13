import { parentPort, workerData, type MessagePort } from "node:worker_threads";
import variant from "@jitl/quickjs-wasmfile-release-sync";
import { newQuickJSWASMModuleFromVariant, type QuickJSContext, type QuickJSHandle } from "quickjs-emscripten-core";

/** What the thread that owns the sandbox (`sandbox.ts`) hands over, and what travels between the two. */
export interface SandboxData { port: MessagePort; signal: SharedArrayBuffer; code: string; memoryBytes: number; stackBytes: number; loadMs: number }
export interface SandboxCall { name: string; input: string; deadlineMs: number }
/** `fatal`: something got out of the sandbox's own error handling, so this instance isn't used again. */
export type SandboxReply = { ok: true; output: string } | { ok: false; error: string; fatal?: true };

/** Longest answer taken out of the sandbox, in UTF-16 units. A model list is the largest; a screen's is a few hundred. */
const OUTPUT_LIMIT = 1024 * 1024;

/**
 * What logic may name. Everything else on the global object is deleted before the package's code loads: a list of what
 * stays can't miss something a QuickJS update adds. Left out on purpose: `Date`, `eval`, `Function`, `Promise`,
 * `WeakRef`, `FinalizationRegistry`, shared memory and anything that tells the time.
 */
const KEPT_GLOBALS = [
  "globalThis", "undefined", "NaN", "Infinity", "Object", "Array", "String", "Number", "Boolean", "Symbol", "BigInt", "Math", "JSON", "Reflect", "Proxy",
  "RegExp", "Map", "Set", "WeakMap", "WeakSet", "Iterator", "parseInt", "parseFloat", "isNaN", "isFinite", "encodeURI", "encodeURIComponent", "decodeURI",
  "decodeURIComponent", "Error", "AggregateError", "EvalError", "RangeError", "ReferenceError", "SyntaxError", "TypeError", "URIError", "InternalError",
  "ArrayBuffer", "DataView", "Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array", "Int32Array", "Uint32Array", "BigInt64Array",
  "BigUint64Array", "Float16Array", "Float32Array", "Float64Array",
];

/**
 * Runs first. It keeps what it needs from the pristine global object, takes away what logic must not have, and returns
 * the two functions the host calls. `exports` is the package's default export: only its own functions can be called.
 */
const PRELUDE = `(() => {
  "use strict";
  const { parse, stringify } = JSON, { defineProperty, getPrototypeOf, create, keys } = Object, { apply, ownKeys } = Reflect, text = String;
  const kept = new Set(${JSON.stringify(KEPT_GLOBALS)});
  for (const name of ownKeys(globalThis)) {
    if (typeof name === "string" && kept.has(name)) continue;
    if (typeof name === "symbol" && name === Symbol.toStringTag) continue;
    if (!delete globalThis[name]) throw new Error("A global can't be removed: " + text(name));
  }
  delete Math.random;
  // Function's constructors compile text, like eval: no function may lead to one.
  for (const sample of [function () {}, function* () {}, async function () {}, async function* () {}])
    defineProperty(getPrototypeOf(sample), "constructor", { value: undefined, writable: false, configurable: false });
  const table = create(null);
  return {
    load() {
      const exported = globalThis.__logic?.default;
      globalThis.__logic = undefined;
      if (typeof exported !== "object" || exported === null) return stringify(null);
      const names = [];
      for (const name of keys(exported)) {
        const value = exported[name];
        if (typeof value === "function") { table[name] = value; names[names.length] = name; }
      }
      return stringify(names);
    },
    call(name, input) {
      try { return stringify({ value: apply(table[name], undefined, [parse(input)]) }); }
      catch (error) { return stringify({ error: text(error) }); }
    },
  };
})()`;

const { port, signal: shared, code, memoryBytes, stackBytes, loadMs } = workerData as SandboxData;
const signal = new Int32Array(shared);
/** When the code running now must stop. Always set, so code can't run at a moment nobody is timing. */
let until = 0;
let failure = "";

/** Runs `step` under a deadline and returns the string it produced. A host exception is left to the caller: it is fatal. */
function run(context: QuickJSContext, deadlineMs: number, step: () => ReturnType<QuickJSContext["evalCode"]>): string | undefined {
  failure = "";
  until = performance.now() + deadlineMs;
  const result = step();
  if (result.error) {
    // Nothing is read from the error: it belongs to the package, and reading it could run the package's code.
    failure = performance.now() >= until ? `took longer than ${deadlineMs} ms` : "stopped with an error that couldn't be caught, such as running out of memory or stack";
    result.error.dispose();
    return undefined;
  }
  const value = result.value;
  try {
    if (context.typeof(value) !== "string") { failure = "gave no answer"; return undefined; }
    const length = context.getProp(value, "length");
    const size = context.getNumber(length);
    length.dispose();
    if (size > OUTPUT_LIMIT) { failure = "gave an answer that is too long"; return undefined; }
    return context.getString(value);
  } finally { value.dispose(); }
}

async function start(): Promise<void> {
  // Its own WebAssembly instance, so nothing is shared with another package's.
  const quickjs = await newQuickJSWASMModuleFromVariant(variant);
  const runtime = quickjs.newRuntime();
  runtime.setMemoryLimit(memoryBytes);
  runtime.setMaxStackSize(stackBytes);
  runtime.setInterruptHandler(() => performance.now() >= until);
  const context = runtime.newContext();
  until = performance.now() + loadMs;
  const host = context.unwrapResult(context.evalCode(PRELUDE, "dimsum.js"));
  const load = context.getProp(host, "load");
  const call = context.getProp(host, "call");
  until = performance.now() + loadMs;
  const loaded = context.evalCode(code, "package.js");
  if (loaded.error) {
    const late = performance.now() >= until;
    until = performance.now() + 50;
    // Only a report for the author. It runs at most a moment, and what it says decides nothing.
    const detail = late ? `took longer than ${loadMs} ms` : describe(context, loaded.error);
    throw new Error(`The logic failed to load: ${detail}`);
  }
  loaded.value.dispose();
  const names = run(context, loadMs, () => context.callFunction(load, context.undefined));
  if (names === undefined) throw new Error(`The logic failed to load: it ${failure}.`);

  port.on("message", ({ name, input, deadlineMs }: SandboxCall) => {
    let reply: SandboxReply;
    try {
      const output = run(context, deadlineMs, () => {
        const args = [context.newString(name), context.newString(input)];
        try { return context.callFunction(call, context.undefined, ...args); }
        finally { for (const arg of args) arg.dispose(); }
      });
      reply = output === undefined ? { ok: false, error: failure } : { ok: true, output };
    } catch (error) {
      // A host stack overflow or a WebAssembly trap: the instance may be in any state.
      reply = { ok: false, error: `broke its sandbox (${error instanceof Error ? error.name : "unknown"})`, fatal: true };
    }
    port.postMessage(reply);
    Atomics.add(signal, 0, 1);
    Atomics.notify(signal, 0);
  });
  parentPort!.postMessage({ names: JSON.parse(names) as string[] | null });
}

function describe(context: QuickJSContext, error: QuickJSHandle): string {
  const message = context.getProp(error, "message");
  try { return context.typeof(message) === "string" ? context.getString(message).slice(0, 300) : "it threw"; }
  finally { message.dispose(); }
}

start().catch((error: unknown) => parentPort!.postMessage({ error: error instanceof Error ? error.message : "The logic failed to load." }));
