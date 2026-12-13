# Generated extensions, starting with agent CLIs

Status: built, 2026-12-13, with one step open. An agent CLI can be connected from the app, from **Add a CLI…** to a
session in it. So far every CLI, builder and reviewer in that path was simulated: the [first real
CLI](#6-building-one-from-the-app) is still to come.

A person names a CLI that DimSum doesn't support. An agent builds the integration, DimSum checks it, independent AI
reviewers try to break it, and the person approves it. Only then can a session start in it. The result is a global
extension, in `~/.dimsum/extensions/`, that can be turned on and off in a new **Settings ▸ Extensions** section.

Agent CLIs are the first kind of generated extension. Syntax themes and language services are the planned next ones,
so the parts they share (the package, the checks, the review, the approval, the settings) know nothing about CLIs.

| File | What it holds |
| --- | --- |
| This one | How it works, what changes in the app, the milestones, and what was decided |
| [provider-api.md](provider-api.md) | What a CLI package contains, and what DimSum enforces while one runs |
| [security-and-review.md](security-and-review.md) | Threats, boundaries, the checks, the adversarial review and its criteria |
| [`agent-provider.md`](../../src/agent-reference/agent-provider.md) | The instructions the building agent gets. Shipped with the app, so not kept here. |

## What the person does

1. **Asks.** In **Settings ▸ AI providers** they press **Add a CLI…** and give the command (`acme`), optionally a link
   to its documentation, and the harness that should build the integration. DimSum shows the program it found and its
   version. Finding that out runs the program once, so it waits for the person to press **Find**.
2. **Sends the prompt.** DimSum creates the package folder, opens it as a workspace, and opens an ordinary agent session
   there with the prompt already written. Nothing runs until the person sends it.
3. **Records the CLI.** The agent asks DimSum to record the real CLI's screens. The person sees that happen in a
   terminal, answers anything the CLI asks, and confirms what a few of the screens show. Recordings that spend a prompt
   say so first.
4. **Starts the review.** When the checks pass, the person picks a reviewer and starts it. The app says how many requests
   it sends and what is in them.
5. **Approves.** A system dialog shows which program will run, with which arguments, and what wasn't tested. After that,
   the CLI appears in the session launcher with an **Extension** tag.

If a review fails, **Continue building** writes the next prompt into the building session. The agent reads the findings
with `dimsum extension status`, and the loop repeats from the checks.

## How CLIs are integrated today

Four adapters (Claude Code, Codex, Copilot, OpenCode) implement `AgentProviderAdapter` (`src/main/agent-provider.ts`).
The parts that matter here:

- **An adapter is main-process code.** It can do anything the app can. Most of it doesn't need to: it lists launch
  arguments, names keys, and reads a screen.
- **The session manager does the risky work.** `AgentSessionManager` starts the process, pastes the prompt, waits until
  the CLI shows it as a draft, and presses Enter. It trusts the adapter's `detect` about whether the input is empty. If
  `detect` is wrong while the CLI asks "Allow this command?", Enter answers the question.
- **The provider list was fixed** until milestone 1: one array in `src/main/index.ts`, handed to six consumers (session
  manager, model catalogue, AI usage, agent briefing, internal AI, IPC), and repeated in the window by
  `register-first-party.ts`. It is now `AgentProviderRegistry`, and the window registers only the built-in four itself.
- **Reading screens is the hard part.** Placeholders that look like drafts, drafts taller than the terminal, transcripts
  that quote the prompt mark, and spinners that stop while text streams all need their own handling in the adapters.

And extensions:

- **Extensions are page code.** `index.tsx` runs in the app's own window. Hiding `window.workbench` is a convention, not a
  boundary, as `bundler.ts` says.
- **Global extensions ran without asking** until milestone 2: anything written to `~/.dimsum/extensions/<name>/index.tsx`
  was loaded on save, and an agent in any session can write there.
- **The SDK has no provider seam**, and scaffolding exists only for workspaces.

A generated adapter therefore can't reuse either path: main-process code has too much power, and page code starts
without any check.

## The design

**Effects are data. Logic is pure. The host does everything else.**

- **The manifest** (`extension.json`) declares everything with an effect: the program, its arguments, its keys. DimSum
  validates it, shows it to the person, and is the only thing that acts on it.
- **The logic** (`provider.ts`) only answers questions, such as "what is this CLI doing, given this screen?". It runs in
  a sandbox with no files, network, processes, clock or app API. The worst it can do is give a wrong answer.
- **The host** keeps its own rules for the wrong answers that matter. It encodes the paste, computes whether a prompt may
  be sent, and presses Enter only after seeing the prompt on screen.

```text
~/.dimsum/extensions/acme-cli/          the source: agents edit it, DimSum never runs it
        │  copied, hashed
        ▼
<userData>/extension-store/…/<digest>/  the installed copy: nothing edits it
        │
        ├─ 1 checks      manifest, arguments, files                       automatic
        ├─ 2 evidence    the real CLI, recorded by DimSum                 the person watches
        ├─ 3 tests       the logic against every recorded screen          automatic
        ├─ 4 review      independent AI reviewers try to break it         the person starts it
        └─ 5 approval    a system dialog                                  the person
        ▼
   receipt for this digest  ──►  the provider can be turned on
```

Every step looks at the same copy, named by the hash of its contents. Changing one byte of the source makes a new
version that has no receipt. The approved version keeps running until the new one has passed.

Recordings are the one thing that carries over between versions. They belong to a program, its version and the launch
arguments, so fixing a rule in `provider.ts` doesn't mean recording the CLI again. Changing an argument does.

### Decisions

| Decision | Why | What was rejected |
| --- | --- | --- |
| The logic runs in QuickJS compiled to WebAssembly, on a worker thread per package that main waits for | `detect` is called synchronously in many places. The existing rules, run in it over all 507 recorded screens, gave identical answers in under 5 ms each. Endless loops and runaway regular expressions stop at the deadline. QuickJS's built-in functions don't: the thread is what stops those. | On main's own thread, as first planned: one line of logic could freeze the app for good. `node:vm`, which isn't a security boundary. A utility process, which has full Node access. A hidden sandboxed window (as `image-previews.ts` uses), which is a real boundary but would make every status read asynchronous. |
| A manifest plus logic, not a manifest alone | Finding an input editor on screen takes real code. OpenCode's and Copilot's rules walk the frame around the cursor. | A rule language in JSON, which would become a worse programming language and harder to review. |
| The source and the installed copy are separate | Otherwise an agent could edit a package after its review. | Checking the hash of the source folder at load, which leaves a gap between the check and the read. |
| DimSum records the evidence | The builder can't supply screens that flatter its own rules. | Fixtures written by the agent. |
| A failed review can't be overridden | You asked for a required step. An override button would make it advice. | "Enable anyway". |
| Global page extensions need approval too | Otherwise an agent could skip the whole review by writing an `index.tsx` next door, which runs with more power than a package ever gets. A system dialog asks the first time and after each change. A **Develop** switch allows live edits to one extension until the app closes. | "Your own extensions always run", as before. |
| Kinds are part of the app | A package must not be able to define its own checks. | Packages that add new kinds. |

[Measurements](#sandbox-measurements) has the numbers, including a stack limit that matters.

## Extension packages

A **package** is a folder in `~/.dimsum/extensions/` with an `extension.json`. A folder with an `index.tsx` stays what it
is today, called a **page extension** here. One folder can't be both in the first version.

```text
acme-cli/
  extension.json   the manifest
  provider.ts      the logic (and other .ts files it imports from this folder)
  NOTES.md         what the author checked, where it is documented, and what is unknown
```

Evidence, review results and receipts are not in the package. DimSum keeps them in its profile folder, where the
package can't describe itself.

### States

| State | Can it run? | What moves it on |
| --- | --- | --- |
| Draft | No | Checks pass |
| Needs recordings | No | Every required screen is recorded |
| Needs tests | No | This version passes the tests on the recordings |
| Tested | No | The agent says that this version is finished (`dimsum extension ready`) |
| Ready for review | No | The person starts the review. Also after one that was incomplete or void. |
| Being reviewed | No | The reviewers have answered |
| Review failed | No | The source changes |
| Waiting for approval | No | The person approves |
| On / Off | On: yes | The switch |
| Changed since review | The approved copy still runs | The new version passes |
| Needs a new review | No | A DimSum update raised the review rules for this kind, and the package is reviewed again |
| Stopped | Its sessions continue as plain terminals | The logic failed repeatedly. A new version, the switch off and on, or a restart of the app tries again. |

The folder's `.status.json` reports the state and its findings, so the agent can read them, as it does for page
extensions today.

### Kinds

A kind is app code that says what one sort of package may contain and how it is judged. It is the only part that knows
about CLIs.

```ts
interface ExtensionKind<Manifest> {
  id: "agent-provider";                                   // later: "syntax-theme", "language-service"
  manifest: z.ZodType<Manifest>;                          // strict: unknown fields are refused
  files: FilePolicy;                                      // which files, how many, how large
  capabilities(manifest: Manifest): Capability[];         // "logic", "process"; none for plain data
  check(snapshot: PackageSnapshot<Manifest>): Finding[];  // the kind's own rules
  evidence?: EvidencePlan<Manifest>;                      // what must be recorded, and what each recording must show
  test?(snapshot: PackageSnapshot<Manifest>, evidence: Evidence): Finding[];
  review?: ReviewPack;                                    // criteria, reviewer passes, planted flaws
  authoring?: KindAuthoring;                              // finds the program; the agent's guide, starter files and prompt
  approval(manifest: Manifest): ApprovalSummary;          // what the dialog says
  activate(installed: InstalledPackage<Manifest>): Disposable;
}
```

**The app decides how strict the gate is, from the capabilities, never from what the package claims.** A package that
runs a program or has logic goes through all five steps. Plain data needs only the checks and an approval.

This is the whole shape. Milestones 2 and 3 built the part they use (`kinds/index.ts`): `rules`, the version of the kind's
rules; `files` as one pattern, with the size limits shared by every kind; `modules` that logic may import; `functions` it
must export; `check`; `program`, which finds the program a package runs, so that its place goes into the approval and the
receipt; `approval` and `activate`. Milestones 4 and 5 added `evidence`, which holds the tests as well, and `review`. `capabilities`
never became a field: a kind with `program`, or a package with logic, goes through all five steps. Milestone 6 added
`authoring`.

How the next two kinds would fit, to show the seam holds. Neither is part of this plan's work:

| | Syntax theme from a VS Code theme link | Java language service |
| --- | --- | --- |
| Manifest | The 21 `--wb-code-*` colours and 5 font styles, plus the source and its licence | The server command, file patterns, project markers, settings |
| Logic | None | None at first |
| Capabilities | None | `process` |
| Evidence | None | A recorded session with the server on a sample project DimSum supplies |
| Gate | Checks (every colour present, readable contrast) and approval | All five steps, and workspace trust on each workspace |
| New app code | A registry in place of the fixed list in `preferences.ts` | A language-server host in main, and its CodeMirror side |

## Settings ▸ Extensions

A new section, registered by the built-in `extensions` feature through `ctx.settings.register`, like Secrets and Quick
commands. Order 50, after Prompt composer.

- **Yours, everywhere**: packages and page extensions in `~/.dimsum`. Each row has its icon, name, kind, state,
  findings and a switch, and what can be done next: **Continue building**, **Recordings**, **Review** or **Allow…**. A menu
  has **Continue building**, **Show in Finder** and **Remove…**, which moves the source to the Trash. There is no **Show
  changes**: the approval dialog says what changed, and the review page shows every file.
- **In this workspace**: the active workspace's extensions, with the same switches as the side panel.
- **Built in**: listed without switches.
- **New ▸ Agent CLI** opens the same dialog as **Add a CLI…** in AI providers.

The two switches mean different things, and the text beside them says so. In **Extensions**, off means the package isn't
loaded. In **AI providers**, off means the CLI isn't offered for new sessions.

Turning a package off leaves its running sessions alone. A saved conversation then shows that its extension is off, with
a button to the section. The Extensions side panel stays, for building workspace extensions.

## Milestones

One pull request each, in this order. Until milestone 5, no package could be turned on in a normal build, since the
required review didn't exist. The environment variable with which QA got around that is gone.

Instructions for whoever builds a milestone:

- Read `AGENTS.md`, this folder and the files named below first. If the code has moved on, follow the code and correct
  the plan in the same pull request.
- Core must not learn about a CLI. A branch on a provider id outside an adapter is a mistake.
- Every boundary in [security-and-review.md](security-and-review.md) is enforced in main. A check in the window is only
  for display.
- Fail closed. A missing file, a timeout, an unreadable answer or an unknown field means "can't run".
- Add no unit tests. Each milestone extends one simulated Electron script, `npm run qa:extension-packages`.
- Update `docs/architecture.md`, `src/sdk/GUIDE.md`, `src/agent-reference/` and `site/` in the pull request that
  changes what they describe.

### 1. Providers can come and go

**Built in PR #152.**

No new power for extensions: the fixed list becomes a registry, and Settings gets its section.

- `src/main/agent-provider-registry.ts`: `list()`, `get(id)`, `add(adapter)`, `onChange`. The six consumers take it in
  place of the array. A running session keeps the adapter it started with.
- `AgentProviderInfo` gains `source`, `vendor` and `icon`. The window registers and removes extension providers from
  `onProvidersChanged`.
- `SessionResume` handles a provider that is gone. Today it would show "Checking…" forever.
- `ScreenObservation` and the detection types move to `src/shared/agent-screen.ts`, so the SDK can export them.
- **Settings ▸ Extensions** lists what exists today, with working switches.

Done when the existing QA scripts for composer, Copilot, OpenCode, AI providers and settings pass unchanged, and the new
script adds and removes a simulated provider while one of its sessions runs.

### 2. Packages, the sandbox and approval

**Built in PR #153.**

- `src/main/extension-packages/`: `manifest.ts`, `snapshot.ts` (read, hash), `store.ts`, `receipts.ts`, `seal.ts`,
  `logic.ts` (bundling), `approval.ts` (the dialog), `sandbox.ts` with its worker, `kinds/`, and `index.ts`, which decides
  what runs.
- `quickjs-emscripten-core` with `@jitl/quickjs-wasmfile-release-sync`: the same project as `quickjs-emscripten`, without
  its debug and async builds. The [measurements](#sandbox-measurements) were taken again inside Electron.
- `catalog.ts` lists packages. The `~/.dimsum` watcher stops reloading page extensions when a package's source changes.
- Page extensions in `~/.dimsum` need approval per content hash (`src/main/extensions/page-approvals.ts`). The hash is of
  the built script, so it covers every file that goes into it and the way it was built. The question opens when the person
  presses **Allow…**, and a notification says what waits. A dialog on every save would teach people to dismiss it.
- No kind ships. QA adds one from inside main (`scripts/fixtures/hostile-packages/main.cjs`).
- **P5**, **P6** and **P8** belong to the agent CLI kind, and come with it.

Done when every hostile package in `scripts/fixtures/hostile-packages/` is refused for the reason it was written for, an
edit after approval never runs, and a receipt copied to another package or altered is ignored.

### 3. The agent CLI kind

**Built in PR #154.**

- `kinds/agent-provider/`: the manifest schema, the argument rules (**P6**), the programs (**P5**), the notes (**P8**), and
  the adapter that turns a package into an `AgentProviderAdapter`.
- The stricter delivery rules in `AgentSessionManager`, for adapters marked as coming from a package
  ([provider-api.md](provider-api.md#what-dimsum-enforces-while-a-package-runs)). The rules themselves are plain functions
  over a screen, in `src/main/agent-delivery-rules.ts`.
- `src/sdk/agent-provider.ts`: the logic's types, and a few pure helpers from `src/shared/agent-editor.ts`. They are bundled into every package, so a
  change to a helper's behaviour must raise the kind's `rules`.
- The app's kinds are given to `ExtensionPackages` where the app is put together (`src/main/index.ts`), because this one
  needs the provider registry and the open workspaces.
- H12's note is shown. Its offer to record the new version waits for the recorder, in milestone 4.

Done when the Copilot adapter, rewritten as a package in `scripts/fixtures/`, passes everything `qa:copilot` checks
except what the first version leaves out. A hand-written adapter that already works is the best test of the contract.
It is `scripts/fixtures/agent-cli-packages/pilotfish-cli`, under another name because P4 and P5 refuse Copilot's. It passes
every check of `qa:copilot`. What it can't have is the `WORKBENCH_COPILOT_PATH` override: a package's program is only ever
the one found on the `PATH`.

### 4. Evidence and tests

**Built in PR #155.**

- The recorder: `scripts/cli-probe.mjs`, rebuilt in main as a visible terminal view with fixed scenarios
  (`recorder.ts`, the kind's `scenarios.ts`, and the `extension.recording` view).
- The recordings, redacted, sealed and tied to the program (`recording.ts`, `redact.ts`, `evidence.ts`). They are kept
  beside the store, not in it: the next version of a package is tested on the same ones.
- The tests that replay every recording through the logic (the kind's `tests.ts`).
- `dimsum extension check | record | screens | try | status | ready`, available only in a session whose folder is a package.
- H12's offer: **Record it again…** beside the note about an untested version.

Done when a fixture CLI can be recorded from start to finish, and a logic file that treats a permission question as an
empty prompt fails the tests.

### 5. The adversarial review

**Built in PR #156.** No real review has run: every reviewer in QA is simulated.

- `src/main/internal-ai/extension-review.ts`, a purpose of its own in `InternalAiService`, beside commit messages and
  session titles. Adapters with `oneShot` name a review model. The request guard stays in front.
- The reviewer passes, the planted-flaw check, running the reviewers' attack screens, verdicts and receipts
  (`extension-packages/review.ts`, and the kind's `review.ts` for the criteria, passes, flaws and attacks).
- Packages can now be turned on. A receipt names the recordings and the review, and one without them counts for nothing.

Done when simulated reviewers cover a pass, a finding, an unreadable answer, a timeout, a missing criterion, a false
quotation and a missed planted flaw, and only the first leads to the approval dialog.

### 6. Building one from the app

**Built in PR #PENDING**, except for the real run below.

- **Add a CLI…**, the global scaffold, and the prepared session (`extension-packages/authoring.ts`, the kind's
  `authoring.ts`, and `build-session.ts` in the window). Main grants the window that one package folder as a workspace,
  never `~/.dimsum` as a whole.
- The command and the link are data. Main validates both, and neither can add a line to the prompt. Reviewers' words
  don't go into a prompt either: the agent reads them as the output of a command.
- **P1** leaves out every name that starts with a dot. A harness keeps its project settings in the folder it works in, and
  that would have been a finding the builder can't explain.
- The authoring guide, shipped as `src/agent-reference/agent-provider.md`, and the user documentation
  (`site/extend/agent-cli.md`).

Built means: a simulated CLI goes the whole way in one run of `scripts/qa-extension-packages-build.mjs`, with a review
that fails and one that passes.

**Still open: the first real CLI.** Done when one has gone through the whole path with you at the keyboard, and what went
wrong has been fed back into the guide and the criteria. Nothing so far has shown that the recorder's waiting times fit
a real CLI, that real reviewers keep to the answer format, or what a review really costs.

### Left out of the first version

Each needs its own security decision, so none is a silent "not yet supported": the manifest refuses the field.

- Reading saved conversations, for titles and for reopened worktrees.
- Lifecycle hooks. Status comes from the screen.
- Running DimSum's built-in AI (commit messages, titles, reviews) through a package.
- Plan modes that need a menu, environment variables for the CLI, and plan usage.
- Sharing or installing packages from elsewhere. A package someone sends you is a draft: it starts at step 1.

## Decided

Asked when this was planned, answered on 2026-12-13.

1. **Global page extensions need approval**: a system dialog the first time and after each change, with a **Develop**
   switch that allows live edits to one extension until the app closes. Built in milestone 2.
2. **A review needs Claude Code or Codex.** They are the two harnesses with a tool-free one-shot mode. Someone with
   neither can't approve a package.
3. **Seven requests to a strong model per review are fine.** The estimate is 125,000 to 350,000 input tokens in total,
   depending on the size of the package and its recordings. [The passes](security-and-review.md#the-passes) explains what
   each request is for.
4. **Which real CLI goes first is decided later.** Milestone 6 is built and checked with a simulated one. The real run is
   open.

## Found while planning

`hasConversations` in `src/main/worktree-conversations.ts` says a provider that can't tell counts as having
conversations. In fact, an adapter with no way to read them answers "none". Copilot is one, so a worktree where only a
Copilot session ran can be cleaned up as unused. Packages answer "can't tell" explicitly
([provider-api.md](provider-api.md#every-adapter-member)). The Copilot case is an existing bug, not fixed here.

## Sandbox measurements

Taken on 2026-12-13 inside Electron 45.7's main process (Node 24.23, macOS arm64), with the app's own sandbox: QuickJS
0.32.0 from `@jitl/quickjs-wasmfile-release-sync` (MIT, WebAssembly, no native module) on a worker thread. The rules are
DimSum's own `detectCliScreen`, the screens the four recordings in `tests/fixtures/`. `npm run qa:extension-packages`
takes them again.

| Test | Result |
| --- | --- |
| Existing rules on 507 recorded screens | Same answer as running natively, every time |
| Time per screen, with the trip to the thread and back | Median 0.1 ms, slowest 2.1 ms |
| Endless loop, and two regular expressions with runaway backtracking | Stopped at the 50 ms deadline. The sandbox goes on working. |
| Four built-in functions made to run without end (`includes`, `join`, `sort`, a long string search) | **Never stopped by QuickJS.** The thread is ended 200 ms after the deadline. |
| Allocating without end, with a 16 MB limit and a 2 s deadline | Never past the limit. The call ended at the deadline, and the sandbox goes on working. |
| `process`, `require`, `fetch`, timers, `console` | Absent. The usual constructor trick finds nothing. |
| `Date`, `Math.random`, `eval`, `Function`, `Promise` | Removed before the package's code loads, with everything else that isn't on a list of what stays |
| A new sandbox | 30 to 50 ms, most of it the thread |

**Built-in functions ignore the deadline.** QuickJS asks "time to stop?" between instructions of the package's code, and
`[].includes.call({ length: 2 ** 53 - 1 }, 1)` is one instruction. The first measurements, on main's own thread, didn't
try one. Nothing inside QuickJS can stop it, and there are too many such functions to take away. Hence the thread. Main
still waits for each answer, so the app can stall for the deadline plus 200 ms, once: that sandbox is then gone.

**Runaway recursion needs a low stack limit.** On Node's main thread, five of seven recursion tests got out of the sandbox
at 512 KB, and one still did at 256 KB. On a worker thread with a 4 MB stack inside Electron, one of eight does at
256 KB and none at 128 KB or 64 KB. At 64 KB the existing rules still give the same answers. So:

- the limit is 64 KB;
- each package gets its own thread and WebAssembly instance;
- an exception that reaches the host is treated as fatal, and that instance is thrown away.
