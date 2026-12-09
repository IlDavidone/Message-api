const { test, after } = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const fs = require("node:fs");
const mongoose = require("mongoose");

const envPath = path.join(__dirname, "..", ".env");
if (fs.existsSync(envPath)) {
    process.loadEnvFile(envPath);
}

process.env.USER_STORE = "mysql";
process.env.CHATROOM_STORE = "mysql";
process.env.CHANNEL_STORE = "mysql";
process.env.INVITATION_STORE = "mysql";

const requiredVariables = ["DB_ACCESS_STRING", "DB_HOST", "DB_PORT", "DB_USER", "DB_PASSWORD", "DB_NAME"];
const missing = requiredVariables.filter((name) => !process.env[name]);
const skip = missing.length > 0 ? "Configurazione mancante: " + missing.join(", ") : false;

if (!skip) {
    mongoose.connect(process.env.DB_ACCESS_STRING);
}

let mysqlPool;

function getMysqlPool() {
    if (!mysqlPool) {
        mysqlPool = require("mysql2/promise").createPool({
            host: process.env.DB_HOST,
            port: process.env.DB_PORT,
            user: process.env.DB_USER,
            password: process.env.DB_PASSWORD,
            database: process.env.DB_NAME,
        });
    }

    return mysqlPool;
}

after(async () => {
    if (!skip) {
        await require("../repositories/userRepository").close();
        await require("../repositories/chatroomRepository").close();
    }
    if (mysqlPool) {
        await mysqlPool.end();
    }
    await mongoose.disconnect();
});

function uniqueName(prefix) {
    return prefix + Date.now().toString() + "_" + Math.random().toString(36).slice(2);
}

function fakeResponse() {
    return {
        statusCode: undefined,
        body: undefined,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        },
    };
}

async function insertSampleUser() {
    const userRepository = require("../repositories/userRepository");
    const username = uniqueName("u");

    return await userRepository.insertUser({
        username: username,
        email: username + "@mail.com",
        passwordSalt: "salt",
        passwordHash: "hash",
    });
}

async function createChatroom(owner, name) {
    const chatroomRepository = require("../repositories/chatroomRepository");

    return await chatroomRepository.create(owner, name || uniqueName("c"));
}

async function callDeleteChatroom(name, requester) {
    const { deleteChatroom } = require("../controllers/chatroomUtils");
    const res = fakeResponse();
    await deleteChatroom({ params: { name: name }, user: { _id: requester._id } }, res);

    return res;
}

async function exists(chatroom) {
    const chatroomRepository = require("../repositories/chatroomRepository");

    return (await chatroomRepository.findById(chatroom._id)) !== null;
}

test("[mysql] deleteChatroom risponde 200 al proprietario e la chatroom è già sparita quando la risposta arriva", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroom = await createChatroom(owner);

    const res = await callDeleteChatroom(chatroom.name, owner);

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(await exists(chatroom), false);
});

test("[mysql] deleteChatroom con il nome in maiuscolo cancella la chatroom giusta e lascia le altre", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroom = await createChatroom(owner);
    const other = await createChatroom(owner);

    const res = await callDeleteChatroom(chatroom.name.toUpperCase(), owner);

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(await exists(chatroom), false);
    assert.strictEqual(await exists(other), true);
});

test("[mysql] deleteChatroom con un nome che non esiste risponde 404", { skip }, async () => {
    const owner = await insertSampleUser();

    const res = await callDeleteChatroom(uniqueName("nessuna"), owner);

    assert.strictEqual(res.statusCode, 404);
});

test("[mysql] deleteChatroom risponde 403 a un admin che non è il proprietario e non cancella niente", { skip }, async () => {
    const owner = await insertSampleUser();
    const admin = await insertSampleUser();
    const chatroom = await createChatroom(owner);
    await getMysqlPool().execute(
        "INSERT INTO participations (user_id, chatroom_id, is_admin) VALUES (?, ?, TRUE)",
        [admin._id, chatroom._id]
    );

    const res = await callDeleteChatroom(chatroom.name, admin);

    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(await exists(chatroom), true);
});

test("[mysql] deleteChatroom con un nome parziale risponde 404 e non cancella niente", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroom = await createChatroom(owner);

    const res = await callDeleteChatroom(chatroom.name.slice(0, -2), owner);

    assert.strictEqual(res.statusCode, 404);
    assert.strictEqual(await exists(chatroom), true);
});

test("[mysql] deleteChatroom non usa il nome come regex: con un punto al posto di una lettera risponde 404 e non cancella niente", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroom = await createChatroom(owner);
    const pattern = chatroom.name[0] + "." + chatroom.name.slice(2);

    const res = await callDeleteChatroom(pattern, owner);

    assert.strictEqual(res.statusCode, 404);
    assert.strictEqual(await exists(chatroom), true);
});

test("[mysql] deleteChatroom cancella una chatroom il cui nome ha parentesi e simboli, e non risponde 500", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroom = await createChatroom(owner, "(" + uniqueName("x") + ")+");

    const res = await callDeleteChatroom(chatroom.name, owner);

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(await exists(chatroom), false);
});

test("[mysql] deleteChatroom con un nome vuoto risponde 400", { skip }, async () => {
    const owner = await insertSampleUser();

    const res = await callDeleteChatroom("", owner);

    assert.strictEqual(res.statusCode, 400);
});

for (const [label, failure] of [
    ["lancia un errore", async () => { throw new Error("database error"); }],
    ["risponde false", async () => false],
]) {
    test(`[mysql] deleteChatroom risponde 500 se la cancellazione fallisce (remove ${label}) e la chatroom resta`, { skip }, async () => {
        const owner = await insertSampleUser();
        const chatroom = await createChatroom(owner);
        const chatroomRepository = require("../repositories/chatroomRepository");
        const originalRemove = chatroomRepository.remove;
        let res;

        chatroomRepository.remove = failure;

        try {
            res = await callDeleteChatroom(chatroom.name, owner);
        } finally {
            chatroomRepository.remove = originalRemove;
        }

        assert.strictEqual(res.statusCode, 500);
        assert.strictEqual(await exists(chatroom), true);
    });
}
