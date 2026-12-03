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

async function callCreateChatroom(name, user) {
    const { createChatroom } = require("../controllers/chatroomUtils");
    const res = fakeResponse();
    await createChatroom({ params: { name: name }, user: { _id: user._id } }, res);
    console.log(res.statusCode, res.body);

    return res;
}

test("[mysql] createChatroom crea la chatroom con il proprietario come partecipante e admin e risponde 201", { skip }, async () => {
    const owner = await insertSampleUser();
    const name = uniqueName("c");

    const res = await callCreateChatroom(name, owner);

    assert.strictEqual(res.statusCode, 201);
    assert.strictEqual(res.body.name, name);
    assert.strictEqual(String(res.body.owner), String(owner._id));

    const chatroomRepository = require("../repositories/chatroomRepository");
    const chatroom = await chatroomRepository.findByName(name);
    assert.deepStrictEqual(chatroom.partecipants.map((item) => String(item.id)), [String(owner._id)]);
    assert.deepStrictEqual(chatroom.admins.map((item) => String(item.id)), [String(owner._id)]);
});

test("[mysql] createChatroom risponde 409 se il nome esiste già, anche con le maiuscole diverse", { skip }, async () => {
    const owner = await insertSampleUser();
    const otherUser = await insertSampleUser();
    const name = uniqueName("c");

    const first = await callCreateChatroom(name, owner);
    const second = await callCreateChatroom(name.toUpperCase(), otherUser);

    assert.strictEqual(first.statusCode, 201);
    assert.strictEqual(second.statusCode, 409);

    const chatroomRepository = require("../repositories/chatroomRepository");
    const chatroom = await chatroomRepository.findByName(name);
    assert.strictEqual(chatroom.partecipants.length, 1);
});

test("[mysql] createChatroom crea la chatroom se il nome è contenuto in quello di una chatroom esistente", { skip }, async () => {
    const owner = await insertSampleUser();
    const name = uniqueName("rosso");

    await callCreateChatroom(name, owner);
    const res = await callCreateChatroom(name.slice(0, -3), owner);

    assert.strictEqual(res.statusCode, 201);
});

test("[mysql] createChatroom risponde 404 se l'utente non esiste e non crea la chatroom", { skip }, async () => {
    const name = uniqueName("c");

    const res = await callCreateChatroom(name, { _id: 2000000000 });

    assert.strictEqual(res.statusCode, 404);

    const chatroomRepository = require("../repositories/chatroomRepository");
    assert.strictEqual(await chatroomRepository.findByName(name), null);
});
