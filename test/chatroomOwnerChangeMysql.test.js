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

async function createChatroomWithOwner(owner) {
    const chatroomRepository = require("../repositories/chatroomRepository");

    return await chatroomRepository.create(owner, uniqueName("c"));
}

async function addPartecipant(chatroomId, user) {
    await getMysqlPool().execute(
        "INSERT INTO participations (user_id, chatroom_id, is_admin) VALUES (?, ?, FALSE)",
        [user._id, chatroomId]
    );
}

async function callUpdateChatroom(chatroomId, ownerUsername, requester) {
    const { updateChatroom } = require("../controllers/chatroomUtils");
    const res = fakeResponse();
    await updateChatroom({ params: { id: String(chatroomId) }, body: { owner: ownerUsername }, user: { _id: requester._id } }, res);

    return res;
}

test("[mysql] updateChatroom cambia il proprietario, rende admin il nuovo e lascia admin il vecchio, e risponde 200", { skip }, async () => {
    const owner = await insertSampleUser();
    const newOwner = await insertSampleUser();
    const chatroom = await createChatroomWithOwner(owner);
    await addPartecipant(chatroom._id, newOwner);

    const res = await callUpdateChatroom(chatroom._id, newOwner.username, owner);

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(String(res.body.owner), String(newOwner._id));

    const chatroomRepository = require("../repositories/chatroomRepository");
    assert.strictEqual(String((await chatroomRepository.findById(chatroom._id)).owner), String(newOwner._id));
    assert.strictEqual(await chatroomRepository.isAdmin(chatroom._id, newOwner._id), true);
    assert.strictEqual(await chatroomRepository.isAdmin(chatroom._id, owner._id), true);
});

test("[mysql] updateChatroom risponde 403 se chi chiede è admin ma non proprietario, e il proprietario non cambia", { skip }, async () => {
    const owner = await insertSampleUser();
    const admin = await insertSampleUser();
    const other = await insertSampleUser();
    const chatroom = await createChatroomWithOwner(owner);
    await addPartecipant(chatroom._id, admin);
    await addPartecipant(chatroom._id, other);
    await getMysqlPool().execute(
        "UPDATE participations SET is_admin = TRUE WHERE user_id = ? AND chatroom_id = ?",
        [admin._id, chatroom._id]
    );

    const res = await callUpdateChatroom(chatroom._id, other.username, admin);

    assert.strictEqual(res.statusCode, 403);

    const chatroomRepository = require("../repositories/chatroomRepository");
    assert.strictEqual(String((await chatroomRepository.findById(chatroom._id)).owner), String(owner._id));
});

test("[mysql] updateChatroom risponde 404 se il nuovo proprietario non esiste", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroom = await createChatroomWithOwner(owner);

    const res = await callUpdateChatroom(chatroom._id, uniqueName("nessuno"), owner);

    assert.strictEqual(res.statusCode, 404);

    const chatroomRepository = require("../repositories/chatroomRepository");
    assert.strictEqual(String((await chatroomRepository.findById(chatroom._id)).owner), String(owner._id));
});

test("[mysql] updateChatroom risponde 400 se il nuovo proprietario esiste ma non è partecipante, e il proprietario non cambia", { skip }, async () => {
    const owner = await insertSampleUser();
    const stranger = await insertSampleUser();
    const chatroom = await createChatroomWithOwner(owner);

    const res = await callUpdateChatroom(chatroom._id, stranger.username, owner);

    assert.strictEqual(res.statusCode, 400);

    const chatroomRepository = require("../repositories/chatroomRepository");
    assert.strictEqual(String((await chatroomRepository.findById(chatroom._id)).owner), String(owner._id));
});

test("[mysql] updateChatroom risponde 403 e non 404 se chi chiede non è il proprietario e l'username non esiste", { skip }, async () => {
    const owner = await insertSampleUser();
    const stranger = await insertSampleUser();
    const chatroom = await createChatroomWithOwner(owner);

    const res = await callUpdateChatroom(chatroom._id, uniqueName("nessuno"), stranger);

    assert.strictEqual(res.statusCode, 403);
});

test("[mysql] updateChatroom risponde 404 se la chatroom non esiste", { skip }, async () => {
    const owner = await insertSampleUser();
    const newOwner = await insertSampleUser();

    const res = await callUpdateChatroom(2000000000, newOwner.username, owner);

    assert.strictEqual(res.statusCode, 404);
});
