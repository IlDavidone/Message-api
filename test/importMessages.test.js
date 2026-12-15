const { test } = require("node:test");
const assert = require("node:assert");

const { getMessageDiscardReason, planMessages } = require("../scripts/import/messages");

const users = () => new Set(["u1", "u2"]);
// canali che si importano: ch1 e ch2; canali che esistono su Mongo: ch1, ch2 e ch3 (ch3 non si importa)
const imported = () => new Set(["ch1", "ch2"]);
const existing = () => new Set(["ch1", "ch2", "ch3"]);

const message = (id, overrides = {}) => ({
    _id: id,
    sender: "u1",
    toChatroom: true,
    recipient: "ch1",
    text: "ciao",
    media: [],
    createdAt: new Date("2026-01-01T10:00:00Z"),
    ...overrides,
});

const reason = (overrides) => getMessageDiscardReason(message("a", overrides), imported(), existing());

// --- getMessageDiscardReason: controlla un messaggio solo ---

test("getMessageDiscardReason: un messaggio valido non ha motivi di scarto", () => {
    assert.strictEqual(reason({}), null);
});

test("getMessageDiscardReason: toChatroom falso (solo il valore false), anche con il canale giusto", () => {
    assert.strictEqual(reason({ toChatroom: false }), "non_per_la_chatroom");
    assert.strictEqual(reason({ toChatroom: undefined }), null);
    assert.strictEqual(reason({ toChatroom: true }), null);
});

test("getMessageDiscardReason: recipient mancante o che non è un canale che esiste", () => {
    assert.strictEqual(reason({ recipient: "ch9" }), "canale_inesistente");
    assert.strictEqual(reason({ recipient: undefined }), "canale_inesistente");
    assert.strictEqual(reason({ recipient: null }), "canale_inesistente");
});

test("getMessageDiscardReason: canale che esiste ma non si importa", () => {
    assert.strictEqual(reason({ recipient: "ch3" }), "canale_non_importato");
});

test("getMessageDiscardReason: data di creazione mancante o non valida", () => {
    assert.strictEqual(reason({ createdAt: undefined }), "data_creazione_mancante");
    assert.strictEqual(reason({ createdAt: "2026-01-01" }), "data_creazione_mancante");
    assert.strictEqual(reason({ createdAt: new Date("non è una data") }), "data_creazione_mancante");
});

test("getMessageDiscardReason: testo sopra i 65535 byte (si contano i byte, non i caratteri)", () => {
    assert.strictEqual(reason({ text: "x".repeat(65535) }), null);
    assert.strictEqual(reason({ text: "x".repeat(65536) }), "valore_troppo_lungo");
    assert.strictEqual(reason({ text: "è".repeat(32768) }), "valore_troppo_lungo");
});

test("getMessageDiscardReason: indirizzo di un media sopra i 500 caratteri (500 va bene)", () => {
    assert.strictEqual(reason({ media: ["x".repeat(500)] }), null);
    assert.strictEqual(reason({ media: ["https://a/1", "x".repeat(501)] }), "valore_troppo_lungo");
});

test("getMessageDiscardReason: se i problemi sono due vale il primo (toChatroom, canale, data, lunghezza)", () => {
    assert.strictEqual(reason({ toChatroom: false, recipient: "ch9" }), "non_per_la_chatroom");
    assert.strictEqual(reason({ recipient: "ch9", createdAt: undefined }), "canale_inesistente");
    assert.strictEqual(reason({ recipient: "ch3", createdAt: undefined }), "canale_non_importato");
    assert.strictEqual(reason({ createdAt: undefined, text: "x".repeat(70000) }), "data_creazione_mancante");
});

// --- planMessages: tutti i messaggi ---

const plan = (input) => planMessages(input, users(), imported(), existing());

