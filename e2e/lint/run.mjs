// Lint for the staff panel. Reads each page the way a browser does: its scripts, in order, sharing one set of names.
//   npm run lint            fails on anything new
//   npm run lint -- --all   also shows the mistakes that were already there (kept in existing.json)
//   npm run lint -- --prune forgets mistakes that are gone; run it after fixing some
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Linter } from 'eslint';
import globals from 'globals';
import { parse } from 'node-html-parser';
import panel from './rules.mjs';

const ROOT = path.resolve(fileURLToPath(import.meta.url), '../../..');
const LIST = new URL('existing.json', import.meta.url);
const tracked = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' }).split('\n');
const pages = tracked.filter((f) => f.endsWith('.html') && !f.startsWith('e2e/') && fs.existsSync(path.join(ROOT, f)));
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const THIRD_PARTY = /\.min\.js$|(^|\/)style\/js\/(plugin|clockpicker|jquery|xlsx|html5-qrcode)[\w.-]*\.js$/;
// Libraries pages load from the internet, and the names they add.
const LIBRARIES = { jquery: ['$', 'jQuery'], xlsx: ['XLSX'], 'chart.js': ['Chart'], sweetalert: ['Swal'], flatpickr: ['flatpickr'], qrcode: ['Html5Qrcode', 'Html5QrcodeScanner', 'Html5QrcodeSupportedFormats', 'QRCode'] };
// Pages that are open to people without a staff login, on purpose.
const NO_ROLE_CHECK = new Set(['admin/index.html', 'admin/forms/view.html', 'admin/travel/coordinatorLogin.html', 'admin/travel/coordinatorDashboard.html', 'admin/satshrut/createSession.html']);

const linter = new Linter();
const found = new Map();
const add = (rule, file, line, message, text) => found.set(`${rule}|${file}|${line}|${message}`, { rule, file, line, message, text: text.trim() });
const cache = new Map();
const parsed = (name, code) => {
  if (!cache.has(name)) {
    const [bad] = linter.verify(code, [{ languageOptions: { ecmaVersion: 2024, sourceType: 'script' } }], { allowInlineConfig: false }).filter((m) => m.fatal);
    const names = bad ? [] : linter.getSourceCode().scopeManager.globalScope.variables.filter((v) => v.defs.length).map((v) => v.name);
    for (const m of code.matchAll(/\b(?:window|globalThis)\.([A-Za-z_$][\w$]*)\s*=[^=]/g)) names.push(m[1]);
    cache.set(name, { bad, names });
  }
  return cache.get(name);
};

