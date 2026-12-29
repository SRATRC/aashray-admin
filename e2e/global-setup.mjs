import fs from 'node:fs';
import path from 'node:path';
import { BACKEND, OUT, installBackend } from './backend.mjs';

export default async function setup() {
  installBackend();
  // Starts the private database once, before the workers all ask for it at the same moment.
  const { mysqlServer } = await import(`${BACKEND}/e2e/mysql.mjs`);
  await mysqlServer();
  fs.rmSync(path.join(OUT, 'coverage'), { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT, 'coverage'), { recursive: true });
}
