const { test } = require("node:test");
const assert = require("node:assert");

const { planParticipations } = require("../scripts/import/participations");

const users = () => new Set(["u1", "u2", "u3"]);
const chatrooms = () => new Set(["c1", "c2"]);

const room = (id, partecipants, admins = []) => ({
    _id: id,
    partecipants: partecipants.map((userId) => ({ id: userId, username: "nome_" + userId })),
    admins: admins.map((userId) => ({ id: userId, username: "nome_" + userId })),
});

test("planParticipations importa i partecipanti di una chatroom con is_admin falso", () => {
    const plan = planParticipations([room("c1", ["u1", "u2"])], users(), chatrooms());

    assert.deepStrictEqual(plan.toImport, [
        { chatroomMongoId: "c1", userMongoId: "u1", isAdmin: false },
        { chatroomMongoId: "c1", userMongoId: "u2", isAdmin: false },
    ]);
    assert.deepStrictEqual(plan.discarded, {});
});

test("planParticipations mette is_admin vero a chi è anche tra gli admin della chatroom", () => {
    const plan = planParticipations([room("c1", ["u1", "u2"], ["u2"])], users(), chatrooms());

    assert.deepStrictEqual(
        plan.toImport.map((p) => [p.userMongoId, p.isAdmin]),
        [["u1", false], ["u2", true]]
    );
});

test("planParticipations: l'admin di una chatroom non è admin delle altre", () => {
    const plan = planParticipations([room("c1", ["u1"], ["u1"]), room("c2", ["u1"])], users(), chatrooms());

    assert.deepStrictEqual(
        plan.toImport.map((p) => [p.chatroomMongoId, p.isAdmin]),
        [["c1", true], ["c2", false]]
    );
});

test("planParticipations non crea la riga per un admin che non è tra i partecipanti, e lo conta", () => {
    const plan = planParticipations([room("c1", ["u1"], ["u1", "u2", "u3"])], users(), chatrooms());

    assert.deepStrictEqual(plan.toImport, [{ chatroomMongoId: "c1", userMongoId: "u1", isAdmin: true }]);
    assert.deepStrictEqual(plan.discarded, { admin_senza_partecipazione: 2 });
});

test("planParticipations scarta e conta le partecipazioni di una chatroom non importata", () => {
    const plan = planParticipations([room("c9", ["u1", "u2"]), room("c1", ["u1"])], users(), chatrooms());

    assert.deepStrictEqual(plan.toImport.map((p) => p.chatroomMongoId), ["c1"]);
    assert.deepStrictEqual(plan.discarded, { chatroom_non_importata: 2 });
});

test("planParticipations scarta e conta i partecipanti non importati o senza id", () => {
    const input = [
        {
            _id: "c1",
            partecipants: [{ id: "u9" }, { id: undefined }, { id: "" }, { id: null }, { id: "u1" }],
            admins: [],
        },
    ];

    const plan = planParticipations(input, users(), chatrooms());

    assert.deepStrictEqual(plan.toImport.map((p) => p.userMongoId), ["u1"]);
    assert.deepStrictEqual(plan.discarded, { utente_non_importato: 4 });
});

test("planParticipations tiene una sola riga se lo stesso utente è due volte nella stessa chatroom", () => {
    const plan = planParticipations([room("c1", ["u1", "u1", "u2", "u1"])], users(), chatrooms());

    assert.deepStrictEqual(plan.toImport.map((p) => p.userMongoId), ["u1", "u2"]);
    assert.deepStrictEqual(plan.discarded, { partecipazione_duplicata: 2 });
});

test("planParticipations: lo stesso utente in due chatroom diverse sono due righe", () => {
    const plan = planParticipations([room("c1", ["u1"]), room("c2", ["u1"])], users(), chatrooms());

    assert.strictEqual(plan.toImport.length, 2);
    assert.deepStrictEqual(plan.discarded, {});
});

test("planParticipations: un duplicato che è anche admin tiene is_admin vero", () => {
    const plan = planParticipations([room("c1", ["u1", "u1"], ["u1"])], users(), chatrooms());

    assert.deepStrictEqual(plan.toImport, [{ chatroomMongoId: "c1", userMongoId: "u1", isAdmin: true }]);
    assert.deepStrictEqual(plan.discarded, { partecipazione_duplicata: 1 });
});

test("planParticipations conta una voce scartata una volta sola, con il primo motivo (la chatroom prima dell'utente)", () => {
    const plan = planParticipations([room("c9", ["u9"])], users(), chatrooms());

    assert.deepStrictEqual(plan.discarded, { chatroom_non_importata: 1 });
});

test("planParticipations tratta partecipanti e admins mancanti come elenchi vuoti", () => {
    const plan = planParticipations(
        [{ _id: "c1" }, { _id: "c2", partecipants: undefined, admins: null }],
        users(),
        chatrooms()
    );

    assert.deepStrictEqual(plan, { toImport: [], discarded: {} });
});

test("planParticipations converte l'_id della chatroom e l'id dell'utente in testo", () => {
    const objectId = { toString: () => "c1" };
    const input = [{ _id: objectId, partecipants: [{ id: { toString: () => "u1" } }], admins: [] }];

    const plan = planParticipations(input, users(), chatrooms());

    assert.deepStrictEqual(plan.toImport, [{ chatroomMongoId: "c1", userMongoId: "u1", isAdmin: false }]);
});

test("planParticipations: righe importate più voci scartate (senza gli admin) fa il numero delle voci in ingresso", () => {
    const input = [
        room("c1", ["u1", "u1", "u2", "u9"], ["u1", "u3"]),
        room("c9", ["u1", "u2"]),
        room("c2", ["u3"]),
    ];

    const plan = planParticipations(input, users(), chatrooms());
    const { admin_senza_partecipazione = 0, ...others } = plan.discarded;
    const othersTotal = Object.values(others).reduce((sum, n) => sum + n, 0);

    assert.strictEqual(plan.toImport.length + othersTotal, 4 + 2 + 1);
    assert.strictEqual(admin_senza_partecipazione, 1);
});

test("planParticipations senza chatroom restituisce niente da importare e niente scartato", () => {
    assert.deepStrictEqual(planParticipations([], users(), chatrooms()), { toImport: [], discarded: {} });
});

test("planParticipations non modifica gli elenchi che riceve", () => {
    const input = [room("c1", ["u1", "u1", "u9"], ["u1", "u3"])];
    const copy = JSON.parse(JSON.stringify(input));
    const userSet = users();
    const roomSet = chatrooms();

    planParticipations(input, userSet, roomSet);

    assert.deepStrictEqual(JSON.parse(JSON.stringify(input)), copy);
    assert.deepStrictEqual([...userSet], ["u1", "u2", "u3"]);
    assert.deepStrictEqual([...roomSet], ["c1", "c2"]);
});
