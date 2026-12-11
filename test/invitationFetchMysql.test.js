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

async function callFetchInvitations(user) {
    const { fetchInvitations } = require("../controllers/invitationUtils");
    const res = fakeResponse();
    await fetchInvitations({ user: { _id: user._id } }, res);

    return res;
}

test("[mysql] fetchInvitations risponde 200 con gli inviti del destinatario (anche accettati), in ordine di creazione, e senza quelli degli altri", { skip }, async () => {
    const owner = await insertSampleUser();
    const recipient = await insertSampleUser();
    const other = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);
    const first = await insertInvitation(chatroomId, owner, recipient, false);
    const second = await insertInvitation(chatroomId, owner, recipient, true);
    await insertInvitation(chatroomId, owner, other, false);

    const res = await callFetchInvitations(recipient);

    assert.strictEqual(res.statusCode, 200);
    assert.deepStrictEqual(res.body.invitations.map((invitation) => String(invitation._id)), [String(first), String(second)]);
    assert.deepStrictEqual(res.body.invitations.map((invitation) => invitation.accepted), [false, true]);
});

test("[mysql] fetchInvitations risponde 404 con il messaggio di oggi se l'utente non ha inviti", { skip }, async () => {
    const recipient = await insertSampleUser();

    const res = await callFetchInvitations(recipient);

    assert.strictEqual(res.statusCode, 404);
    assert.deepStrictEqual(res.body, { message: "No invitations found for provided user" });
});

test("[mysql] fetchInvitations legge gli inviti dal repository: se il repository fallisce risponde 500", { skip }, async () => {
    const recipient = await insertSampleUser();
    const invitationRepository = require("../repositories/invitationRepository");
    const original = invitationRepository.findByRecipient;
    const originalLog = console.log;
    let calledWith;

    invitationRepository.findByRecipient = async (id) => {
        calledWith = id;
        throw new Error("Guasto di prova");
    };
    console.log = () => {};

    try {
        const res = await callFetchInvitations(recipient);

        assert.strictEqual(res.statusCode, 500);
        assert.deepStrictEqual(res.body, { message: "Internal server error" });
        assert.strictEqual(calledWith, recipient._id);
    } finally {
        invitationRepository.findByRecipient = original;
        console.log = originalLog;
    }
});
