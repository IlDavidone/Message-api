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

async function insertMember(chatroomId, member) {
    await getMysqlPool().execute(
        "INSERT INTO participations (user_id, chatroom_id, is_admin) VALUES (?, ?, FALSE)",
        [member._id, chatroomId]
    );
}

async function insertChannel(chatroomId, name, forAdmin) {
    await getMysqlPool().execute(
        "INSERT INTO channels (chatroom_id, name, for_admin, created_at) VALUES (?, ?, ?, NOW())",
        [chatroomId, name, forAdmin]
    );
}

async function callMiddleware(chatroomId, channelName, user) {
    const { channelForAdminValidation } = require("../middleware/channelForAdminValidation");
    const res = fakeResponse();
    let nextCalled = false;
    await channelForAdminValidation({ params: { id: chatroomId, name: channelName }, user: { _id: user._id } }, res, () => {
        nextCalled = true;
    });
    console.log(res.statusCode, res.body, nextCalled);

    return { res, nextCalled };
}

async function insertChatroomWithChannels() {
    const owner = await insertSampleUser();
    const member = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);
    await insertMember(chatroomId, member);
    await insertChannel(chatroomId, "generale", false);
    await insertChannel(chatroomId, "annunci", true);

    return { owner, member, chatroomId };
}

test("[mysql] channelForAdminValidation risponde 403 a un partecipante che non è admin su un canale per admin", { skip }, async () => {
    const { member, chatroomId } = await insertChatroomWithChannels();

    const { res, nextCalled } = await callMiddleware(chatroomId, "annunci", member);

    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(nextCalled, false);
});

test("[mysql] channelForAdminValidation lascia passare un admin su un canale per admin", { skip }, async () => {
    const { owner, chatroomId } = await insertChatroomWithChannels();

    const { res, nextCalled } = await callMiddleware(chatroomId, "annunci", owner);

    assert.strictEqual(res.statusCode, undefined);
    assert.strictEqual(nextCalled, true);
});

test("[mysql] channelForAdminValidation lascia passare un partecipante su un canale non per admin", { skip }, async () => {
    const { member, chatroomId } = await insertChatroomWithChannels();

    const { res, nextCalled } = await callMiddleware(chatroomId, "generale", member);

    assert.strictEqual(res.statusCode, undefined);
    assert.strictEqual(nextCalled, true);
});

test("[mysql] channelForAdminValidation risponde 404 a un canale che non esiste nella chatroom", { skip }, async () => {
    const { owner, chatroomId } = await insertChatroomWithChannels();

    const { res, nextCalled } = await callMiddleware(chatroomId, "inesistente", owner);

    assert.strictEqual(res.statusCode, 404);
    assert.strictEqual(nextCalled, false);
});

test("[mysql] channelForAdminValidation risponde 404 a una chatroom che non esiste", { skip }, async () => {
    const user = await insertSampleUser();

    const { res, nextCalled } = await callMiddleware(2147483647, "generale", user);

    assert.strictEqual(res.statusCode, 404);
    assert.strictEqual(nextCalled, false);
});

test("[mysql] channelForAdminValidation risponde 400 a un id di chatroom che non è valido", { skip }, async () => {
    const user = await insertSampleUser();

    const { res, nextCalled } = await callMiddleware("abc", "generale", user);

    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(nextCalled, false);
});
