# Generated extensions, starting with agent CLIs

Status: proposed, 2026-12-13. Milestone 1 is built; nothing can install a package yet.

A person names a CLI that DimSum doesn't support. An agent builds the integration, DimSum checks it, independent AI
reviewers try to break it, and the person approves it. Only then can a session start in it. The result is a global
extension, in `~/.dimsum/extensions/`, that can be turned on and off in a new **Settings ▸ Extensions** section.

Agent CLIs are the first kind of generated extension. Syntax themes and language services are the planned next ones,
so the parts they share (the package, the checks, the review, the approval, the settings) know nothing about CLIs.

| File | What it holds |
| --- | --- |
| This one | How it works, what changes in the app, the milestones, and what is left to decide |
| [provider-api.md](provider-api.md) | What a CLI package contains, and what DimSum enforces while one runs |
| [security-and-review.md](security-and-review.md) | Threats, boundaries, the checks, the adversarial review and its criteria |
| [authoring-guide.md](authoring-guide.md) | The instructions the building agent gets |

## What the person does

1. **Asks.** In **Settings ▸ AI providers** they press **Add a CLI…** and give the command (`acme`), optionally a link
   to its documentation, and the harness that should build the integration. DimSum shows the program it found and its
   version.
2. **Sends the prompt.** DimSum creates the package folder, opens it as a workspace, and opens an ordinary agent session
   there with the prompt already written. Nothing runs until the person sends it.
3. **Records the CLI.** The agent asks DimSum to record the real CLI's screens. The person sees that happen in a
   terminal, answers anything the CLI asks, and confirms what a few of the screens show. Recordings that spend a prompt
   say so first.
4. **Starts the review.** When the checks pass, the person picks a reviewer and starts it. The app says how many requests
   it sends and what is in them.
5. **Approves.** A system dialog shows which program will run, with which arguments, and what wasn't tested. After that,
   the CLI appears in the session launcher with an **Extension** tag.

