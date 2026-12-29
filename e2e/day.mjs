// Every test lives on the same made-up day, 12 January 2027 from 10:00 in India: the backend, the browser and the test itself.
// So a test cannot pass today and fail next month. E2E_DAY=2027-03-31 picks another day, E2E_DAY=today the real one.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BACKEND } from './backend.mjs';

const { startOf } = await import(pathToFileURL(path.join(BACKEND, 'e2e/stack.mjs')).href);
export const offset = startOf();

const shift = (ms) => {
  const Real = Date;
  globalThis.Date = class Date extends Real {
    constructor(...args) {
      if (args.length) super(...args);
      else super(Real.now() + ms);
    }
    static now() {
      return Real.now() + ms;
    }
  };
};
shift(offset);
export const shiftBrowser = (context) => context.addInitScript(shift, offset);
