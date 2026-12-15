const { test } = require("node:test");
const assert = require("node:assert");

const {
    writeUsers,
    writeChatrooms,
    writeParticipations,
    writeChannels,
    writeInvitations,
    writeMessages,
    writeImport,
} = require("../scripts/import/writer");

// Una connessione finta: registra ogni INSERT e restituisce un insertId diverso per ogni tabella (100.., 200.., ...).
const START = { users: 100, chatrooms: 200, channels: 300, messages: 400, invitations: 500, participations: 600, message_media: 700 };

const fakeConnection = (failOnTable) => {
    const counters = { ...START };
    const calls = [];
    return {
        calls,
        execute: async (sql, params) => {
            const match = /^\s*INSERT INTO (\w+) \(([^)]*)\) VALUES/.exec(sql);
            assert.ok(match, "ogni scrittura deve essere un INSERT INTO tabella (colonne) VALUES: " + sql);
            const table = match[1];
            const columns = match[2].split(",").map((c) => c.trim());
            assert.strictEqual((sql.match(/\?/g) || []).length, params.length, "un ? per ogni valore: " + table);
            assert.strictEqual(columns.length, params.length, "una colonna per ogni valore: " + table);
            if (table === failOnTable) throw new Error("errore finto su " + table);
            calls.push({ table, columns, params });
            counters[table] += 1;
            return [{ insertId: counters[table], affectedRows: 1 }];
        },
    };
};

const d = (s) => new Date(s);
const D1 = d("2026-01-01T10:00:00Z");
const D2 = d("2026-01-02T10:00:00Z");

const userRow = (mongoId, overrides = {}) => ({
    mongoId, username: "nome_" + mongoId, email: mongoId + "@prova.test", passwordSalt: "salt", passwordHash: "hash",
    profilePicture: null, isAdmin: false, isVerified: false, createdAt: D1, ...overrides,
});
const chatroomRow = (mongoId, overrides = {}) => ({
    mongoId, name: "chat_" + mongoId, isPublic: false, creatorMongoId: "u1", ownerMongoId: "u2", image: null,
    createdAt: D1, updatedAt: D2, ...overrides,
});
const channelRow = (mongoId, overrides = {}) => ({
    mongoId, chatroomMongoId: "c1", name: "canale_" + mongoId, forAdmin: false, createdAt: D1, ...overrides,
});
const invitationRow = (mongoId, overrides = {}) => ({
    mongoId, chatroomMongoId: "c1", senderMongoId: "u1", recipientMongoId: "u2", accepted: false,
    expirationDate: D2, originalMaxAge: 604800000, createdAt: D1, updatedAt: D1, ...overrides,
});
const messageRow = (mongoId, overrides = {}) => ({
    mongoId, channelMongoId: "ch1", userMongoId: "u1", text: "ciao", media: [], createdAt: D1, ...overrides,
});

// --- writeUsers ---

test("writeUsers: una INSERT per utente, nell'ordine, con le colonne e i valori giusti, e restituisce _id -> id", async () => {
    const connection = fakeConnection();
    const ids = await writeUsers(connection, [userRow("u1", { isAdmin: true, profilePicture: "foto.png" }), userRow("u2")]);

    assert.strictEqual(connection.calls.length, 2);
    assert.deepStrictEqual(connection.calls[0].columns, [
        "username", "email", "password_salt", "password_hash", "profile_picture", "is_admin", "is_verified", "created_at",
    ]);
    assert.deepStrictEqual(connection.calls[0].params, ["nome_u1", "u1@prova.test", "salt", "hash", "foto.png", true, false, D1]);
    assert.deepStrictEqual(connection.calls[1].params.slice(0, 2), ["nome_u2", "u2@prova.test"]);
    assert.deepStrictEqual([...ids], [["u1", 101], ["u2", 102]]);
});

test("writeUsers: la foto mancante resta null (non il testo \"null\" e non undefined)", async () => {
    const connection = fakeConnection();
    await writeUsers(connection, [userRow("u1")]);

    assert.strictEqual(connection.calls[0].params[4], null);
});

test("writeUsers con elenco vuoto non scrive e restituisce una corrispondenza vuota", async () => {
    const connection = fakeConnection();
    const ids = await writeUsers(connection, []);

    assert.strictEqual(connection.calls.length, 0);
    assert.strictEqual(ids.size, 0);
});

// --- writeChatrooms ---

const userIds = () => new Map([["u1", 101], ["u2", 102]]);

