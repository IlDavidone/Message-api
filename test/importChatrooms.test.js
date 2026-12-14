const { test } = require("node:test");
const assert = require("node:assert");

const { planChatrooms } = require("../scripts/import/chatrooms");

const date = (day) => new Date(Date.UTC(2026, 0, day, 12, 0, 0));

const importedUsers = () => new Set(["u1", "u2", "u3"]);

const chatroom = (id, overrides = {}) => ({
    _id: id,
    name: "chatroom_" + id,
    isPublic: true,
    creator: "u1",
    owner: "u2",
    image: "https://example.com/" + id + ".png",
    creationDate: date(1),
    updateDate: date(2),
    ...overrides,
});

test("planChatrooms importa una chatroom valida con i campi tradotti per MySQL", () => {
    const plan = planChatrooms([chatroom("c1")], importedUsers());

    assert.deepStrictEqual(plan.toImport, [
        {
            mongoId: "c1",
            name: "chatroom_c1",
            isPublic: true,
            creatorMongoId: "u1",
            ownerMongoId: "u2",
            image: "https://example.com/c1.png",
            createdAt: date(1),
            updatedAt: date(2),
        },
    ]);
    assert.deepStrictEqual(plan.discarded, {});
});

test("planChatrooms converte l'_id in testo (anche se è un oggetto con toString)", () => {
    const objectId = { toString: () => "507f1f77bcf86cd799439011" };

    const plan = planChatrooms([chatroom(objectId)], importedUsers());

    assert.strictEqual(plan.toImport[0].mongoId, "507f1f77bcf86cd799439011");
});

test("planChatrooms mette false se isPublic manca, NULL se manca image", () => {
    const plan = planChatrooms([chatroom("c1", { isPublic: undefined, image: undefined })], importedUsers());

    assert.strictEqual(plan.toImport[0].isPublic, false);
    assert.strictEqual(plan.toImport[0].image, null);
});

test("planChatrooms scarta e conta le chatroom senza nome (mancante, vuoto o non testo)", () => {
    const plan = planChatrooms(
        [chatroom("n1", { name: undefined }), chatroom("n2", { name: "" }), chatroom("n3", { name: 7 }), chatroom("ok")],
        importedUsers()
    );

    assert.deepStrictEqual(plan.discarded, { nome_mancante: 3 });
    assert.deepStrictEqual(plan.toImport.map((c) => c.mongoId), ["ok"]);
});

test("planChatrooms scarta e conta le chatroom con creator o owner mancante o non tra gli utenti importati", () => {
    const plan = planChatrooms(
        [
            chatroom("a1", { creator: undefined }),
            chatroom("a2", { creator: "u9" }),
            chatroom("b1", { owner: undefined }),
            chatroom("b2", { owner: "u9" }),
            chatroom("b3", { owner: "" }),
            chatroom("ok"),
        ],
        importedUsers()
    );

    assert.deepStrictEqual(plan.discarded, { creator_non_importato: 2, owner_non_importato: 3 });
    assert.deepStrictEqual(plan.toImport.map((c) => c.mongoId), ["ok"]);
});

test("planChatrooms scarta e conta le chatroom senza data di creazione o di aggiornamento valida", () => {
    const plan = planChatrooms(
        [
            chatroom("d1", { creationDate: undefined }),
            chatroom("d2", { creationDate: new Date("non è una data") }),
            chatroom("e1", { updateDate: null }),
            chatroom("e2", { updateDate: "2026-01-02" }),
            chatroom("ok"),
        ],
        importedUsers()
    );

    assert.deepStrictEqual(plan.discarded, { data_creazione_mancante: 2, data_aggiornamento_mancante: 2 });
    assert.deepStrictEqual(plan.toImport.map((c) => c.mongoId), ["ok"]);
});

test("planChatrooms scarta i nomi e le immagini più lunghi di 255 caratteri e accetta quelli di 255", () => {
    const plan = planChatrooms(
        [
            chatroom("l1", { name: "a".repeat(256) }),
            chatroom("l2", { image: "b".repeat(256) }),
            chatroom("ok", { name: "c".repeat(255), image: "d".repeat(255) }),
        ],
        importedUsers()
    );

    assert.deepStrictEqual(plan.discarded, { valore_troppo_lungo: 2 });
    assert.deepStrictEqual(plan.toImport.map((c) => c.mongoId), ["ok"]);
});

test("planChatrooms con nomi uguali (anche con maiuscole diverse) tiene la prima per data e scarta le altre", () => {
    const plan = planChatrooms(
        [
            chatroom("c2", { name: "Amici", creationDate: date(5) }),
            chatroom("c1", { name: "amici", creationDate: date(3) }),
            chatroom("c3", { name: "AMICI", creationDate: date(9) }),
            chatroom("c4", { name: "lavoro" }),
        ],
        importedUsers()
    );

    assert.deepStrictEqual(plan.toImport.map((c) => c.mongoId).sort(), ["c1", "c4"]);
    assert.deepStrictEqual(plan.discarded, { nome_duplicato: 2 });
});

test("planChatrooms a parità di data tiene la prima per _id", () => {
    const plan = planChatrooms(
        [chatroom("c9", { name: "blu", creationDate: date(2) }), chatroom("c1", { name: "BLU", creationDate: date(2) })],
        importedUsers()
    );

    assert.deepStrictEqual(plan.toImport.map((c) => c.mongoId), ["c1"]);
});

test("planChatrooms conta una chatroom scartata una volta sola, con il primo motivo", () => {
    const plan = planChatrooms(
        [chatroom("c1", { name: "blu" }), chatroom("c2", { name: "BLU", creator: "u9" })],
        importedUsers()
    );

    assert.deepStrictEqual(plan.toImport.map((c) => c.mongoId), ["c1"]);
    assert.deepStrictEqual(plan.discarded, { creator_non_importato: 1 });
});

test("planChatrooms: importate più scartate fa sempre il numero delle chatroom in ingresso", () => {
    const input = [
        chatroom("c1"),
        chatroom("c2", { name: undefined }),
        chatroom("c3", { owner: "u9" }),
        chatroom("c4", { name: "CHATROOM_C1" }),
        chatroom("c5", { updateDate: undefined }),
        chatroom("c6"),
    ];

    const plan = planChatrooms(input, importedUsers());
    const discardedTotal = Object.values(plan.discarded).reduce((sum, n) => sum + n, 0);

    assert.strictEqual(plan.toImport.length + discardedTotal, input.length);
    assert.strictEqual(plan.toImport.length, 2);
});

test("planChatrooms senza chatroom restituisce niente da importare e niente scartato", () => {
    assert.deepStrictEqual(planChatrooms([], importedUsers()), { toImport: [], discarded: {} });
});

test("planChatrooms senza utenti importati scarta tutto per creator_non_importato", () => {
    const plan = planChatrooms([chatroom("c1"), chatroom("c2")], new Set());

    assert.deepStrictEqual(plan.toImport, []);
    assert.deepStrictEqual(plan.discarded, { creator_non_importato: 2 });
});

test("planChatrooms non modifica gli elenchi che riceve", () => {
    const input = [chatroom("c1", { isPublic: undefined }), chatroom("c2", { name: undefined })];
    const copy = JSON.parse(JSON.stringify(input));
    const users = importedUsers();

    planChatrooms(input, users);

    assert.deepStrictEqual(JSON.parse(JSON.stringify(input)), copy);
    assert.deepStrictEqual([...users], ["u1", "u2", "u3"]);
});
