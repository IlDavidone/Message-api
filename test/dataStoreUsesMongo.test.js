const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert");

const { usesMongo } = require("../repositories/dataStore");

// Ogni test imposta DATA_STORE da solo e alla fine si rimette il valore che c'era prima.
let previous;

beforeEach(() => {
  previous = process.env.DATA_STORE;
});

afterEach(() => {
  if (previous === undefined) {
    delete process.env.DATA_STORE;
  } else {
    process.env.DATA_STORE = previous;
  }
});

test("usesMongo è vero con DATA_STORE=mongo", () => {
  process.env.DATA_STORE = "mongo";

  assert.strictEqual(usesMongo(), true);
});

test("usesMongo è vero se DATA_STORE non è impostato (il valore di partenza è mongo)", () => {
  delete process.env.DATA_STORE;

  assert.strictEqual(usesMongo(), true);
});

test("usesMongo è falso con DATA_STORE=mysql", () => {
  process.env.DATA_STORE = "mysql";

  assert.strictEqual(usesMongo(), false);
});

test("usesMongo lancia un errore con un valore non valido, come readDataStore", () => {
  process.env.DATA_STORE = "mysqll";

  assert.throws(() => usesMongo(), /DATA_STORE non valido/);
});
