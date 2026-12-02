// `npm audit --audit-level=high` with a short list of advisories we have reviewed and accepted for now. Any other high or
// critical advisory still fails. Each entry says why it is accepted and when to remove it; delete entries as soon as the fix
// lands, and delete this script (back to plain `npm audit --audit-level=high` in CI) once the list is empty.
import { spawnSync } from 'node:child_process';

const ACCEPTED = {
  // tar <=8.0.1. Only tar 8 is patched, but electron-builder (app-builder-lib) and node-gyp still require tar ^7, and tar 8
  // drops the streaming `extract()` and `onwarn` that node-gyp uses when rebuilding node-pty. Build-time only: tar unpacks
  // the Electron and Node headers those tools download from their official servers; the app never runs it.
  // Remove when electron-builder and node-gyp accept tar 8: https://github.com/neb636/DimSum/issues/95
  tar: [
    'GHSA-25mm-r35j-6hgm', 'GHSA-mhqm-9wj8-w7r4', 'GHSA-jmj2-9c5q-vw73', 'GHSA-hqgx-p3r3-2cfg', 'GHSA-gvrf-jx37-rjv5',
    'GHSA-6wwr-g865-f46r', 'GHSA-4pf9-5fpx-xmr6', 'GHSA-3wwj-8j6r-q339', 'GHSA-98v3-7xjr-fg83', 'GHSA-wpwg-r92p-fjjh',
    'GHSA-rgjp-p5j7-w36x', 'GHSA-qv2w-fc3h-pm27', 'GHSA-p96f-8xj2-g85p', 'GHSA-mpg7-vg3p-wc3m', 'GHSA-ffhw-4r4q-5cwv',
    'GHSA-7c32-79xj-j3jp', 'GHSA-72fp-85cc-g945', 'GHSA-xm6h-2993-3ch9', 'GHSA-9hmx-4f52-v64x',
  ],
};
const FAILING = new Set(['high', 'critical']);

const run = spawnSync('npm', ['audit', '--json'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
let report;
try {
  report = JSON.parse(run.stdout);
} catch {
  console.error(run.stdout, run.stderr);
  console.error('npm audit did not return a JSON report.');
  process.exit(1);
}
if (report.error) {
  console.error(report.error);
  process.exit(1);
}

const failing = [];
const accepted = [];
for (const [name, vuln] of Object.entries(report.vulnerabilities ?? {})) {
  // String entries point at another vulnerable package, which is listed and checked on its own.
  for (const advisory of vuln.via.filter((via) => typeof via === 'object')) {
    if (!FAILING.has(advisory.severity)) continue;
    const id = advisory.url.split('/').pop();
    const line = `${advisory.severity}  ${name} ${advisory.range}  ${id}  ${advisory.title}`;
    (ACCEPTED[name]?.includes(id) ? accepted : failing).push(line);
  }
}

if (accepted.length) console.log(`Accepted (see scripts/audit.mjs):\n  ${accepted.join('\n  ')}\n`);
if (failing.length) {
  console.error(`High or critical advisories:\n  ${failing.join('\n  ')}\n\nRun \`npm audit\` for details.`);
  process.exit(1);
}
console.log('npm audit: no unaccepted high or critical advisories.');
