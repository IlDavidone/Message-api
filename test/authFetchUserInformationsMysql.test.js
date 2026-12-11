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

async function insertInvitation(chatroomId, sender, recipient, accepted) {
    const [result] = await getMysqlPool().execute(
        "INSERT INTO invitations (sender_id, recipient_id, chatroom_id, accepted, expiration_date, original_max_age, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, NULL, NOW(), NOW())",
        [sender._id, recipient._id, chatroomId, accepted]
    );

    return result.insertId;
}

async function callFetchUserInformations(userId) {
    const { fetchUserInformations } = require("../controllers/authenticationUtils");
    const res = fakeResponse();
    await fetchUserInformations({ user: { _id: userId } }, res);

    return res;
}

test("[mysql] fetchUserInformations risponde 200 con l'utente, senza passwordHash e passwordSalt", { skip }, async () => {
    const user = await insertSampleUser();

    const res = await callFetchUserInformations(user._id);

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(String(res.body.user._id), String(user._id));
    assert.strictEqual(res.body.user.username, user.username);
    assert.strictEqual(res.body.user.email, user.email);

    const json = JSON.stringify(res.body);
    assert.strictEqual(json.includes("passwordHash"), false);
    assert.strictEqual(json.includes("passwordSalt"), false);
    assert.strictEqual(json.includes('"hash"'), false);
    assert.strictEqual(json.includes('"salt"'), false);
});

test("[mysql] fetchUserInformations elenca in partecipates le chatroom dell'utente", { skip }, async () => {
    const user = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(user);

    const res = await callFetchUserInformations(user._id);

    assert.strictEqual(res.statusCode, 200);
    assert.deepStrictEqual(
        res.body.user.partecipates.map((entry) => String(entry.chatroomId)),
        [String(chatroomId)]
    );
});

test("[mysql] fetchUserInformations risponde 401 con il messaggio di oggi se l'utente non esiste", { skip }, async () => {
    const res = await callFetchUserInformations(2000000000);

    assert.strictEqual(res.statusCode, 401);
    assert.deepStrictEqual(res.body, { message: "Invalid token provided - Please sign-in again" });
});
