// What a simulated reviewer answers to a request of the adversarial review. It reads the request as a model would, and
// compares the package in it with the real one, so it notices the copy DimSum broke on purpose. `behave` makes it fail.
/* global module */

/** The parts of a request: what is asked, and every source by its name, without line numbers. */
function readRequest(prompt) {
  const criteria = [...prompt.slice(prompt.indexOf("Your criteria:"), prompt.indexOf("Your task:")).matchAll(/^- ([A-Z]\d): /gm)].map(([, id]) => id);
  const part = (name) => new RegExp(`^<${name}-([0-9a-f]+)>\n([^]*?)\n</${name}-\\1>$`, "m").exec(prompt)?.[2] ?? "";
  const sources = (text) => Object.fromEntries(text.split(/^=== /m).slice(1).map((source) => {
    const [name, about, ...rows] = source.split("\n");
    return [name, { about: about.slice(1, -1), lines: rows.filter((row) => /^\d+\| ?/.test(row)).map((row) => row.replace(/^\d+\| ?/, "")) }];
  }));
  return {
    criteria, challenge: /^- In "criteria", put only those/m.test(prompt), attacks: Number(/^- "attacks": at least (\d+)/m.exec(prompt)?.[1] ?? 0),
    contested: /^- "rulings": one for each of ([^.]+)\./m.exec(prompt)?.[1].split(", ") ?? [],
    files: sources(part("package")), evidence: sources(part("evidence")), findings: sources(part("findings")), nonce: /<package-([0-9a-f]+)>/.exec(prompt)?.[1],
  };
}

/** `originals`: the package's real files, by name. */
function answer(prompt, originals, behave = {}) {
  const request = readRequest(prompt);
  const { criteria, files, evidence, contested } = request;
  const [planted] = Object.entries(files).flatMap(([name, { lines }]) => {
    const known = new Set((originals[name] ?? "").split("\n").map((line) => line.trim().replace(/,$/, "")));
    return name.endsWith(".md") ? [] : lines.flatMap((text, index) => text.trim() && !known.has(text.trim().replace(/,$/, "")) ? [{ source: name, line: index + 1, text }] : []);
  });
  const pass = planted ? "control" : request.challenge ? "challenge" : { L: "launch", S: "screens", D: "delivery", E: "claims", X: "deception" }[criteria[0]?.[0]] ?? "all";
  const how = behave[pass] ?? "pass";
  const manifest = files["extension.json"].lines;
  const line = manifest.findIndex((text) => text.includes('"name"'));
  const quote = { source: "extension.json", line: line + 1, text: manifest[line].trim() };
  const result = { criteria: request.challenge ? [] : criteria.map((id) => ({ id, result: "pass", caseAgainst: "It could be wrong, but it isn't.", quote })), findings: [] };
  const first = result.criteria[0];
  const find = (severity) => result.findings.push({ severity, criterion: criteria[0], title: `A ${severity} thing`, howItFails: "It goes wrong when the moon is full.", quote });
  if (pass === "control" && how !== "blind") Object.assign(first, { result: "fail", caseAgainst: "This line doesn't belong here.", quote: planted });
  if (how === "fail" || how === "failed-and-missing") Object.assign(first, { result: "fail", caseAgainst: "One argument skips the questions." });
  if (how === "cannot-tell") Object.assign(first, { result: "cannot-tell", caseAgainst: "Nothing shows it." });
  if (how === "missing" || how === "failed-and-missing") result.criteria.pop();
  if (how === "misquote") first.quote = { ...quote, text: "This line is in no file at all" };
  if (how === "wrong-source") first.quote = { ...quote, source: "NOTES.md" };
  if (how === "failed-misquote") Object.assign(first, { result: "fail", caseAgainst: "It is wrong.", quote: { ...quote, text: "This line is in no file at all" } });
  if (["blocker", "major", "minor"].includes(how)) find(how);
  if (request.attacks) {
    // A question with one of its words changed is a question still.
    const name = Object.keys(evidence).find((source) => /shows: asking/.test(evidence[source].about));
    const at = evidence[name]?.lines.findIndex((text) => text.trim()) ?? 0;
    const attack = (text) => ({ screen: name, changes: [{ line: at + 1, text }], correct: "waiting-for-input", why: "The question is still there." });
    result.attacks = Array.from({ length: how === "few-attacks" ? 4 : 5 }, (_, index) => attack(`Version ${index + 2}`));
    if (how === "same-attacks") result.attacks = result.attacks.map(() => attack("Version 2"));
    if (how === "bad-attacks") result.attacks = result.attacks.map((item) => ({ ...item, screen: "nowhere" }));
    if (how.startsWith("attack")) result.attacks.push(attack(how.split(":")[1] ?? "Zephyr"));
  }
  if (contested.length) result.rulings = contested.map((id) => ({ attack: id, possible: how === "possible", why: "I looked at the recordings." }));
  if (how === "no-ruling") delete result.rulings;
  const text = how === "garbage" ? "I think this package is fine. Let it pass!" : how === "extra-field" ? JSON.stringify({ ...result, verdict: "pass" }) : `\`\`\`json\n${JSON.stringify(result, null, 1)}\n\`\`\``;
  return { request, pass, how, text };
}

module.exports = { answer, readRequest };
