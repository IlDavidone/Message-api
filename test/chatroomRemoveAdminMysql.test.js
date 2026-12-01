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
    for (const { user, admin } of members) {
        await getMysqlPool().execute(
            "INSERT INTO participations (user_id, chatroom_id, is_admin) VALUES (?, ?, ?)",
            [user._id, result.insertId, admin]
        );
    }

    return { id: result.insertId, name };
}

async function callRemoveAdmin(chatroomName, requester, targetUsername) {
    const { removeAdminInChatroom } = require("../controllers/chatroomUtils");
    const res = fakeResponse();
    await removeAdminInChatroom({ params: { name: chatroomName }, body: { name: targetUsername }, user: { _id: requester._id } }, res);
    console.log(res.statusCode, res.body);

    return res;
}

test("[mysql] removeAdminInChatroom permette al proprietario di togliere un admin", { skip }, async () => {
    const owner = await insertSampleUser();
    const admin = await insertSampleUser();
    const chatroom = await insertChatroom(owner, [{ user: admin, admin: true }]);

    const res = await callRemoveAdmin(chatroom.name, owner, admin.username);

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.updatedChatroom.admins.some((a) => String(a.id) === String(admin._id)), false);
    assert.ok(res.body.updatedChatroom.partecipants.some((p) => String(p.id) === String(admin._id)));

    const chatroomRepository = require("../repositories/chatroomRepository");
    assert.strictEqual(await chatroomRepository.isAdmin(chatroom.id, admin._id), false);
});

test("[mysql] removeAdminInChatroom risponde 409 se il proprietario prova a togliere sé stesso", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroom = await insertChatroom(owner, []);

    const res = await callRemoveAdmin(chatroom.name, owner, owner.username);

    assert.strictEqual(res.statusCode, 409);
});

test("[mysql] removeAdminInChatroom risponde 400 se l'utente non è admin", { skip }, async () => {
    const owner = await insertSampleUser();
    const member = await insertSampleUser();
    const chatroom = await insertChatroom(owner, [{ user: member, admin: false }]);

    const res = await callRemoveAdmin(chatroom.name, owner, member.username);

    assert.strictEqual(res.statusCode, 400);
});

test("[mysql] removeAdminInChatroom risponde 403 se chi chiede non è il proprietario", { skip }, async () => {
    const owner = await insertSampleUser();
    const admin = await insertSampleUser();
    const chatroom = await insertChatroom(owner, [{ user: admin, admin: true }]);

    const res = await callRemoveAdmin(chatroom.name, admin, admin.username);

    assert.strictEqual(res.statusCode, 403);
});
