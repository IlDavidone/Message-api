const { test } = require("node:test");
const assert = require("node:assert");

const { getInvitationDiscardReason, planInvitations } = require("../scripts/import/invitations");

const users = () => new Set(["u1", "u2", "u3"]);
const chatrooms = () => new Set(["c1", "c2"]);

const invitation = (id, overrides = {}) => ({
    _id: id,
    chatroomId: "c1",
    creator: "u1",
    recipient: "u2",
    accepted: false,
    creationDate: new Date("2026-01-01T10:00:00Z"),
    expirationDate: new Date("2026-01-08T10:00:00Z"),
    originalMaxAge: 604800000,
    ...overrides,
});

// --- getInvitationDiscardReason: controlla un invito solo ---

test("getInvitationDiscardReason: un invito valido non ha motivi di scarto", () => {
    assert.strictEqual(getInvitationDiscardReason(invitation("a"), users(), chatrooms()), null);
});

test("getInvitationDiscardReason: chatroom non importata o mancante", () => {
    assert.strictEqual(getInvitationDiscardReason(invitation("a", { chatroomId: "c9" }), users(), chatrooms()), "chatroom_non_importata");
    assert.strictEqual(getInvitationDiscardReason(invitation("a", { chatroomId: undefined }), users(), chatrooms()), "chatroom_non_importata");
});

test("getInvitationDiscardReason: destinatario non importato o mancante", () => {
    assert.strictEqual(getInvitationDiscardReason(invitation("a", { recipient: "u9" }), users(), chatrooms()), "destinatario_non_importato");
    assert.strictEqual(getInvitationDiscardReason(invitation("a", { recipient: null }), users(), chatrooms()), "destinatario_non_importato");
});

test("getInvitationDiscardReason: il mittente non importato NON è un motivo di scarto (sender_id può essere NULL)", () => {
    assert.strictEqual(getInvitationDiscardReason(invitation("a", { creator: "u9" }), users(), chatrooms()), null);
    assert.strictEqual(getInvitationDiscardReason(invitation("a", { creator: undefined }), users(), chatrooms()), null);
});

test("getInvitationDiscardReason: data di creazione mancante o non valida", () => {
    assert.strictEqual(getInvitationDiscardReason(invitation("a", { creationDate: undefined }), users(), chatrooms()), "data_creazione_mancante");
    assert.strictEqual(getInvitationDiscardReason(invitation("a", { creationDate: "2026-01-01" }), users(), chatrooms()), "data_creazione_mancante");
    assert.strictEqual(getInvitationDiscardReason(invitation("a", { creationDate: new Date("non è una data") }), users(), chatrooms()), "data_creazione_mancante");
});

test("getInvitationDiscardReason: se i problemi sono due vale il primo (chatroom, destinatario, data)", () => {
    assert.strictEqual(getInvitationDiscardReason(invitation("a", { chatroomId: "c9", recipient: "u9" }), users(), chatrooms()), "chatroom_non_importata");
    assert.strictEqual(getInvitationDiscardReason(invitation("a", { recipient: "u9", creationDate: undefined }), users(), chatrooms()), "destinatario_non_importato");
});

// --- planInvitations: tutti gli inviti ---

test("planInvitations importa gli inviti validi con i campi che servono a MySQL", () => {
    const plan = planInvitations([invitation("a", { accepted: true })], users(), chatrooms());

    assert.deepStrictEqual(plan.toImport, [
        {
            mongoId: "a",
            chatroomMongoId: "c1",
            senderMongoId: "u1",
            recipientMongoId: "u2",
            accepted: true,
            expirationDate: new Date("2026-01-08T10:00:00Z"),
            originalMaxAge: 604800000,
            createdAt: new Date("2026-01-01T10:00:00Z"),
            updatedAt: new Date("2026-01-01T10:00:00Z"),
        },
    ]);
    assert.deepStrictEqual(plan.discarded, {});
});

test("planInvitations: il mittente non importato o mancante diventa null, e l'invito si importa", () => {
    const plan = planInvitations(
        [invitation("a", { creator: "u9" }), invitation("b", { creator: undefined }), invitation("c")],
        users(),
        chatrooms()
    );

    assert.deepStrictEqual(plan.toImport.map((i) => [i.mongoId, i.senderMongoId]), [["a", null], ["b", null], ["c", "u1"]]);
    assert.deepStrictEqual(plan.discarded, {});
});

test("planInvitations: scadenza e durata mancanti (o non valide) diventano null", () => {
    const plan = planInvitations(
        [
            invitation("a", { expirationDate: undefined, originalMaxAge: undefined }),
            invitation("b", { expirationDate: new Date("non è una data"), originalMaxAge: "7 giorni" }),
        ],
        users(),
        chatrooms()
    );

    assert.deepStrictEqual(plan.toImport.map((i) => [i.expirationDate, i.originalMaxAge]), [[null, null], [null, null]]);
});

test("planInvitations: accepted è vero solo se è true", () => {
    const plan = planInvitations(
        [invitation("a", { accepted: undefined }), invitation("b", { accepted: "true" }), invitation("c", { accepted: true })],
        users(),
        chatrooms()
    );

    assert.deepStrictEqual(plan.toImport.map((i) => i.accepted), [false, false, true]);
});

test("planInvitations: updated_at è uguale a created_at, perché Mongo non ha una data di aggiornamento", () => {
    const plan = planInvitations([invitation("a", { creationDate: new Date("2026-05-05T05:05:05Z") })], users(), chatrooms());

    assert.deepStrictEqual(plan.toImport[0].updatedAt, plan.toImport[0].createdAt);
});

test("planInvitations scarta e conta per motivo, e il totale torna", () => {
    const input = [
        invitation("a"),
        invitation("b", { chatroomId: "c9" }),
        invitation("c", { chatroomId: "c8" }),
        invitation("d", { recipient: "u9" }),
        invitation("e", { creationDate: undefined }),
    ];
    const plan = planInvitations(input, users(), chatrooms());

    assert.deepStrictEqual(plan.toImport.map((i) => i.mongoId), ["a"]);
    assert.deepStrictEqual(plan.discarded, { chatroom_non_importata: 2, destinatario_non_importato: 1, data_creazione_mancante: 1 });
    assert.strictEqual(plan.toImport.length + Object.values(plan.discarded).reduce((s, n) => s + n, 0), input.length);
});

test("planInvitations: nessuna regola sui duplicati, due inviti uguali si importano entrambi", () => {
    const plan = planInvitations([invitation("a"), invitation("b")], users(), chatrooms());

    assert.deepStrictEqual(plan.toImport.map((i) => i.mongoId), ["a", "b"]);
});

test("planInvitations restituisce gli inviti ordinati per data e poi per _id", () => {
    const plan = planInvitations(
        [
            invitation("c", { creationDate: new Date("2026-03-01T00:00:00Z") }),
            invitation("b", { creationDate: new Date("2026-01-01T00:00:00Z") }),
            invitation("a", { creationDate: new Date("2026-01-01T00:00:00Z") }),
        ],
        users(),
        chatrooms()
    );

    assert.deepStrictEqual(plan.toImport.map((i) => i.mongoId), ["a", "b", "c"]);
});

test("planInvitations con elenco vuoto non importa e non scarta niente", () => {
    assert.deepStrictEqual(planInvitations([], users(), chatrooms()), { toImport: [], discarded: {} });
});
