const { test } = require("node:test");
const assert = require("node:assert");

const { runImport } = require("../scripts/import/run");

// runImport si prova senza database vero: una connessione finta che registra gli eventi nell'ordine in cui avvengono
// ("database", "count users", "begin", "insert users", "commit", "rollback", ...) e una readData finta che conta quante
// volte viene chiamata.
const TABLES = ["users", "chatrooms", "participations", "channels", "invitations", "messages", "message_media"];

const zeroCounts = () => Object.fromEntries(TABLES.map((table) => [table, 0]));

// databaseName: il nome che SELECT DATABASE() restituisce. countsBefore: righe nelle tabelle PRIMA della transazione
// (quelle che legge la guardia). countsAfter: righe nelle tabelle DOPO la scrittura (quelle che confronta il controllo).
// failOnInsert: ogni INSERT lancia un errore.
const fakeConnection = ({ databaseName = "message_api_import", countsBefore = {}, countsAfter = {}, failOnInsert = false } = {}) => {
    const events = [];
    let inTransaction = false;
    let nextId = 0;
    return {
        events,
        query: async (sql) => {
            if (/^\s*SELECT DATABASE\(\)/.test(sql)) {
                events.push("database");
                return [[{ name: databaseName }]];
            }
            const match = /^\s*SELECT COUNT\(\*\) AS n FROM (\w+)/.exec(sql);
            assert.ok(match, "query non prevista: " + sql);
            events.push("count " + match[1]);
            const counts = { ...zeroCounts(), ...(inTransaction ? countsAfter : countsBefore) };
            return [[{ n: counts[match[1]] }]];
        },
        execute: async (sql) => {
            const match = /^\s*INSERT INTO (\w+)/.exec(sql);
            assert.ok(match, "ogni scrittura deve essere un INSERT: " + sql);
            if (failOnInsert) throw new Error("errore finto in scrittura");
            events.push("insert " + match[1]);
            nextId += 1;
            return [{ insertId: nextId, affectedRows: 1 }];
        },
        beginTransaction: async () => {
            inTransaction = true;
            events.push("begin");
        },
        commit: async () => events.push("commit"),
        rollback: async () => events.push("rollback"),
    };
};

// Una readData finta: restituisce i dati di Mongo e conta le chiamate.
const fakeRead = (data) => {
    const read = {
        calls: 0,
        readData: async () => {
            read.calls += 1;
            return data;
        },
    };
    return read;
};

const emptyData = () => ({ users: [], chatrooms: [], channels: [], invitations: [], messages: [] });

// Dati con un solo utente valido: il piano prevede 1 riga in users e 0 nelle altre tabelle.
const oneUserData = () => ({
    ...emptyData(),
    users: [
        {
            _id: "u1",
            username: "utente_u1",
            email: "utente_u1@example.com",
            passwordSalt: "salt_u1",
            passwordHash: "hash_u1",
            profilePicture: "https://example.com/u1.png",
            admin: false,
            verification: true,
            creationDate: new Date(Date.UTC(2026, 0, 1, 12, 0, 0)),
        },
    ],
});

test("la guardia scatta prima di leggere Mongo: con il database sbagliato readData non viene chiamata", async () => {
    const connection = fakeConnection({ databaseName: "message_api" });
    const read = fakeRead(emptyData());

    await assert.rejects(runImport(connection, read.readData), /message_api_import/); // chiama runImport con la connessione e con read.readData

    assert.strictEqual(read.calls, 0); // quante volte è stata chiamata readData?
    assert.ok(!connection.events.includes("begin"), "non deve partire nessuna transazione");
});

test("la guardia scatta anche con le tabelle non vuote: nessuna lettura di Mongo, nessuna transazione", async () => {
    const connection = fakeConnection({ countsBefore: { messages: 3 } });
    const read = fakeRead(emptyData());

    await assert.rejects(runImport(connection, read.readData, { commit: true }), /invalid row count/);

    assert.strictEqual(read.calls, 0);
    assert.ok(!connection.events.includes("begin"));
    assert.ok(!connection.events.includes("commit"));
});

test("senza commit finisce con ROLLBACK e mai con COMMIT, e dice committed: false", async () => {
    const connection = fakeConnection({ countsAfter: { users: 1 } });
    const read = fakeRead(oneUserData());

    const result = await runImport(connection, read.readData);

    assert.strictEqual(result.committed, false);
    assert.ok(connection.events.includes("insert users"), "la scrittura è avvenuta dentro la prova");
    assert.ok(connection.events.includes("rollback"));
    assert.ok(!connection.events.includes("commit"));
});

test("con commit e i conteggi che tornano fa COMMIT e non fa ROLLBACK, e dice committed: true", async () => {
    const connection = fakeConnection({ countsAfter: { users: 1 } });
    const read = fakeRead(oneUserData());

    const result = await runImport(connection, read.readData, { commit: true });

    assert.strictEqual(result.committed, true);
    assert.ok(connection.events.includes("commit"));
    assert.ok(!connection.events.includes("rollback"));
});

test("con i conteggi che non tornano non fa mai COMMIT, nemmeno con commit: true: ROLLBACK e l'errore elenca le tabelle", async () => {
    // il piano prevede 1 utente e 0 messaggi, ma dopo la scrittura MySQL conta 1 utente e 2 messaggi
    const connection = fakeConnection({ countsAfter: { users: 1, messages: 2 } });
    const read = fakeRead(oneUserData());

    await assert.rejects(runImport(connection, read.readData, { commit: true }), /messages/);

    assert.ok(connection.events.includes("rollback"));
    assert.ok(!connection.events.includes("commit"));
});

test("un errore dentro la scrittura fa ROLLBACK, non fa COMMIT e arriva a chi ha chiamato", async () => {
    const connection = fakeConnection({ failOnInsert: true });
    const read = fakeRead(oneUserData());

    await assert.rejects(runImport(connection, read.readData, { commit: true }), /errore finto in scrittura/);

    assert.ok(connection.events.includes("begin"));
    assert.ok(connection.events.includes("rollback"));
    assert.ok(!connection.events.includes("commit"));
});
