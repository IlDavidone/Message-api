const { test } = require("node:test");
const assert = require("node:assert");
const { toMysqlId } = require("../repositories/helpers");

test("toMysqlId accetta un intero positivo, come numero o come stringa", () => {
    assert.strictEqual(toMysqlId(1), 1);
    assert.strictEqual(toMysqlId("1"), 1);
    assert.strictEqual(toMysqlId("42"), 42);
});

test("toMysqlId restituisce null per valori che non sono interi", () => {
    assert.strictEqual(toMysqlId("abc"), null);
    assert.strictEqual(toMysqlId("12abc"), null);
    assert.strictEqual(toMysqlId(""), null);
    assert.strictEqual(toMysqlId("1.5"), null);
    assert.strictEqual(toMysqlId(1.5), null);
    assert.strictEqual(toMysqlId(null), null);
    assert.strictEqual(toMysqlId(undefined), null);
});

test("toMysqlId restituisce null per zero e per i negativi, come numero", () => {
    assert.strictEqual(toMysqlId(0), null);
    assert.strictEqual(toMysqlId(-1), null);
});

test("toMysqlId restituisce null per la stringa \"0\": la prima riga ha id 1, quindi 0 non è un id valido", () => {
    assert.strictEqual(toMysqlId("0"), null);
});

test("toMysqlId restituisce null per \"00\" e \"000\" (stesso valore di 0)", () => {
    assert.strictEqual(toMysqlId("00"), null);
    assert.strictEqual(toMysqlId("000"), null);
});