for (const page of pages) {
  const html = read(page);
  const dom = parse(html, { comment: false, blockTextElements: { script: true, style: true } });
  const lineAt = (i) => html.slice(0, i).split('\n').length;
  const scripts = [];
  const known = { ...globals.browser };
  for (const el of dom.querySelectorAll('script, link[href], img[src]')) {
    const src = el.getAttribute('src') ?? el.getAttribute('href');
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (src === undefined) {
      if (!type || /javascript|module/.test(type)) scripts.push({ file: page, from: lineAt(el.range[0]) - 1 + (el.rawText.length ? html.slice(el.range[0], html.indexOf(el.rawText, el.range[0])).split('\n').length - 1 : 0), code: el.rawText, module: type === 'module' });
    } else if (/^(https?:)?\/\//.test(src)) {
      for (const [word, names] of Object.entries(LIBRARIES)) if (src.toLowerCase().includes(word)) for (const n of names) known[n] = 'readonly';
    } else if (!/^(data:|mailto:|tel:|#|\$\{|$)/.test(src)) {
      const file = decodeURIComponent(new URL(src, `http://x/${page}`).pathname.slice(1));
      if (!fs.existsSync(path.join(ROOT, file))) add('missing-file', page, lineAt(el.range[0]), `"${src}" does not exist.`, src);
      else if (el.tagName === 'SCRIPT') scripts.push({ file, from: 0, code: read(file), module: type === 'module' });
    }
  }
  for (const [word, names] of Object.entries(LIBRARIES)) if (scripts.some((s) => s.file.toLowerCase().includes(word))) for (const n of names) known[n] = 'readonly';
  if (scripts.some((s) => s.code.includes('youtube.com/iframe_api'))) known.YT = 'readonly';
  if (scripts.some((s) => /plugin\.js$/.test(s.file))) for (const n of ['$', 'jQuery']) known[n] = 'readonly';
  for (const s of scripts) {
    const { bad, names } = parsed(s.file === page ? `${page}:${s.from}` : s.file, s.code);
    if (bad) add('broken-code', s.file, bad.line + s.from, bad.message, s.code.split('\n')[bad.line - 1] || '');
    for (const n of names) known[n] = 'writable';
  }
  for (const s of scripts.filter((x) => !THIRD_PARTY.test(x.file))) {
    const lines = s.code.split('\n');
    const messages = linter.verify(s.code, [{
      plugins: { panel },
      languageOptions: { ecmaVersion: 2024, sourceType: s.module ? 'module' : 'script', globals: known },
      rules: { 'no-undef': 'error', 'no-dupe-keys': 'error', 'no-const-assign': 'error', 'no-unreachable': 'error', 'panel/escape-typed-text': 'error', 'panel/add-money-as-numbers': 'error', 'panel/india-date': 'error' }
    }], { allowInlineConfig: false, filename: s.file.replace(/\.html$/, '.html.js') });
    for (const m of messages) {
      if (m.fatal) continue;
      const rule = m.ruleId === 'no-undef' ? 'unknown-name' : m.ruleId.replace('panel/', '');
      const message = rule === 'unknown-name' ? `${m.message.replace(/\.$/, '')} on ${page}. Load the file that has it, or fix the name.` : m.message;
      add(rule, s.file, m.line + s.from, message, `${lines[m.line - 1]}${rule === 'unknown-name' ? m.message : ''}`);
    }
  }
  for (const el of dom.querySelectorAll('*')) {
    for (const [attr, value] of Object.entries(el.attributes)) {
      const called = /^on[a-z]+$/.test(attr) && value.trim().match(/^(?:return\s+)?([A-Za-z_$][\w$]*)\s*\(/)?.[1];
      if (called && !(called in known) && !['if', 'for'].includes(called)) add('unknown-name', page, lineAt(el.range[0]), `The ${attr} button calls ${called}(), which no script on this page has.`, `${attr}=${value}`);
    }
  }
  if (page.startsWith('admin/') && html.trim() && !NO_ROLE_CHECK.has(page) && !scripts.some((s) => /\bcheckRoleAccess\(\s*\[/.test(s.code) && !/function checkRoleAccess/.test(s.code))) {
    add('no-role-check', page, 1, 'Anyone with a staff login can visit this page. Add checkRoleAccess([…]).', page);
  }
}

const idOf = (f) => crypto.createHash('sha1').update(`${f.rule}|${f.file}|${f.text.replace(/\s+/g, ' ')}`).digest('hex').slice(0, 10);
const existing = fs.existsSync(LIST) ? JSON.parse(fs.readFileSync(LIST)) : {};
const left = structuredClone(existing);
const fresh = [];
const kept = {};
const all = [...found.values()].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
for (const f of all) {
  const id = idOf(f);
  const old = left[f.rule]?.[f.file];
  const at = old ? old.indexOf(id) : -1;
  if (at === -1) fresh.push(f);
  else {
    old.splice(at, 1);
    ((kept[f.rule] ??= {})[f.file] ??= []).push(id);
  }
}
if (process.argv.includes('--first')) {
  for (const f of all) ((kept[f.rule] ??= {})[f.file] ??= []).push(idOf(f));
  fresh.length = 0;
}
if (process.argv.includes('--prune') || process.argv.includes('--first')) fs.writeFileSync(LIST, `${JSON.stringify(kept, null, 1)}\n`);
const count = (o) => Object.values(o).flatMap((x) => Object.values(x)).flat().length;
const show = process.argv.includes('--all') ? all : fresh;
for (const f of show) {
  console.log(`${f.file}:${f.line}  ${f.message}  [${f.rule}]`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error file=${f.file},line=${f.line},title=${f.rule}::${f.message}`);
}
const gone = count(existing) - count(kept);
console.log(`\n${pages.length} pages checked: ${fresh.length} new, ${count(kept)} from before${gone > 0 && !process.argv.includes('--prune') ? `, ${gone} fixed (npm run lint -- --prune forgets them)` : ''}.`);
process.exitCode = fresh.length ? 1 : 0;
