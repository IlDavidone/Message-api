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

async function callCreateChannel(chatroomId, channelName, user) {
    const { createChannel } = require("../controllers/channelUtils");
    const res = fakeResponse();
    await createChannel({ params: { id: chatroomId, name: channelName }, user: { _id: user._id } }, res);
    console.log(res.statusCode, res.body);

    return res;
}

test("[mysql] createChannel crea un canale in una chatroom MySQL e risponde 201", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);

    const res = await callCreateChannel(chatroomId, "generale", owner);

    assert.strictEqual(res.statusCode, 201);
    assert.strictEqual(res.body.channelInsertion.name, "generale");
    assert.strictEqual(res.body.channelInsertion.forAdmin, false);
    assert.strictEqual(String(res.body.channelInsertion.chatroomId), String(chatroomId));

    const channelRepository = require("../repositories/channelRepository");
    const channels = await channelRepository.findByChatroomId(chatroomId);
    assert.deepStrictEqual(channels.map((channel) => channel.name), ["generale"]);
});

test("[mysql] createChannel risponde 409 se il nome esiste già nella chatroom, anche con le maiuscole diverse", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);

    const first = await callCreateChannel(chatroomId, "generale", owner);
    const second = await callCreateChannel(chatroomId, "GENERALE", owner);

    assert.strictEqual(first.statusCode, 201);
    assert.strictEqual(second.statusCode, 409);

    const channelRepository = require("../repositories/channelRepository");
    assert.strictEqual((await channelRepository.findByChatroomId(chatroomId)).length, 1);
});

test("[mysql] createChannel crea un canale con lo stesso nome in un'altra chatroom", { skip }, async () => {
    const owner = await insertSampleUser();
    const firstId = await insertChatroomWithOwner(owner);
    const secondId = await insertChatroomWithOwner(owner);

    await callCreateChannel(firstId, "generale", owner);
    const res = await callCreateChannel(secondId, "generale", owner);

    assert.strictEqual(res.statusCode, 201);
});