test("writeChatrooms: creator_id e owner_id sono gli id di MySQL, e restituisce _id -> id", async () => {
    const connection = fakeConnection();
    const ids = await writeChatrooms(connection, [chatroomRow("c1", { isPublic: true }), chatroomRow("c2", { image: "x.png" })], userIds());

    assert.deepStrictEqual(connection.calls[0].columns, ["name", "is_public", "creator_id", "owner_id", "image", "created_at", "updated_at"]);
    assert.deepStrictEqual(connection.calls[0].params, ["chat_c1", true, 101, 102, null, D1, D2]);
    assert.strictEqual(connection.calls[1].params[4], "x.png");
    assert.deepStrictEqual([...ids], [["c1", 201], ["c2", 202]]);
});

test("writeChatrooms: un creatore che non è nella corrispondenza lancia un errore e non scrive niente", async () => {
    const connection = fakeConnection();

    await assert.rejects(() => writeChatrooms(connection, [chatroomRow("c1", { creatorMongoId: "u9" })], userIds()), /u9/);
    assert.strictEqual(connection.calls.length, 0);
});

// --- writeParticipations ---

const chatroomIds = () => new Map([["c1", 201], ["c2", 202]]);

test("writeParticipations: user_id e chatroom_id sono gli id di MySQL, is_admin com'è", async () => {
    const connection = fakeConnection();
    await writeParticipations(
        connection,
        [{ chatroomMongoId: "c1", userMongoId: "u1", isAdmin: true }, { chatroomMongoId: "c2", userMongoId: "u2", isAdmin: false }],
        userIds(),
        chatroomIds()
    );

    assert.deepStrictEqual(connection.calls[0].columns, ["user_id", "chatroom_id", "is_admin"]);
    assert.deepStrictEqual(connection.calls.map((c) => c.params), [[101, 201, true], [102, 202, false]]);
});

test("writeParticipations: un utente o una chatroom che non sono nella corrispondenza lanciano un errore", async () => {
    await assert.rejects(
        () => writeParticipations(fakeConnection(), [{ chatroomMongoId: "c1", userMongoId: "u9", isAdmin: false }], userIds(), chatroomIds()),
        /u9/
    );
    await assert.rejects(
        () => writeParticipations(fakeConnection(), [{ chatroomMongoId: "c9", userMongoId: "u1", isAdmin: false }], userIds(), chatroomIds()),
        /c9/
    );
});

// --- writeChannels ---

test("writeChannels: chatroom_id è l'id di MySQL, e restituisce _id -> id", async () => {
    const connection = fakeConnection();
    const ids = await writeChannels(connection, [channelRow("ch1", { forAdmin: true }), channelRow("ch2", { chatroomMongoId: "c2" })], chatroomIds());

    assert.deepStrictEqual(connection.calls[0].columns, ["chatroom_id", "name", "for_admin", "created_at"]);
    assert.deepStrictEqual(connection.calls.map((c) => c.params), [[201, "canale_ch1", true, D1], [202, "canale_ch2", false, D1]]);
    assert.deepStrictEqual([...ids], [["ch1", 301], ["ch2", 302]]);
});

test("writeChannels: una chatroom che non è nella corrispondenza lancia un errore", async () => {
    await assert.rejects(() => writeChannels(fakeConnection(), [channelRow("ch1", { chatroomMongoId: "c9" })], chatroomIds()), /c9/);
});

// --- writeInvitations ---

test("writeInvitations: mittente, destinatario e chatroom sono id di MySQL; mittente, scadenza e durata null restano null", async () => {
    const connection = fakeConnection();
    await writeInvitations(
        connection,
        [
            invitationRow("i1", { accepted: true }),
            invitationRow("i2", { senderMongoId: null, expirationDate: null, originalMaxAge: null }),
        ],
        userIds(),
        chatroomIds()
    );

    assert.deepStrictEqual(connection.calls[0].columns, [
        "sender_id", "recipient_id", "chatroom_id", "accepted", "expiration_date", "original_max_age", "created_at", "updated_at",
    ]);
    assert.deepStrictEqual(connection.calls[0].params, [101, 102, 201, true, D2, 604800000, D1, D1]);
    assert.deepStrictEqual(connection.calls[1].params, [null, 102, 201, false, null, null, D1, D1]);
});

test("writeInvitations: un destinatario che non è nella corrispondenza lancia un errore (mittente null invece no)", async () => {
    await assert.rejects(
        () => writeInvitations(fakeConnection(), [invitationRow("i1", { recipientMongoId: "u9" })], userIds(), chatroomIds()),
        /u9/
    );
    await writeInvitations(fakeConnection(), [invitationRow("i1", { senderMongoId: null })], userIds(), chatroomIds());
});

