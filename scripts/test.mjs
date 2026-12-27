/**
 * `npm test`: every offline suite in src/services/__manual__, in Node. No key,
 * no network, no browser. Add a suite by exporting `test...Offline`,
 * `test...Reducer`, `testMerge` or `testScenario` that returns true, or
 * `{ failed: 0 }`, when it passes.
 *
 * Vite loads the modules because some import JSX and `?url` assets.
 */
import { readdirSync } from 'node:fs';
import { createServer } from 'vite';

const DIR = 'src/services/__manual__';
const SUITE = /^test(\w*Offline|\w*Reducer|Merge|Scenario)$/;

// Methods sit on the prototype because two suites patch them there to fake a full disk.
const items = new Map();
class Storage {
  getItem(key) {
    return items.get(String(key)) ?? null;
  }
  setItem(key, value) {
    items.set(String(key), String(value));
  }
  removeItem(key) {
    items.delete(String(key));
  }
  key(index) {
    return [...items.keys()][index] ?? null;
  }
  clear() {
    items.clear();
  }
  get length() {
    return items.size;
  }
}
Object.defineProperty(globalThis, 'Storage', { value: Storage, configurable: true, writable: true });
Object.defineProperty(globalThis, 'localStorage', { value: new Storage(), configurable: true, writable: true });
globalThis.window = globalThis;

const server = await createServer({
  cacheDir: 'node_modules/.vite-test',
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  appType: 'custom',
  optimizeDeps: { noDiscovery: true, include: [] },
  logLevel: 'error',
});

const print = console.log;
let ran = 0;
let failed = 0;

for (const file of readdirSync(DIR).filter((name) => name.endsWith('.manual.js'))) {
  const suites = await server.ssrLoadModule(`/${DIR}/${file}`);
  for (const name of Object.keys(suites).filter((key) => SUITE.test(key))) {
    // The suites narrate every assertion, so their output shows only on failure.
    const lines = [];
    const real = { ...console };
    for (const method of ['log', 'info', 'warn', 'error', 'table', 'group', 'groupCollapsed', 'groupEnd']) {
      console[method] = (...args) => lines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    }
    let ok = false;
    try {
      const result = await suites[name]();
      ok = result === true || result?.failed === 0;
    } catch (err) {
      lines.push(err?.stack ?? String(err));
    } finally {
      Object.assign(console, real);
      localStorage.clear();
    }
    ran += 1;
    if (!ok) failed += 1;
    print(`${ok ? 'ok  ' : 'FAIL'} ${file.replace('.manual.js', '')} ${name}`);
    if (!ok) print(lines.filter((line) => !/^\s*PASS\b/.test(line)).join('\n'));
  }
}

await server.close();
print(failed ? `\n${failed} of ${ran} suites failed` : `\n${ran} suites passed`);
process.exit(failed || ran === 0 ? 1 : 0);
