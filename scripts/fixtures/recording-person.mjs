/* global window, setTimeout */
// The person at the window while a package's simulated program (tidepool-cli.mjs) is recorded, for the scripts of
// `npm run qa:extension-packages`.
import assert from "node:assert/strict";

export const FREE = ["ready", "narrow", "wide", "typed", "pasted", "pasted-long", "words", "menu", "plan", "help", "version", "models"];
export const PAID = ["working", "interrupted", "permission", "resumed"];

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** `page`: gives the window's page now, since the app is started more than once. */
export function recordingPerson(page) {
  /** The recording as the window hears of it, until it has ended. */
  const step = () => page().evaluate(() => {
    if (!window.qaRecording) {
      window.qaRecording = {};
      window.workbench.recording.onEvent((event) => { if (event.kind === "state") window.qaRecording.state = event.state.step.kind === "ended" ? undefined : event.state; });
    }
    return window.qaRecording.state;
  });
  const stepBox = () => page().getByRole("group", { name: "What happens now" });
  const key = async (name) => { await page().locator(".recording-terminal .xterm-helper-textarea").focus(); await page().keyboard.press(name); };
  /**
   * The person at the window while a recording goes on: says what each screen shows, by the question's start, and answers
   * the CLI. `answers` overrides. `seen` gets every step.
   */
  async function person(work, answers = {}, seen = () => undefined) {
    const said = {
      "What does the program show?": (screen) => /Do you trust/.test(screen) ? "It asks whether to trust the folder" : "Its prompt, with nothing typed",
      "Is the program working": "Yes, it is working", "Has it finished": "Its prompt, with nothing typed", "Did the program stop": "It stopped, and its prompt is empty",
      "Does the program ask for your permission?": "It asks me before it creates the file",
      "Which mode": (screen) => /⏸ plan mode/.test(screen) ? "Plan mode" : "Another mode",
      "Does the program show the conversation": (screen) => /Choose a conversation/.test(screen) ? "A list of conversations to choose from" : "The conversation from before, and an empty prompt", ...answers,
    };
    let finished = false;
    const result = work.finally(() => { finished = true; });
    let handled = 0, turn = false;
    while (!finished) {
      const current = await step().catch(() => undefined);
      if (current?.step.kind === "ask" && current.step.ask > handled) {
        handled = current.step.ask;
        turn = false;
        await seen(current.step);
        const rule = Object.entries(said).find(([start]) => current.step.text.startsWith(start))?.[1];
        assert.ok(rule, `an unexpected question: ${current.step.text}`);
        const choice = typeof rule === "function" ? rule(current.step.screen.data) : rule;
        await stepBox().getByRole("button", { name: choice, exact: true }).click();
      } else if (current?.step.kind === "answer" && !turn) {
        turn = true;
        await seen(current.step);
        await key("Enter");
        await pause(200);
        await stepBox().getByRole("button", { name: "Continue" }).click();
      }
      await pause(60);
    }
    return result;
  }
  return { step, stepBox, key, person };
}
