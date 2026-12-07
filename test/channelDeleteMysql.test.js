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

async function insertChatroomWithOwner(owner) {
    const [result] = await getMysqlPool().execute(
        "INSERT INTO chatrooms (name, is_public, creator_id, owner_id, created_at, updated_at) VALUES (?, FALSE, ?, ?, NOW(), NOW())",
        [uniqueName("c"), owner._id, owner._id]
    );
    await getMysqlPool().execute(
        "INSERT INTO participations (user_id, chatroom_id, is_admin) VALUES (?, ?, TRUE)",
        [owner._id, result.insertId]
    );

    return result.insertId;
}

async function insertChannel(chatroomId, name) {
    const [result] = await getMysqlPool().execute(
        "INSERT INTO channels (chatroom_id, name, for_admin, created_at) VALUES (?, ?, FALSE, NOW())",
        [chatroomId, name]
    );

    return result.insertId;
}

async function insertMessage(userId, channelId, text) {
    await getMysqlPool().execute(
        "INSERT INTO messages (user_id, channel_id, text, created_at) VALUES (?, ?, ?, NOW())",
        [userId, channelId, text]
    );
}

async function countMessages(channelId) {
    const [rows] = await getMysqlPool().execute("SELECT COUNT(*) AS n FROM messages WHERE channel_id = ?", [channelId]);

    return rows[0].n;
}

async function callDeleteChannel(chatroomId, channelName) {
    const { deleteChannel } = require("../controllers/channelUtils");
    const res = fakeResponse();
    await deleteChannel({ params: { id: String(chatroomId), name: channelName } }, res);

    return res;
}

async function withFailingRemove(run) {
    const channelRepository = require("../repositories/channelRepository");
    const originalRemove = channelRepository.remove;
    const state = { calls: 0 };

    channelRepository.remove = async () => {
        state.calls++;
        throw new Error("Guasto di prova sulla cancellazione");
    };

    try {
        await run(state);
    } finally {
        channelRepository.remove = originalRemove;
    }
}

test("[mysql] deleteChannel cancella il canale, risponde 200 con il canale cancellato e lascia gli altri", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);
    const channelId = await insertChannel(chatroomId, "generale");
    await insertChannel(chatroomId, "annunci");

    const res = await callDeleteChannel(chatroomId, "generale");

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.existingChannel.name, "generale");
    assert.strictEqual(String(res.body.existingChannel._id), String(channelId));

    const channelRepository = require("../repositories/channelRepository");
    assert.deepStrictEqual((await channelRepository.findByChatroomId(chatroomId)).map((channel) => channel.name), ["annunci"]);
});

test("[mysql] deleteChannel con il nome in maiuscolo cancella lo stesso il canale", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);
    await insertChannel(chatroomId, "generale");

    const res = await callDeleteChannel(chatroomId, "GENERALE");

    assert.strictEqual(res.statusCode, 200);
});

test("[mysql] deleteChannel cancella anche i messaggi del canale e lascia quelli degli altri canali", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);
    const channelId = await insertChannel(chatroomId, "generale");
    const otherChannelId = await insertChannel(chatroomId, "annunci");
    await insertMessage(owner._id, channelId, "uno");
    await insertMessage(owner._id, channelId, "due");
    await insertMessage(owner._id, otherChannelId, "tre");

    const res = await callDeleteChannel(chatroomId, "generale");

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(await countMessages(channelId), 0);
    assert.strictEqual(await countMessages(otherChannelId), 1);
});

test("[mysql] deleteChannel non cancella il canale con lo stesso nome di un'altra chatroom", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);
    const otherChatroomId = await insertChatroomWithOwner(owner);
    await insertChannel(chatroomId, "generale");
    await insertChannel(otherChatroomId, "generale");

    const res = await callDeleteChannel(chatroomId, "generale");

    assert.strictEqual(res.statusCode, 200);

    const channelRepository = require("../repositories/channelRepository");
    assert.strictEqual(await channelRepository.findByName(chatroomId, "generale"), null);
    assert.ok(await channelRepository.findByName(otherChatroomId, "generale"));
});

test("[mysql] deleteChannel con un nome con il punto non cancella un canale che combacerebbe come regex e risponde 404", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);
    await insertChannel(chatroomId, "abc");

    const res = await callDeleteChannel(chatroomId, "a.c");

    assert.strictEqual(res.statusCode, 404);

    const channelRepository = require("../repositories/channelRepository");
    assert.ok(await channelRepository.findByName(chatroomId, "abc"));
});

test("[mysql] deleteChannel con una parentesi nel nome risponde 404 e non 500", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);

    const res = await callDeleteChannel(chatroomId, "(");

    assert.strictEqual(res.statusCode, 404);
});

test("[mysql] deleteChannel con un canale che non esiste risponde 404", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);

    const res = await callDeleteChannel(chatroomId, "nonesiste");

    assert.strictEqual(res.statusCode, 404);
});

test("[mysql] deleteChannel con una chatroom che non esiste risponde 404", { skip }, async () => {
    const res = await callDeleteChannel(2000000000, "generale");

    assert.strictEqual(res.statusCode, 404);
});

test("[mysql] deleteChannel con un id di chatroom non valido risponde 400", { skip }, async () => {
    const res = await callDeleteChannel("abc", "generale");

    assert.strictEqual(res.statusCode, 400);
});

test("[mysql] deleteChannel, se la cancellazione fallisce, risponde 500 e il canale c'è ancora", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);
    await insertChannel(chatroomId, "generale");

    await withFailingRemove(async (state) => {
        const res = await callDeleteChannel(chatroomId, "generale");

        assert.strictEqual(res.statusCode, 500);
        assert.strictEqual(state.calls, 1);
    });

    const channelRepository = require("../repositories/channelRepository");
    assert.ok(await channelRepository.findByName(chatroomId, "generale"));
});

test("[mysql] deleteChannel, se il canale sparisce prima della cancellazione (remove risponde false), risponde 404", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);
    await insertChannel(chatroomId, "generale");

    const channelRepository = require("../repositories/channelRepository");
    const originalRemove = channelRepository.remove;
    channelRepository.remove = async () => false;

    try {
        const res = await callDeleteChannel(chatroomId, "generale");

        assert.strictEqual(res.statusCode, 404);
    } finally {
        channelRepository.remove = originalRemove;
    }
});
