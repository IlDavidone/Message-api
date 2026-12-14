const { test } = require("node:test");
const assert = require("node:assert");

const { assertImportTarget } = require("../scripts/importazione/guard");

const emptyCounts = () => ({
    users: 0,
    chatrooms: 0,
    participations: 0,
    channels: 0,
    invitations: 0,
    messages: 0,
    message_media: 0,
});

test("assertImportTarget accetta message_api_import con tutte le tabelle vuote", () => {
    assert.doesNotThrow(() => assertImportTarget("message_api_import", emptyCounts()));
});

test("assertImportTarget rifiuta message_api e message_api_test, anche con le tabelle vuote", () => {
    for (const name of ["message_api", "message_api_test", "messageapi", "verifica"]) {
        assert.throws(() => assertImportTarget(name, emptyCounts()), /message_api_import/, "nome: " + name);
    }
});

test("assertImportTarget rifiuta un nome mancante o con le maiuscole", () => {
    for (const name of [undefined, null, "", "Message_Api_Import", " message_api_import", "message_api_import "]) {
        assert.throws(() => assertImportTarget(name, emptyCounts()), /message_api_import/, "nome: " + JSON.stringify(name));
    }
});

test("assertImportTarget controlla il nome prima delle tabelle: nome sbagliato con tabelle piene dà l'errore sul nome", () => {
    const counts = { ...emptyCounts(), users: 5 };

    assert.throws(() => assertImportTarget("message_api", counts), /message_api_import/);
});

test("assertImportTarget rifiuta una tabella con righe e dice quale", () => {
    for (const table of Object.keys(emptyCounts())) {
        const counts = { ...emptyCounts(), [table]: 1 };

        assert.throws(() => assertImportTarget("message_api_import", counts), new RegExp(table), "tabella: " + table);
    }
});

test("assertImportTarget rifiuta se manca il conteggio di una tabella (non la considera vuota)", () => {
    for (const table of Object.keys(emptyCounts())) {
        const counts = emptyCounts();
        delete counts[table];

        assert.throws(() => assertImportTarget("message_api_import", counts), new RegExp(table), "senza: " + table);
    }
});

test("assertImportTarget rifiuta un conteggio che non è un intero (null, testo, negativo, decimale)", () => {
    for (const bad of [null, undefined, "0", NaN, -1, 0.5]) {
        const counts = { ...emptyCounts(), messages: bad };

        assert.throws(() => assertImportTarget("message_api_import", counts), /messages/, "valore: " + String(bad));
    }
});

test("assertImportTarget rifiuta i conteggi mancanti del tutto", () => {
    for (const counts of [undefined, null, {}]) {
        assert.throws(() => assertImportTarget("message_api_import", counts), Error, "conteggi: " + JSON.stringify(counts));
    }
});
