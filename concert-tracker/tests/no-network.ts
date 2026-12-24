/**
 * Tests ask nobody outside: one that forgot its stand-in fails, and doesn't write to a real provider. The
 * code under test takes the refusal for an outage, and the test may end with process.exit(0): so it fails
 * at its very end. run.ts loads this before each unit test, require-test-db.ts for those with a database.
 */
const real = globalThis.fetch;
let refused = false;
process.on('exit', () => { if (refused) process.exitCode = 1; });
globalThis.fetch = (input, init) => {
  const { hostname } = new URL(input instanceof Request ? input.url : input);
  if (hostname === 'localhost' || hostname === '127.0.0.1') return real(input, init);
  console.error(`REFUSED: a test asked ${hostname}`);
  refused = true;
  return Promise.reject(new Error(`a test must not ask ${hostname}`));
};

export {};