test("planMessages importa i messaggi validi con i campi che servono a MySQL", () => {
    const result = plan([message("a", { sender: "u2", recipient: "ch2", text: "ok", media: ["https://a/1", "https://a/2"] })]);

    assert.deepStrictEqual(result.toImport, [
        {
            mongoId: "a",
            channelMongoId: "ch2",
            userMongoId: "u2",
            text: "ok",
            media: ["https://a/1", "https://a/2"],
            createdAt: new Date("2026-01-01T10:00:00Z"),
        },
    ]);
    assert.deepStrictEqual(result.discarded, {});
});

test("planMessages: mittente non importato o mancante diventa null, e il messaggio si importa", () => {
    const result = plan([
        message("a", { sender: "autore_di_prova" }),
        message("b", { sender: undefined }),
        message("c"),
    ]);

    assert.deepStrictEqual(result.toImport.map((m) => [m.mongoId, m.userMongoId]), [["a", null], ["b", null], ["c", "u1"]]);
    assert.deepStrictEqual(result.discarded, {});
});

test("planMessages: testo mancante o non testo diventa una stringa vuota (text è NOT NULL)", () => {
    const result = plan([
        message("a", { text: undefined, media: ["https://a/1"] }),
        message("b", { text: null }),
        message("c", { text: 42 }),
        message("d", { text: "  spazi  " }),
    ]);

    assert.deepStrictEqual(result.toImport.map((m) => m.text), ["", "", "", "  spazi  "]);
    assert.deepStrictEqual(result.discarded, {});
});

test("planMessages: media mancante o non una lista diventa una lista vuota", () => {
    const result = plan([message("a", { media: undefined }), message("b", { media: null }), message("c", { media: "https://a/1" })]);

    assert.deepStrictEqual(result.toImport.map((m) => m.media), [[], [], []]);
});

test("planMessages: dai media si tengono solo gli indirizzi (testo non vuoto), nello stesso ordine", () => {
    const result = plan([message("a", { media: ["https://a/1", "", 7, null, "https://a/2"] })]);

    assert.deepStrictEqual(result.toImport[0].media, ["https://a/1", "https://a/2"]);
});

test("planMessages scarta e conta per motivo, e il totale torna", () => {
    const input = [
        message("a"),
        message("b", { toChatroom: false }),
        message("c", { toChatroom: false, recipient: "ch9" }),
        message("d", { recipient: "ch9" }),
        message("e", { recipient: undefined }),
        message("f", { recipient: "ch3" }),
        message("g", { recipient: "ch3" }),
        message("h", { createdAt: undefined }),
    ];
    const result = plan(input);

    assert.deepStrictEqual(result.toImport.map((m) => m.mongoId), ["a"]);
    assert.deepStrictEqual(result.discarded, {
        non_per_la_chatroom: 2,
        canale_inesistente: 2,
        canale_non_importato: 2,
        data_creazione_mancante: 1,
    });
    assert.strictEqual(result.toImport.length + Object.values(result.discarded).reduce((s, n) => s + n, 0), input.length);
});

test("planMessages restituisce i messaggi ordinati per data e poi per _id", () => {
    const result = plan([
        message("c", { createdAt: new Date("2026-03-01T00:00:00Z") }),
        message("b", { createdAt: new Date("2026-01-01T00:00:00Z") }),
        message("a", { createdAt: new Date("2026-01-01T00:00:00Z") }),
    ]);

    assert.deepStrictEqual(result.toImport.map((m) => m.mongoId), ["a", "b", "c"]);
});

test("planMessages: nessuna regola sui duplicati, due messaggi uguali si importano entrambi", () => {
    const result = plan([message("a"), message("b")]);

    assert.deepStrictEqual(result.toImport.map((m) => m.mongoId), ["a", "b"]);
});

test("planMessages: un messaggio con solo allegati (senza testo) si importa con testo vuoto e i suoi media", () => {
    const result = plan([message("a", { text: undefined, media: ["https://a/1"] })]);

    assert.strictEqual(result.toImport.length, 1);
    assert.strictEqual(result.toImport[0].text, "");
    assert.deepStrictEqual(result.toImport[0].media, ["https://a/1"]);
});

test("planMessages con elenco vuoto non importa e non scarta niente", () => {
    assert.deepStrictEqual(plan([]), { toImport: [], discarded: {} });
});
