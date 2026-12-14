const { test } = require("node:test");
const assert = require("node:assert");

const { getChannelDiscardReason, planChannels } = require("../scripts/import/channels");

const chatrooms = () => new Set(["c1", "c2"]);

const channel = (id, overrides = {}) => ({
    _id: id,
    chatroomId: "c1",
    name: "generale",
    forAdmin: false,
    creationDate: new Date("2026-01-01T10:00:00Z"),
    ...overrides,
});

// --- getChannelDiscardReason: controlla un canale solo ---

test("getChannelDiscardReason: un canale valido non ha motivi di scarto", () => {
    assert.strictEqual(getChannelDiscardReason(channel("a"), chatrooms()), null);
});

test("getChannelDiscardReason: nome mancante o vuoto", () => {
    assert.strictEqual(getChannelDiscardReason(channel("a", { name: undefined }), chatrooms()), "nome_mancante");
    assert.strictEqual(getChannelDiscardReason(channel("a", { name: null }), chatrooms()), "nome_mancante");
    assert.strictEqual(getChannelDiscardReason(channel("a", { name: "" }), chatrooms()), "nome_mancante");
    assert.strictEqual(getChannelDiscardReason(channel("a", { name: 42 }), chatrooms()), "nome_mancante");
});

test("getChannelDiscardReason: chatroom non importata o mancante", () => {
    assert.strictEqual(getChannelDiscardReason(channel("a", { chatroomId: "c9" }), chatrooms()), "chatroom_non_importata");
    assert.strictEqual(getChannelDiscardReason(channel("a", { chatroomId: undefined }), chatrooms()), "chatroom_non_importata");
});

test("getChannelDiscardReason: data di creazione mancante o non valida", () => {
    assert.strictEqual(getChannelDiscardReason(channel("a", { creationDate: undefined }), chatrooms()), "data_creazione_mancante");
    assert.strictEqual(getChannelDiscardReason(channel("a", { creationDate: "2026-01-01" }), chatrooms()), "data_creazione_mancante");
    assert.strictEqual(getChannelDiscardReason(channel("a", { creationDate: new Date("non è una data") }), chatrooms()), "data_creazione_mancante");
});

test("getChannelDiscardReason: nome sopra i 255 caratteri (255 va bene, 256 no)", () => {
    assert.strictEqual(getChannelDiscardReason(channel("a", { name: "x".repeat(255) }), chatrooms()), null);
    assert.strictEqual(getChannelDiscardReason(channel("a", { name: "x".repeat(256) }), chatrooms()), "valore_troppo_lungo");
});

test("getChannelDiscardReason: se i problemi sono due vale il primo (nome, chatroom, data, lunghezza)", () => {
    assert.strictEqual(getChannelDiscardReason(channel("a", { name: "", chatroomId: "c9" }), chatrooms()), "nome_mancante");
    assert.strictEqual(getChannelDiscardReason(channel("a", { chatroomId: "c9", creationDate: undefined }), chatrooms()), "chatroom_non_importata");
    assert.strictEqual(getChannelDiscardReason(channel("a", { creationDate: undefined, name: "x".repeat(300) }), chatrooms()), "data_creazione_mancante");
});

// --- planChannels: tutti i canali ---

test("planChannels importa i canali validi con i campi che servono a MySQL", () => {
    const plan = planChannels([channel("a", { chatroomId: "c2", name: "avvisi", forAdmin: true })], chatrooms());

    assert.deepStrictEqual(plan.toImport, [
        { mongoId: "a", chatroomMongoId: "c2", name: "avvisi", forAdmin: true, createdAt: new Date("2026-01-01T10:00:00Z") },
    ]);
    assert.deepStrictEqual(plan.discarded, {});
});

test("planChannels: forAdmin mancante diventa falso, e solo true è vero", () => {
    const plan = planChannels(
        [
            channel("a", { name: "uno", forAdmin: undefined }),
            channel("b", { name: "due", forAdmin: "true" }),
            channel("c", { name: "tre", forAdmin: true }),
        ],
        chatrooms()
    );

    assert.deepStrictEqual(plan.toImport.map((c) => [c.name, c.forAdmin]), [["uno", false], ["due", false], ["tre", true]]);
});

test("planChannels scarta e conta per motivo, e il totale torna", () => {
    const input = [
        channel("a"),
        channel("b", { chatroomId: "c9", name: "x" }),
        channel("c", { chatroomId: "c8", name: "y" }),
        channel("d", { name: "" }),
        channel("e", { name: "ok", creationDate: undefined }),
    ];
    const plan = planChannels(input, chatrooms());

    assert.deepStrictEqual(plan.toImport.map((c) => c.mongoId), ["a"]);
    assert.deepStrictEqual(plan.discarded, { chatroom_non_importata: 2, nome_mancante: 1, data_creazione_mancante: 1 });
    assert.strictEqual(plan.toImport.length + Object.values(plan.discarded).reduce((s, n) => s + n, 0), input.length);
});

test("planChannels: stesso nome nella stessa chatroom (maiuscole comprese) tiene il più vecchio", () => {
    const plan = planChannels(
        [
            channel("nuovo", { name: "Generale", creationDate: new Date("2026-03-01T00:00:00Z") }),
            channel("vecchio", { name: "generale", creationDate: new Date("2026-02-01T00:00:00Z") }),
        ],
        chatrooms()
    );

    assert.deepStrictEqual(plan.toImport.map((c) => c.mongoId), ["vecchio"]);
    assert.deepStrictEqual(plan.discarded, { nome_duplicato: 1 });
});

test("planChannels: a parità di data tiene il canale con l'_id più piccolo", () => {
    const plan = planChannels([channel("b"), channel("a")], chatrooms());

    assert.deepStrictEqual(plan.toImport.map((c) => c.mongoId), ["a"]);
    assert.deepStrictEqual(plan.discarded, { nome_duplicato: 1 });
});

test("planChannels: lo stesso nome in chatroom diverse non è un duplicato", () => {
    const plan = planChannels([channel("a", { chatroomId: "c1" }), channel("b", { chatroomId: "c2" })], chatrooms());

    assert.deepStrictEqual(plan.toImport.map((c) => c.mongoId), ["a", "b"]);
    assert.deepStrictEqual(plan.discarded, {});
});

test("planChannels: un canale scartato per altro motivo non fa da primo del duplicato", () => {
    const plan = planChannels(
        [
            channel("rotto", { name: "generale", creationDate: undefined }),
            channel("buono", { name: "generale", creationDate: new Date("2026-05-01T00:00:00Z") }),
        ],
        chatrooms()
    );

    assert.deepStrictEqual(plan.toImport.map((c) => c.mongoId), ["buono"]);
    assert.deepStrictEqual(plan.discarded, { data_creazione_mancante: 1 });
});

test("planChannels restituisce i canali ordinati per data e poi per _id, e anche i duplicati scartati si contano per ogni nome", () => {
    const plan = planChannels(
        [
            channel("z", { name: "tardi", creationDate: new Date("2026-06-01T00:00:00Z") }),
            channel("y", { name: "presto", creationDate: new Date("2026-01-01T00:00:00Z") }),
            channel("x", { name: "TARDI", creationDate: new Date("2026-07-01T00:00:00Z") }),
        ],
        chatrooms()
    );

    assert.deepStrictEqual(plan.toImport.map((c) => c.mongoId), ["y", "z"]);
    assert.deepStrictEqual(plan.discarded, { nome_duplicato: 1 });
});

test("planChannels con elenco vuoto non importa e non scarta niente", () => {
    assert.deepStrictEqual(planChannels([], chatrooms()), { toImport: [], discarded: {} });
});
