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

async function insertChatroomWithOwner(owner) {
    const name = uniqueName("c");
    const [result] = await getMysqlPool().execute(
        "INSERT INTO chatrooms (name, is_public, creator_id, owner_id, created_at, updated_at) VALUES (?, FALSE, ?, ?, NOW(), NOW())",
        [name, owner._id, owner._id]
    );
    await getMysqlPool().execute(
        "INSERT INTO participations (user_id, chatroom_id, is_admin) VALUES (?, ?, TRUE)",
        [owner._id, result.insertId]
    );

    return result.insertId;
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

test("[mysql] chatroomParticipantValidation lascia passare un partecipante", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);

    const { chatroomParticipantValidation } = require("../middleware/chatroomParticipantValidation");
    const res = fakeResponse();
    let nextCalled = false;
    await chatroomParticipantValidation({ params: { id: chatroomId }, user: { _id: owner._id } }, res, () => {
        nextCalled = true;
    });
    console.log(res.statusCode, res.body, nextCalled);

    assert.strictEqual(res.statusCode, undefined);
    assert.strictEqual(nextCalled, true);
});

test("[mysql] chatroomParticipantValidation risponde 403 a un utente che non è partecipante", { skip }, async () => {
    const owner = await insertSampleUser();
    const outsider = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);

    const { chatroomParticipantValidation } = require("../middleware/chatroomParticipantValidation");
    const res = fakeResponse();
    let nextCalled = false;
    await chatroomParticipantValidation({ params: { id: chatroomId }, user: { _id: outsider._id } }, res, () => {
        nextCalled = true;
    });
    console.log(res.statusCode, res.body, nextCalled);

    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(nextCalled, false);
});

test("[mysql] chatroomParticipantValidation risponde 400 a un id di chatroom che non è valido", { skip }, async () => {
    const user = await insertSampleUser();

    const { chatroomParticipantValidation } = require("../middleware/chatroomParticipantValidation");
    const res = fakeResponse();
    let nextCalled = false;
    await chatroomParticipantValidation({ params: { id: "abc" }, user: { _id: user._id } }, res, () => {
        nextCalled = true;
    });
    console.log(res.statusCode, res.body, nextCalled);

    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(nextCalled, false);
});

test("[mysql] chatroomParticipantValidation risponde 404 a una chatroom che non esiste", { skip }, async () => {
    const user = await insertSampleUser();

    const { chatroomParticipantValidation } = require("../middleware/chatroomParticipantValidation");
    const res = fakeResponse();
    let nextCalled = false;
    await chatroomParticipantValidation({ params: { id: 2147483647 }, user: { _id: user._id } }, res, () => {
        nextCalled = true;
    });
    console.log(res.statusCode, res.body, nextCalled);

    assert.strictEqual(res.statusCode, 404);
    assert.strictEqual(nextCalled, false);
});