// --- writeMessages ---

const channelIds = () => new Map([["ch1", 301], ["ch2", 302]]);

test("writeMessages: messaggio con id di MySQL e utente null, poi una riga di media per indirizzo con position da 0", async () => {
    const connection = fakeConnection();
    const result = await writeMessages(
        connection,
        [
            messageRow("m1", { media: ["https://a/1", "https://a/2"] }),
            messageRow("m2", { userMongoId: null, channelMongoId: "ch2", text: "" }),
        ],
        userIds(),
        channelIds()
    );

    assert.deepStrictEqual(connection.calls.map((c) => c.table), ["messages", "message_media", "message_media", "messages"]);
    assert.deepStrictEqual(connection.calls[0].columns, ["user_id", "channel_id", "text", "created_at"]);
    assert.deepStrictEqual(connection.calls[0].params, [101, 301, "ciao", D1]);
    assert.deepStrictEqual(connection.calls[1].columns, ["message_id", "position", "url"]);
    assert.deepStrictEqual(connection.calls[1].params, [401, 0, "https://a/1"]);
    assert.deepStrictEqual(connection.calls[2].params, [401, 1, "https://a/2"]);
    assert.deepStrictEqual(connection.calls[3].params, [null, 302, "", D1]);
    assert.deepStrictEqual(result, { messages: 2, media: 2 });
});

test("writeMessages: un canale o un utente (non null) che non sono nella corrispondenza lanciano un errore", async () => {
    await assert.rejects(() => writeMessages(fakeConnection(), [messageRow("m1", { channelMongoId: "ch9" })], userIds(), channelIds()), /ch9/);
    await assert.rejects(() => writeMessages(fakeConnection(), [messageRow("m1", { userMongoId: "u9" })], userIds(), channelIds()), /u9/);
});

// --- writeImport: tutto insieme, nell'ordine ---

const plans = () => ({
    users: [userRow("u1"), userRow("u2")],
    chatrooms: [chatroomRow("c1")],
    participations: [{ chatroomMongoId: "c1", userMongoId: "u1", isAdmin: true }],
    channels: [channelRow("ch1")],
    invitations: [invitationRow("i1")],
    messages: [messageRow("m1", { media: ["https://a/1"] })],
});

test("writeImport scrive le tabelle nell'ordine giusto e restituisce quante righe ha scritto per tabella", async () => {
    const connection = fakeConnection();
    const counts = await writeImport(connection, plans());

    const order = [];
    for (const call of connection.calls) if (order[order.length - 1] !== call.table) order.push(call.table);
    assert.deepStrictEqual(order, ["users", "chatrooms", "participations", "channels", "invitations", "messages", "message_media"]);
    assert.deepStrictEqual(counts, {
        users: 2, chatrooms: 1, participations: 1, channels: 1, invitations: 1, messages: 1, message_media: 1,
    });
});

test("writeImport: gli id di una tabella finiscono nelle chiavi esterne delle successive", async () => {
    const connection = fakeConnection();
    await writeImport(connection, plans());

    const byTable = (t) => connection.calls.filter((c) => c.table === t);
    assert.deepStrictEqual(byTable("chatrooms")[0].params.slice(2, 4), [101, 102]);
    assert.deepStrictEqual(byTable("participations")[0].params, [101, 201, true]);
    assert.deepStrictEqual(byTable("channels")[0].params.slice(0, 1), [201]);
    assert.deepStrictEqual(byTable("messages")[0].params.slice(0, 2), [101, 301]);
    assert.deepStrictEqual(byTable("message_media")[0].params.slice(0, 2), [401, 0]);
});

test("writeImport: se una INSERT fallisce l'errore esce (così lo script può fare il ROLLBACK) e le tabelle dopo non si toccano", async () => {
    const connection = fakeConnection("channels");

    await assert.rejects(() => writeImport(connection, plans()), /errore finto su channels/);
    const tables = new Set(connection.calls.map((c) => c.table));
    assert.ok(!tables.has("invitations") && !tables.has("messages") && !tables.has("message_media"));
});

test("writeImport con piani vuoti non scrive niente e restituisce tutti zeri", async () => {
    const connection = fakeConnection();
    const counts = await writeImport(connection, { users: [], chatrooms: [], participations: [], channels: [], invitations: [], messages: [] });

    assert.strictEqual(connection.calls.length, 0);
    assert.deepStrictEqual(counts, { users: 0, chatrooms: 0, participations: 0, channels: 0, invitations: 0, messages: 0, message_media: 0 });
});
