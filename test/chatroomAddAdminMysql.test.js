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

async function insertChatroom(owner, members) {
    const name = uniqueName("c");
    const [result] = await getMysqlPool().execute(
        "INSERT INTO chatrooms (name, is_public, creator_id, owner_id, created_at, updated_at) VALUES (?, FALSE, ?, ?, NOW(), NOW())",
        [name, owner._id, owner._id]
    );
    await getMysqlPool().execute(
        "INSERT INTO participations (user_id, chatroom_id, is_admin) VALUES (?, ?, TRUE)",
        [owner._id, result.insertId]
    );
    for (const member of members) {
        await getMysqlPool().execute(
            "INSERT INTO participations (user_id, chatroom_id, is_admin) VALUES (?, ?, FALSE)",
            [member._id, result.insertId]
        );
    }

    return { id: result.insertId, name };
}

async function callAddAdmin(chatroomName, requester, targetUsername) {
    const { addAdminToChatroom } = require("../controllers/chatroomUtils");
    const res = fakeResponse();
    await addAdminToChatroom({ params: { name: chatroomName }, body: { name: targetUsername }, user: { _id: requester._id } }, res);
    console.log(res.statusCode, res.body);

    return res;
}

test("[mysql] addAdminToChatroom permette al proprietario di rendere admin un partecipante", { skip }, async () => {
    const owner = await insertSampleUser();
    const member = await insertSampleUser();
    const chatroom = await insertChatroom(owner, [member]);

    const res = await callAddAdmin(chatroom.name, owner, member.username);

    assert.strictEqual(res.statusCode, 200);
    assert.ok(res.body.updatedChatroom.admins.some((admin) => String(admin.id) === String(member._id)));

    const chatroomRepository = require("../repositories/chatroomRepository");
    assert.strictEqual(await chatroomRepository.isAdmin(chatroom.id, member._id), true);
});

test("[mysql] addAdminToChatroom risponde 400 se l'utente non è partecipante della chatroom", { skip }, async () => {
    const owner = await insertSampleUser();
    const outsider = await insertSampleUser();
    const chatroom = await insertChatroom(owner, []);

    const res = await callAddAdmin(chatroom.name, owner, outsider.username);

    assert.strictEqual(res.statusCode, 400);
});

test("[mysql] addAdminToChatroom risponde 409 se l'utente è già admin", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroom = await insertChatroom(owner, []);

    const res = await callAddAdmin(chatroom.name, owner, owner.username);

    assert.strictEqual(res.statusCode, 409);
});

test("[mysql] addAdminToChatroom risponde 403 se chi chiede non è il proprietario", { skip }, async () => {
    const owner = await insertSampleUser();
    const member = await insertSampleUser();
    const chatroom = await insertChatroom(owner, [member]);

    const res = await callAddAdmin(chatroom.name, member, member.username);

    assert.strictEqual(res.statusCode, 403);
});
