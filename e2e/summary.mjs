// After a run: names flaky tests, and lists the panel functions that no test ran.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PANEL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.resolve(PANEL, 'e2e', process.env.E2E_OUT || '.out');

export default class Summary {
  flaky = [];
  total = 0;
  onBegin(_, suite) {
    this.files = new Set(suite.allTests().map((t) => t.location.file));
  }
  onTestEnd(test, result) {
    if (result.status === 'passed' && result.retry > 0) this.flaky.push(test.titlePath().slice(3).join(' > '));
  }
  onEnd() {
    const say = (title, lines) => {
      console.log(`\n${title}\n${lines.map((l) => `- ${l}`).join('\n')}`);
      if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `<details><summary>${title}</summary>\n\n${lines.map((l) => `- ${l}`).join('\n')}\n</details>\n\n`);
    };
    if (this.flaky.length) say('Flaky: failed, then passed', this.flaky);
    if (process.env.GITHUB_ACTIONS) for (const t of this.flaky) console.log(`::warning title=Flaky test::Failed, then passed on the second try: ${t}`);
    if (this.files.size === fs.readdirSync(new URL('tests', import.meta.url)).filter((f) => f.endsWith('.mjs')).length) {
      const { ran, all, untested } = coverage();
      say(`Tests ran ${ran} of the panel's ${all} named functions. Not run by any test:`, untested);
    }
  }
}

/** Joins what every test ran. A function counts as run when any test called it at least once. */
export function coverage() {
  const counts = {};
  for (const f of fs.readdirSync(path.join(OUT, 'coverage'))) {
    for (const [file, functions] of Object.entries(JSON.parse(fs.readFileSync(path.join(OUT, 'coverage', f))).files)) {
      const into = (counts[file] ??= {});
      for (const [id, n] of Object.entries(functions)) into[id] = Math.max(into[id] || 0, n);
    }
  }
  const untested = [];
  let ran = 0;
  let all = 0;
  const files = execFileSync('git', ['ls-files', 'admin', 'style/js', 'index.js'], { cwd: PANEL, encoding: 'utf8' }).split('\n');
  for (const file of files.filter((f) => /\.(js|html)$/.test(f) && !/\.min\.js$|plugin\.js|clockpicker/.test(f) && fs.existsSync(path.join(PANEL, f)))) {
    const seen = counts[`/${file}`];
    const named = seen ? Object.entries(seen).filter(([id]) => /^[A-Za-z_$][\w$]*@/.test(id)) : [];
    if (!seen) {
      const names = [...fs.readFileSync(path.join(PANEL, file), 'utf8').matchAll(/function\s+([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => [m[1], 0]);
      named.push(...names);
    }
    const missed = named.filter(([, n]) => !n).map(([id]) => id.split('@')[0]);
    all += named.length;
    ran += named.length - missed.length;
    if (missed.length) untested.push(`${file}: ${[...new Set(missed)].join(', ')}`);
  }
  return { ran, all, untested };
}

if (process.argv[1]?.endsWith('summary.mjs')) {
  const { ran, all, untested } = coverage();
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Tests ran ${ran} of the panel's ${all} named functions.\n\n<details><summary>Not run by any test</summary>\n\n${untested.map((l) => `- ${l}`).join('\n')}\n</details>\n`);
  console.log(untested.filter((l) => l.includes(process.argv[2] || '')).join('\n'));
  console.log(`\n${ran} of ${all} named functions ran`);
}
