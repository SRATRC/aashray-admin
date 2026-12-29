// Every backend address written anywhere in the panel must exist in the backend, with the right method.
// This also catches a backend change that renames or removes something the panel still uses.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '../test.mjs';
import { PANEL } from '../backend.mjs';

// Already broken when this check was added. Fixed one? Delete its line.
const KNOWN = [
  'card/update/*', // the Update button on the old card details page; card staff use Update Card instead
  'stay/fetch_flat_bookings', // old flat bookings page; no menu links to it
  'utsav/uploadRoomNo' // old room upload page; replaced by System Room Allocation
];

const BASE = { 'CONFIG.basePath': '/api/v1/admin', 'CONFIG.baseUrl': '/api/v1', baseUrl: '/api/v1', 'apiBase()': '/api/v1/admin/utsav' };

/** Reads `${CONFIG.basePath}/stay/${id}?x=1` as /api/v1/admin/stay/* */
function addresses(file) {
  const code = fs.readFileSync(path.join(PANEL, file), 'utf8');
  const list = [];
  for (const m of code.matchAll(/`\$\{\s*(CONFIG\.basePath|CONFIG\.baseUrl|baseUrl|apiBase\(\))\s*\}|\b(CONFIG\.basePath|CONFIG\.baseUrl)\s*\+\s*['"]/g)) {
    let i = m.index + m[0].length;
    let address = BASE[m[1] || m[2]];
    const end = m[1] ? '`' : code[i - 1];
    for (; i < code.length && ![end, '?'].includes(code[i]); i++) {
      if (code[i] === '$' && code[i + 1] === '{') {
        for (let depth = 0; i < code.length; i++) {
          if (code[i] === '{') depth++;
          else if (code[i] === '}' && --depth === 0) break;
        }
        address += '*';
      } else address += code[i];
    }
    if (/^['"]\s*\+/.test(code.slice(i, i + 4))) address += '**'; // 'a/' + id + '/b': only the start is known
    const method = code.slice(i, i + 260).split('fetch(')[0].match(/method:\s*['"](\w+)['"]/)?.[1];
    list.push({ where: `${file}:${code.slice(0, m.index).split('\n').length}`, method, path: address });
  }
  return list;
}

/** "*" stands for one unknown part, and for an unknown ending when it is glued to a word, as in /bookings* */
function fits(asked, route) {
  if (asked.method && ![asked.method, 'ANY'].includes(route.method)) return false;
  const a = asked.path.split('/').filter(Boolean);
  const r = route.path.split('/').filter(Boolean);
  const unknownEnd = a.at(-1).endsWith('*') && a.at(-1) !== '*';
  if (unknownEnd ? r.length < a.length - 1 : r.length !== a.length) return false;
  return a.every((part, i) => {
    if (part === '*' || r[i]?.startsWith(':')) return true;
    if (part.endsWith('*')) return !r[i] || r[i].startsWith(part.replace(/\*+$/, ''));
    return part === r[i];
  });
}

test('every backend address in the panel exists', async ({ stack }) => {
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'admin', 'style/js', 'index.js'], { cwd: PANEL, encoding: 'utf8' })
    .split('\n').filter((f) => /\.(js|html)$/.test(f) && !f.endsWith('config.js') && fs.existsSync(path.join(PANEL, f)));
  const routes = await stack.control('GET /routes');
  const used = files.flatMap(addresses).filter((a) => !Object.values(BASE).includes(a.path));
  expect(used.length, 'addresses were found').toBeGreaterThan(200);
  const missing = used.filter((a) => !routes.some((r) => fits(a, r))).map((a) => `${a.method || ''} ${a.path}  (${a.where})`.trim());
  expect(missing.filter((m) => !KNOWN.some((k) => m.includes(k)))).toEqual([]);
});
