// For QA of what comes after the review: takes a package through its tests and the app's own review code, with a
// simulated reviewer that answers at once. Runs inside the main process, which only a debugger or another entry can
// reach; the app has no switch for it. The review itself is tested in qa-extension-packages-review.mjs.
/* global module, require */
/* eslint-disable @typescript-eslint/no-require-imports -- Runs in the main process, which is CommonJS. */
const { answer } = require("./reviewer-answers.cjs");

/** `unrecorded`: the package counts as recorded, until it is approved, though nothing was. */
module.exports = (packages) => async (folder, { unrecorded = false } = {}) => {
  const { evidence, receipts, reviews, options } = packages;
  if (unrecorded && !Object.hasOwn(evidence, "standing")) {
    const { standing } = Object.getPrototypeOf(evidence);
    evidence.standing = async (...args) => { const found = await standing.apply(evidence, args); return found && { ...found, missing: [] }; };
    receipts.write = async (receipt) => { await Object.getPrototypeOf(receipts).write.call(receipts, receipt); delete evidence.standing; delete receipts.write; };
  }
  const { ai } = options;
  await packages.markReady(folder, "qa.builder");
  const { checked, prepared } = await packages.prepared(folder);
  const { review } = checked.kind;
  // With nothing recorded there is no screen to attack.
  if (unrecorded) prepared.pack = { ...review, passes: review.passes.map((pass) => ({ ...pass, attacks: undefined })) };
  const originals = Object.fromEntries(checked.snapshot.files);
  options.ai = () => ({ reviewers: () => [{ id: "qa.reviewer", label: "QA reviewer", model: "simulated" }], run: async ({ prompt }) => answer(prompt, originals).text });
  try {
    await reviews.start(folder, prepared, "qa.reviewer");
    await reviews.current?.done;
  } finally { options.ai = ai; }
  await packages.refresh();
  const result = await reviews.of(folder, checked.digest);
  const undone = result.passes.filter(({ state }) => state !== "done");
  if (undone.length || !result.control.found) throw new Error(`The simulated review didn't pass: ${JSON.stringify([undone, result.control])}`);
};
