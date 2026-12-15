const { test } = require("node:test");
const assert = require("node:assert");

const { findCountMismatches } = require("../scripts/import/check");

const counts = (overrides = {}) => ({
    users: 10, chatrooms: 5, participations: 8, channels: 6, invitations: 3, messages: 20, message_media: 4, ...overrides,
});

test("findCountMismatches: conteggi uguali, nessuna differenza", () => {
    assert.deepStrictEqual(findCountMismatches(counts(), counts()), []);
});

test("findCountMismatches: una tabella con un conteggio diverso", () => {
    assert.deepStrictEqual(findCountMismatches(counts(), counts({ channels: 5 })), ["channels"]);
    assert.deepStrictEqual(findCountMismatches(counts(), counts({ messages: 21 })), ["messages"]);
});

test("findCountMismatches: più tabelle diverse, nell'ordine delle tabelle", () => {
    assert.deepStrictEqual(
        findCountMismatches(counts(), counts({ message_media: 0, users: 9, invitations: 4 })),
        ["users", "invitations", "message_media"]
    );
});

test("findCountMismatches: un conteggio mancante o non numerico conta come differenza", () => {
    const actual = counts();
    delete actual.chatrooms;

    assert.deepStrictEqual(findCountMismatches(counts(), actual), ["chatrooms"]);
    assert.deepStrictEqual(findCountMismatches(counts(), counts({ users: "10" })), ["users"]);
    assert.deepStrictEqual(findCountMismatches(counts(), counts({ users: undefined })), ["users"]);
});

test("findCountMismatches: zero e zero sono uguali (database ancora vuoto)", () => {
    const zeros = counts({ users: 0, chatrooms: 0, participations: 0, channels: 0, invitations: 0, messages: 0, message_media: 0 });

    assert.deepStrictEqual(findCountMismatches(zeros, zeros), []);
});

test("findCountMismatches: contano solo le 7 tabelle: una voce in più, da una parte o dall'altra, si ignora", () => {
    assert.deepStrictEqual(findCountMismatches(counts(), { ...counts(), extra: 99 }), []);
    assert.deepStrictEqual(findCountMismatches({ ...counts(), extra: 1 }, counts()), []);
});
