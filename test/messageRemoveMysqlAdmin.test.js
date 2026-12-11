const { test, after } = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const fs = require("node:fs");
const mongoose = require("mongoose");

const envPath = path.join(__dirname, "..", ".env");
if (fs.existsSync(envPath)) {
    process.loadEnvFile(envPath);
}

process.env.DATA_STORE = "mysql";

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

async function insertMysqlChatroom(owner, member) {
    const [result] = await getMysqlPool().execute(
        "INSERT INTO chatrooms (name, is_public, creator_id, owner_id, created_at, updated_at) VALUES (?, FALSE, ?, ?, NOW(), NOW())",
        [uniqueName("c"), owner._id, owner._id]
    );
    await getMysqlPool().execute(
        "INSERT INTO participations (user_id, chatroom_id, is_admin) VALUES (?, ?, TRUE), (?, ?, FALSE)",
        [owner._id, result.insertId, member._id, result.insertId]
    );

    return result.insertId;
}

async function insertMysqlMessage(chatroomId, author) {
    const [channel] = await getMysqlPool().execute(
        "INSERT INTO channels (chatroom_id, name, for_admin, created_at) VALUES (?, ?, FALSE, NOW())",
        [chatroomId, uniqueName("ch")]
    );
    const [message] = await getMysqlPool().execute(
        "INSERT INTO messages (user_id, channel_id, text, created_at) VALUES (?, ?, 'messaggio di prova', NOW())",
        [author._id, channel.insertId]
    );

    return { _id: message.insertId };
}

async function callRemoveMessage(message, user) {
    const { removeMessage } = require("../controllers/messageUtils");
    const res = fakeResponse();
    await removeMessage({ params: { id: String(message._id) }, user: { _id: user._id } }, res);
    console.log(res.statusCode, res.body);

    return res;
}

test("[mysql] removeMessage permette all'admin di una chatroom MySQL di cancellare il messaggio di un altro", { skip }, async () => {
    const admin = await insertSampleUser();
    const member = await insertSampleUser();
    const chatroomId = await insertMysqlChatroom(admin, member);
    const author = await insertSampleUser();
    const message = await insertMysqlMessage(chatroomId, author);

    const res = await callRemoveMessage(message, admin);

    assert.strictEqual(res.statusCode, 200);
});

test("[mysql] removeMessage risponde 403 a un partecipante che non è admin di una chatroom MySQL", { skip }, async () => {
    const admin = await insertSampleUser();
    const member = await insertSampleUser();
    const chatroomId = await insertMysqlChatroom(admin, member);
    const author = await insertSampleUser();
    const message = await insertMysqlMessage(chatroomId, author);

    const res = await callRemoveMessage(message, member);

    assert.strictEqual(res.statusCode, 403);
});