If a review fails, its findings go back to the building session and the loop repeats from the checks.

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
- **Global extensions run without asking.** Anything written to `~/.dimsum/extensions/<name>/index.tsx` is loaded on save.
  An agent in any session can write there.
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
| The logic runs in QuickJS compiled to WebAssembly, inside the main process | `detect` is called synchronously in many places. The existing rules, run in it over all 507 recorded screens, gave identical answers in under 5 ms each. Endless loops and runaway regular expressions stop at the deadline. | `node:vm`, which isn't a security boundary. A utility process, which has full Node access. A hidden sandboxed window (as `image-previews.ts` uses), which is a real boundary but would make every status read asynchronous. |
| A manifest plus logic, not a manifest alone | Finding an input editor on screen takes real code. OpenCode's and Copilot's rules walk the frame around the cursor. | A rule language in JSON, which would become a worse programming language and harder to review. |
| The source and the installed copy are separate | Otherwise an agent could edit a package after its review. | Checking the hash of the source folder at load, which leaves a gap between the check and the read. |
| DimSum records the evidence | The builder can't supply screens that flatter its own rules. | Fixtures written by the agent. |
| A failed review can't be overridden | You asked for a required step. An override button would make it advice. | "Enable anyway". |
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
| Needs recordings | No | Every required screen is recorded and the tests pass |
| Ready for review | No | The person starts the review |
| Review failed | No | The source changes |
| Waiting for approval | No | The person approves |
| On / Off | On: yes | The switch |
| Changed since review | The approved copy still runs | The new version passes |
| Needs a new review | No | A DimSum update raised the review rules for this kind, and the package is reviewed again |
| Stopped | Its sessions continue as plain terminals | The logic failed repeatedly, and the package is fixed |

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
  authoring: AuthoringKit;                                // the agent's guide, the starter files, the prepared prompt
  approval(manifest: Manifest): ApprovalSummary;          // what the dialog says
  activate(installed: InstalledPackage<Manifest>): Disposable;
}
```

**The app decides how strict the gate is, from the capabilities, never from what the package claims.** A package that
runs a program or has logic goes through all five steps. Plain data needs only the checks and an approval.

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

- **Yours, everywhere**: packages and page extensions in `~/.dimsum`. Each row has its icon, name, kind, state and a
  switch. Opening a row shows what it may do, the last review and its findings, what wasn't tested, and
  **Continue building**, **Review**, **Show changes**, **Show in Finder** and **Remove**, which moves the source to the
  Trash.
- **In this workspace**: the active workspace's extensions, with the same switches as the side panel.
- **Built in**: listed without switches.
- **New ▸ Agent CLI** opens the same dialog as **Add a CLI…** in AI providers.

The two switches mean different things, and the text beside them says so. In **Extensions**, off means the package isn't
loaded. In **AI providers**, off means the CLI isn't offered for new sessions.

Turning a package off leaves its running sessions alone. A saved conversation then shows that its extension is off, with
a button to the section. The Extensions side panel stays, for building workspace extensions.

## Milestones

One pull request each, in this order. **Until milestone 5 lands, no package can be turned on in a normal build**, since
the required review doesn't exist yet. QA turns packages on through an environment variable that the packaged app ignores.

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

**Built in PR #PRNUM.**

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

- `src/main/extension-packages/`: `manifest.ts`, `snapshot.ts` (copy, hash), `store.ts`, `receipts.ts`, `approval.ts`
  (the dialog), `sandbox.ts`, `kinds/`.
- Add `quickjs-emscripten` as a dependency. Run the [measurements](#sandbox-measurements) again inside Electron: its
  main-thread stack differs from Node's, and the stack limit depends on it.
- `catalog.ts` lists packages. The `~/.dimsum` watcher stops reloading page extensions when a package's source changes.
- Page extensions in `~/.dimsum` need approval per content hash (if [question 1](#to-decide) is a yes).

Done when every hostile package in `scripts/fixtures/hostile-packages/` is refused for the reason it was written for, an
edit after approval never runs, and a receipt copied to another package or altered is ignored.

### 3. The agent CLI kind

- `kinds/agent-provider/`: the manifest schema, the argument rules, and the adapter that turns a package into an
  `AgentProviderAdapter`.
- The stricter delivery rules in `AgentSessionManager`, for adapters marked as coming from a package
  ([provider-api.md](provider-api.md#what-dimsum-enforces-while-a-package-runs)).
- `src/sdk/agent-provider.ts`: the logic's types and a few pure helpers.

Done when the Copilot adapter, rewritten as a package in `scripts/fixtures/`, passes everything `qa:copilot` checks
except what the first version leaves out. A hand-written adapter that already works is the best test of the contract.

### 4. Evidence and tests

- The recorder: `scripts/cli-probe.mjs`, rebuilt in main as a visible terminal view with fixed scenarios.
- The tests that replay every recording through the logic.
- `dimsum extension check | record | screens | try | status | ready`, available only in a session whose folder is a package.

Done when a fixture CLI can be recorded from start to finish, and a logic file that treats a permission question as an
empty prompt fails the tests.

### 5. The adversarial review

- `src/main/internal-ai/extension-review.ts`, a purpose of its own in `InternalAiService`, beside commit messages and
  session titles. Adapters with `oneShot` name a review model. The request guard stays in front.
- The reviewer passes, the planted-flaw check, running the reviewers' attack screens, verdicts and receipts.
- Packages can now be turned on.

Done when simulated reviewers cover a pass, a finding, an unreadable answer, a timeout, a missing criterion, a false
quotation and a missed planted flaw, and only the first leads to the approval dialog.

### 6. Building one from the app

- **Add a CLI…**, the global scaffold, and the prepared session. Main grants the window that one package folder as a
  workspace, never `~/.dimsum` as a whole.
- The authoring guide, shipped as `src/agent-reference/agent-provider.md`, and the user documentation.

Done when one real CLI has gone through the whole path with you at the keyboard, and what went wrong has been fed back
into the guide and the criteria.

### Left out of the first version

Each needs its own security decision, so none is a silent "not yet supported": the manifest refuses the field.

- Reading saved conversations, for titles and for reopened worktrees.
- Lifecycle hooks. Status comes from the screen.
- Running DimSum's built-in AI (commit messages, titles, reviews) through a package.
- Plan modes that need a menu, environment variables for the CLI, and plan usage.
- Sharing or installing packages from elsewhere. A package someone sends you is a draft: it starts at step 1.

## To decide

1. **Should global page extensions need approval too?** I recommend yes: a system dialog the first time and after each
   change, with a **Develop** switch that allows live edits to one extension until the app closes. Without it, an agent
   can skip the whole review by writing an `index.tsx` next door, which runs with more power than a package ever gets.
   It changes today's "your own extensions always run", so it is your call.
2. **Is it fine that a review needs Claude Code or Codex?** They are the two harnesses with a tool-free one-shot mode.
   Someone with neither couldn't approve a package.
3. **Is seven requests to a strong model per review acceptable?** I estimate 125,000 to 350,000 input tokens in total,
   depending on the size of the package and its recordings. [The passes](security-and-review.md#the-passes) explains what
   each request is for. Dropping some is possible, and makes it less strict.
4. **Which CLI goes first?** Milestone 6 needs a real one that you have installed and signed in to.

## Found while planning

`hasConversations` in `src/main/worktree-conversations.ts` says a provider that can't tell counts as having
conversations. In fact, an adapter with no way to read them answers "none". Copilot is one, so a worktree where only a
Copilot session ran can be cleaned up as unused. Packages answer "can't tell" explicitly
([provider-api.md](provider-api.md#every-adapter-member)). The Copilot case is an existing bug, not fixed here.

## Sandbox measurements

Taken on 2026-12-13 with `quickjs-emscripten` 0.32.0 (MIT, WebAssembly, no native module) on Node 24.15, macOS arm64,
using DimSum's own `detectCliScreen` and the four screen recordings in `tests/fixtures/`.

| Test | Result |
| --- | --- |
| Existing rules on 507 recorded screens | Same answer as running natively, every time |
| Time per screen | Median 0.04 to 0.14 ms, slowest 4.4 ms |
| Endless loop, and two regular expressions with runaway backtracking | Stopped at the 50 ms deadline |
| Allocating without end, with a 16 MB limit and a longer deadline | Out-of-memory error inside the sandbox |
| `process`, `require`, `fetch`, timers, `console` | Absent. The usual constructor trick finds nothing. |
| `Date`, `Math.random`, `eval`, `Function` | Can be removed before the package's code loads |
| A new sandbox | About 2 ms |

**Runaway recursion needs a low stack limit.** At 512 KB, five of seven recursion tests overflowed the host's own stack
and threw out of the sandbox. At 256 KB, one still did. At 128 KB and 64 KB, all seven were contained, and at 64 KB the
existing rules still gave the same answers. So:

- the limit is 64 KB;
- each package gets its own WebAssembly instance;
- an exception that reaches the host is treated as fatal, and that instance is thrown away.
