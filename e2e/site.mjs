// Serves the staff panel exactly as it is, except that its server address points at the test backend.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PANEL } from './backend.mjs';

const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.ico': 'image/x-icon'
};

export function servePanel(port, backendUrl) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    let file = path.join(PANEL, decodeURIComponent(url.pathname));
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!file.startsWith(PANEL) || !fs.existsSync(file)) return res.writeHead(404).end('not found');
    let body = fs.readFileSync(file);
    if (url.pathname === '/style/js/config.js') {
      const local = String(body).replace(/^const baseUrl = .*$/m, `const baseUrl = '${backendUrl}/api/v1';`);
      if (!local.includes(backendUrl)) throw new Error('Could not point the panel at the test backend');
      body = local;
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    // A page waits a moment, so the page before it can still say which functions it ran (see countFunctions in test.mjs).
    if (file.endsWith('.html')) setTimeout(() => res.end(body), 30);
    else res.end(body);
  });
  return new Promise((ok) => server.listen(port, '127.0.0.1', () => ok(server)));
}

// Pages load these from the internet. Tests use local copies, so a run never depends on somebody else's server.
const pkg = (name, file) => path.join(path.dirname(fileURLToPath(import.meta.url)), 'node_modules', name, file);
const LIBRARIES = [
  [/jquery(\.min)?\.js|jquery-[\d.]+(\.min)?\.js/, () => pkg('jquery', 'dist/jquery.min.js')],
  [/xlsx-js-style/, () => pkg('xlsx-js-style', 'dist/xlsx.bundle.js')],
  [/xlsx.*\.js/, () => pkg('xlsx', 'dist/xlsx.full.min.js')],
  [/html5-qrcode/, () => pkg('html5-qrcode', 'html5-qrcode.min.js')],
  [/sweetalert2/, () => pkg('sweetalert2', 'dist/sweetalert2.all.min.js')],
  [/flatpickr.*\.css/, () => pkg('flatpickr', 'dist/flatpickr.min.css')],
  [/flatpickr/, () => pkg('flatpickr', 'dist/flatpickr.min.js')],
  [/chart\.js/, () => pkg('chart.js', 'dist/chart.umd.js')]
];
const COSMETIC = /fonts\.(googleapis|gstatic)\.com|font-?awesome|\.(png|jpe?g|svg|webp)(\?|$)|youtube|ytimg|qrserver/i;

export async function answerOutside(context, refused) {
  await context.route((url) => !['127.0.0.1', 'localhost'].includes(url.hostname), (route) => {
    const url = route.request().url();
    const lib = LIBRARIES.find(([match]) => match.test(url));
    if (lib) return route.fulfill({ path: lib[1](), contentType: /\.css/.test(url) ? 'text/css' : 'text/javascript' });
    if (COSMETIC.test(url)) return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
    refused.push(url);
    return route.abort();
  });
}
