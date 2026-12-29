// Finds the backend code the tests run against and gives access to its test stack.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PANEL = path.resolve(HERE, '..');
/** Where a run leaves its reports. Two runs at the same time need E2E_OUT and E2E_PORT to stay apart. */
export const OUT = path.resolve(HERE, process.env.E2E_OUT || '.out');
export const PORT = Number(process.env.E2E_PORT || 9100);

export const BACKEND = (() => {
  const places = [process.env.AASHRAY_BACKEND, path.join(PANEL, 'backend'), path.join(PANEL, '../aashray-backend'), path.join(PANEL, '../ci-be')];
  const found = places.filter(Boolean).find((p) => fs.existsSync(path.join(p, 'e2e/stack.mjs')));
  if (!found) {
    throw new Error('Cannot find the backend. Put aashray-backend next to this project, or set AASHRAY_BACKEND to its folder.');
  }
  return path.resolve(found);
})();

export function installBackend() {
  if (!fs.existsSync(path.join(BACKEND, 'node_modules/mysql2'))) {
    execFileSync('npm', ['ci', '--no-audit', '--no-fund'], { cwd: BACKEND, stdio: 'inherit' });
  }
}

export const startStack = async (options) =>
  (await import(pathToFileURL(path.join(BACKEND, 'e2e/stack.mjs')).href)).startStack(options);
