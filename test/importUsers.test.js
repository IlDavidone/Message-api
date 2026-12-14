const { test } = require("node:test");
const assert = require("node:assert");

const { planUsers } = require("../scripts/import/users");

const date = (day) => new Date(Date.UTC(2026, 0, day, 12, 0, 0));

const user = (id, overrides = {}) => ({
    _id: id,
    username: "utente_" + id,
    email: "utente_" + id + "@example.com",
    passwordSalt: "salt_" + id,
    passwordHash: "hash_" + id,
    profilePicture: "https://example.com/" + id + ".png",
    admin: false,
    verification: true,
    creationDate: date(1),
    ...overrides,
});

test("planUsers importa un utente valido con i campi tradotti per MySQL", () => {
    const plan = planUsers([user("u1", { admin: true, verification: true })]);

    assert.deepStrictEqual(plan.toImport, [
        {
            mongoId: "u1",
            username: "utente_u1",
            email: "utente_u1@example.com",
            passwordSalt: "salt_u1",
            passwordHash: "hash_u1",
            profilePicture: "https://example.com/u1.png",
            isAdmin: true,
            isVerified: true,
            createdAt: date(1),
        },
    ]);
    assert.deepStrictEqual(plan.discarded, {});
});

test("planUsers converte l'_id in testo (anche se è un oggetto con toString)", () => {
    const objectId = { toString: () => "507f1f77bcf86cd799439011" };

    const plan = planUsers([user(objectId)]);

    assert.strictEqual(plan.toImport[0].mongoId, "507f1f77bcf86cd799439011");
});

test("planUsers mette false se admin e verification mancano, NULL se manca profilePicture", () => {
    const plan = planUsers([user("u1", { admin: undefined, verification: undefined, profilePicture: undefined })]);

    assert.strictEqual(plan.toImport[0].isAdmin, false);
    assert.strictEqual(plan.toImport[0].isVerified, false);
    assert.strictEqual(plan.toImport[0].profilePicture, null);
});

test("planUsers scarta e conta gli utenti senza username, email, salt o hash (mancanti, vuoti o non testo)", () => {
    const plan = planUsers([
        user("a1", { username: undefined }),
        user("a2", { username: "" }),
        user("a3", { username: 42 }),
        user("b1", { email: undefined }),
        user("b2", { email: "" }),
        user("c1", { passwordSalt: undefined }),
        user("c2", { passwordSalt: "" }),
        user("d1", { passwordHash: undefined }),
        user("d2", { passwordHash: null }),
        user("ok"),
    ]);

    assert.deepStrictEqual(plan.discarded, {
        username_mancante: 3,
        email_mancante: 2,
        password_salt_mancante: 2,
        password_hash_mancante: 2,
    });
    assert.deepStrictEqual(plan.toImport.map((u) => u.mongoId), ["ok"]);
});

test("planUsers scarta e conta gli utenti senza data di creazione valida", () => {
    const plan = planUsers([
        user("d1", { creationDate: undefined }),
        user("d2", { creationDate: null }),
        user("d3", { creationDate: new Date("non è una data") }),
        user("d4", { creationDate: "2026-01-01" }),
        user("ok"),
    ]);

    assert.deepStrictEqual(plan.discarded, { data_creazione_mancante: 4 });
    assert.deepStrictEqual(plan.toImport.map((u) => u.mongoId), ["ok"]);
});

test("planUsers scarta i valori più lunghi di 255 caratteri e accetta quelli di 255", () => {
    const plan = planUsers([
        user("l1", { username: "a".repeat(256) }),
        user("l2", { email: "b".repeat(256) }),
        user("l3", { passwordSalt: "c".repeat(256) }),
        user("l4", { passwordHash: "d".repeat(256) }),
        user("l5", { profilePicture: "e".repeat(256) }),
        user("ok", { username: "f".repeat(255), email: "g".repeat(255), passwordSalt: "h".repeat(255), passwordHash: "i".repeat(255), profilePicture: "j".repeat(255) }),
    ]);

    assert.deepStrictEqual(plan.discarded, { valore_troppo_lungo: 5 });
    assert.deepStrictEqual(plan.toImport.map((u) => u.mongoId), ["ok"]);
});

test("planUsers con username uguali (anche con maiuscole diverse) tiene il primo per data e scarta gli altri", () => {
    const plan = planUsers([
        user("u2", { username: "Rosso", creationDate: date(5) }),
        user("u1", { username: "rosso", creationDate: date(3) }),
        user("u3", { username: "ROSSO", creationDate: date(9) }),
        user("u4", { username: "verde" }),
    ]);

    assert.deepStrictEqual(plan.toImport.map((u) => u.mongoId).sort(), ["u1", "u4"]);
    assert.deepStrictEqual(plan.discarded, { username_duplicato: 2 });
});

test("planUsers con email uguali (anche con maiuscole diverse) tiene il primo per data e scarta gli altri", () => {
    const plan = planUsers([
        user("u2", { email: "Mario@Example.com", creationDate: date(5) }),
        user("u1", { email: "mario@example.com", creationDate: date(3) }),
        user("u3"),
    ]);

    assert.deepStrictEqual(plan.toImport.map((u) => u.mongoId).sort(), ["u1", "u3"]);
    assert.deepStrictEqual(plan.discarded, { email_duplicata: 1 });
});

test("planUsers a parità di data tiene il primo per _id", () => {
    const plan = planUsers([
        user("u9", { username: "blu", creationDate: date(2) }),
        user("u1", { username: "BLU", creationDate: date(2) }),
    ]);

    assert.deepStrictEqual(plan.toImport.map((u) => u.mongoId), ["u1"]);
});

test("planUsers non conta due volte un utente scartato per un motivo e anche duplicato: conta il primo motivo", () => {
    const plan = planUsers([
        user("u1", { username: "blu" }),
        user("u2", { username: "BLU", passwordHash: undefined }),
    ]);

    assert.deepStrictEqual(plan.toImport.map((u) => u.mongoId), ["u1"]);
    assert.deepStrictEqual(plan.discarded, { password_hash_mancante: 1 });
});

test("planUsers: importati più scartati fa sempre il numero degli utenti in ingresso", () => {
    const input = [
        user("u1"),
        user("u2", { username: undefined }),
        user("u3", { email: "x".repeat(300) }),
        user("u4", { username: "UTENTE_U1" }),
        user("u5", { creationDate: undefined }),
        user("u6"),
    ];

    const plan = planUsers(input);
    const discardedTotal = Object.values(plan.discarded).reduce((sum, n) => sum + n, 0);

    assert.strictEqual(plan.toImport.length + discardedTotal, input.length);
    assert.strictEqual(plan.toImport.length, 2);
});

test("planUsers con nessun utente restituisce niente da importare e niente scartato", () => {
    assert.deepStrictEqual(planUsers([]), { toImport: [], discarded: {} });
});

test("planUsers non modifica l'elenco che riceve", () => {
    const input = [user("u1", { admin: undefined }), user("u2", { username: undefined })];
    const copy = JSON.parse(JSON.stringify(input));

    planUsers(input);

    assert.deepStrictEqual(JSON.parse(JSON.stringify(input)), copy);
});
