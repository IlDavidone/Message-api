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

async function callSendInvitation(chatroomName, userId, requester) {
    const { sendPartecipantInvitation } = require("../controllers/chatroomUtils");
    const res = fakeResponse();
    await sendPartecipantInvitation({ params: { name: chatroomName, id: String(userId) }, user: { _id: requester._id } }, res);
    console.log(res.statusCode, res.body);

    return res;
}

test("[mysql] sendPartecipantInvitation crea l'invito in attesa e risponde 201", { skip }, async () => {
    const owner = await insertSampleUser();
    const invitee = await insertSampleUser();
    const chatroom = await createChatroomWithOwner(owner);

    const res = await callSendInvitation(chatroom.name, invitee._id, owner);

    assert.strictEqual(res.statusCode, 201);
    assert.strictEqual(String(res.body.chatroomId), String(chatroom._id));
    assert.strictEqual(String(res.body.recipient), String(invitee._id));
    assert.strictEqual(res.body.accepted, false);

    const invitationRepository = require("../repositories/invitationRepository");
    const pending = await invitationRepository.findPending(chatroom._id, invitee._id);
    assert.strictEqual(String(pending._id), String(res.body.id));
});

test("[mysql] sendPartecipantInvitation risponde 400 se l'utente invita sé stesso", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroom = await createChatroomWithOwner(owner);

    const res = await callSendInvitation(chatroom.name, owner._id, owner);

    assert.strictEqual(res.statusCode, 400);
});

test("[mysql] sendPartecipantInvitation risponde 403 se chi invita non è proprietario né admin", { skip }, async () => {
    const owner = await insertSampleUser();
    const partecipant = await insertSampleUser();
    const invitee = await insertSampleUser();
    const chatroom = await createChatroomWithOwner(owner);
    await addPartecipant(chatroom._id, partecipant);

    const res = await callSendInvitation(chatroom.name, invitee._id, partecipant);

    assert.strictEqual(res.statusCode, 403);

    const invitationRepository = require("../repositories/invitationRepository");
    assert.strictEqual(await invitationRepository.findPending(chatroom._id, invitee._id), null);
});

test("[mysql] sendPartecipantInvitation risponde 404 se l'utente invitato non esiste", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroom = await createChatroomWithOwner(owner);

    const res = await callSendInvitation(chatroom.name, 2000000000, owner);

    assert.strictEqual(res.statusCode, 404);
});

test("[mysql] sendPartecipantInvitation risponde 404 se la chatroom non esiste", { skip }, async () => {
    const owner = await insertSampleUser();
    const invitee = await insertSampleUser();

    const res = await callSendInvitation(uniqueName("inesistente"), invitee._id, owner);

    assert.strictEqual(res.statusCode, 404);
});

test("[mysql] sendPartecipantInvitation risponde 409 se l'utente invitato è già partecipante", { skip }, async () => {
    const owner = await insertSampleUser();
    const partecipant = await insertSampleUser();
    const chatroom = await createChatroomWithOwner(owner);
    await addPartecipant(chatroom._id, partecipant);

    const res = await callSendInvitation(chatroom.name, partecipant._id, owner);

    assert.strictEqual(res.statusCode, 409);
});

test("[mysql] sendPartecipantInvitation risponde 409 se l'utente ha già un invito in attesa", { skip }, async () => {
    const owner = await insertSampleUser();
    const invitee = await insertSampleUser();
    const chatroom = await createChatroomWithOwner(owner);

    const first = await callSendInvitation(chatroom.name, invitee._id, owner);
    const second = await callSendInvitation(chatroom.name, invitee._id, owner);

    assert.strictEqual(first.statusCode, 201);
    assert.strictEqual(second.statusCode, 409);
});
