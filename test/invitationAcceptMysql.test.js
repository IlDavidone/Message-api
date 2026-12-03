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

async function callAcceptInvitation(invitationId, user) {
    const { acceptInvitation } = require("../controllers/invitationUtils");
    const res = fakeResponse();
    await acceptInvitation({ params: { id: invitationId }, user: { _id: user._id } }, res);
    console.log(res.statusCode, res.body);

    return res;
}

test("[mysql] acceptInvitation accetta l'invito, aggiunge l'utente come partecipante non admin e risponde 200", { skip }, async () => {
    const owner = await insertSampleUser();
    const recipient = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);
    const invitationId = await insertInvitation(chatroomId, owner, recipient, false);

    const res = await callAcceptInvitation(invitationId, recipient);

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.updatedInvitation.accepted, true);

    const chatroomRepository = require("../repositories/chatroomRepository");
    assert.strictEqual(await chatroomRepository.isParticipant(chatroomId, recipient._id), true);
    assert.strictEqual(await chatroomRepository.isAdmin(chatroomId, recipient._id), false);
});

test("[mysql] acceptInvitation risponde 404 se l'invito non esiste", { skip }, async () => {
    const recipient = await insertSampleUser();

    const res = await callAcceptInvitation(2000000000, recipient);

    assert.strictEqual(res.statusCode, 404);
});

test("[mysql] acceptInvitation risponde 403 se l'utente non è il destinatario e l'invito resta non accettato", { skip }, async () => {
    const owner = await insertSampleUser();
    const recipient = await insertSampleUser();
    const stranger = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);
    const invitationId = await insertInvitation(chatroomId, owner, recipient, false);

    const res = await callAcceptInvitation(invitationId, stranger);

    assert.strictEqual(res.statusCode, 403);

    const invitationRepository = require("../repositories/invitationRepository");
    assert.strictEqual((await invitationRepository.findById(invitationId)).accepted, false);
});

test("[mysql] acceptInvitation risponde 409 se l'invito è già accettato", { skip }, async () => {
    const owner = await insertSampleUser();
    const recipient = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);
    const invitationId = await insertInvitation(chatroomId, owner, recipient, true);

    const res = await callAcceptInvitation(invitationId, recipient);

    assert.strictEqual(res.statusCode, 409);
});

test("[mysql] acceptInvitation risponde 409 se l'utente è già partecipante e l'invito resta non accettato", { skip }, async () => {
    const owner = await insertSampleUser();
    const sender = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);
    const invitationId = await insertInvitation(chatroomId, sender, owner, false);

    const res = await callAcceptInvitation(invitationId, owner);

    assert.strictEqual(res.statusCode, 409);

    const invitationRepository = require("../repositories/invitationRepository");
    assert.strictEqual((await invitationRepository.findById(invitationId)).accepted, false);
});
