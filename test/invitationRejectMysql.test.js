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

async function callRejectInvitation(invitationId, user) {
    const { rejectInvitation } = require("../controllers/invitationUtils");
    const res = fakeResponse();
    await rejectInvitation({ params: { id: invitationId }, user: { _id: user._id } }, res);

    return res;
}

async function prepare(accepted) {
    const owner = await insertSampleUser();
    const recipient = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);
    const invitationId = await insertInvitation(chatroomId, owner, recipient, accepted);

    return { owner, recipient, chatroomId, invitationId };
}

test("[mysql] rejectInvitation cancella l'invito non accettato e risponde 200 con l'invito", { skip }, async () => {
    const { recipient, invitationId } = await prepare(false);

    const res = await callRejectInvitation(invitationId, recipient);

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(String(res.body.updatedInvitation._id), String(invitationId));

    const invitationRepository = require("../repositories/invitationRepository");
    assert.strictEqual(await invitationRepository.findById(invitationId), null);
});

test("[mysql] rejectInvitation risponde 404 se l'invito non esiste", { skip }, async () => {
    const recipient = await insertSampleUser();

    const res = await callRejectInvitation(2000000000, recipient);

    assert.strictEqual(res.statusCode, 404);
});

test("[mysql] rejectInvitation risponde 403 se l'utente non è il destinatario e l'invito resta", { skip }, async () => {
    const { invitationId } = await prepare(false);
    const stranger = await insertSampleUser();

    const res = await callRejectInvitation(invitationId, stranger);

    assert.strictEqual(res.statusCode, 403);

    const invitationRepository = require("../repositories/invitationRepository");
    assert.strictEqual((await invitationRepository.findById(invitationId)).accepted, false);
});

test("[mysql] rejectInvitation risponde 409 se l'invito è già accettato e l'invito resta", { skip }, async () => {
    const { recipient, invitationId } = await prepare(true);

    const res = await callRejectInvitation(invitationId, recipient);

    assert.strictEqual(res.statusCode, 409);

    const invitationRepository = require("../repositories/invitationRepository");
    assert.strictEqual((await invitationRepository.findById(invitationId)).accepted, true);
});

test("[mysql] rejectInvitation risponde 400 con un id non valido", { skip }, async () => {
    const recipient = await insertSampleUser();

    for (const id of ["abc", "0", "-5", "1.5", ""]) {
        const res = await callRejectInvitation(id, recipient);

        assert.strictEqual(res.statusCode, 400, "id: " + JSON.stringify(id));
    }
});

test("[mysql] rejectInvitation: se tra la lettura e la cancellazione arriva un accept, risponde 409 e l'invito resta accettato", { skip }, async () => {
    const { recipient, invitationId } = await prepare(false);
    const invitationRepository = require("../repositories/invitationRepository");
    const originalFindById = invitationRepository.findById;
    let calls = 0;

    // La prima lettura vede l'invito ancora non accettato (la lettura "vecchia"); intanto l'accept è già avvenuto.
    invitationRepository.findById = async (id) => {
        calls++;
        const real = await originalFindById(id);

        return calls === 1 && real ? { ...real, accepted: false } : real;
    };

    try {
        await getMysqlPool().execute("UPDATE invitations SET accepted = TRUE WHERE id = ?", [invitationId]);

        const res = await callRejectInvitation(invitationId, recipient);

        assert.strictEqual(res.statusCode, 409);
    } finally {
        invitationRepository.findById = originalFindById;
    }

    assert.strictEqual((await originalFindById(invitationId)).accepted, true);
});

test("[mysql] rejectInvitation: se l'invito sparisce tra la lettura e la cancellazione, risponde 404", { skip }, async () => {
    const { recipient, invitationId } = await prepare(false);
    const invitationRepository = require("../repositories/invitationRepository");
    const originalFindById = invitationRepository.findById;
    let calls = 0;

    invitationRepository.findById = async (id) => {
        calls++;
        const real = await originalFindById(id);

        return calls === 1 && real ? { ...real } : real;
    };

    try {
        await getMysqlPool().execute("DELETE FROM invitations WHERE id = ?", [invitationId]);

        const res = await callRejectInvitation(invitationId, recipient);

        assert.strictEqual(res.statusCode, 404);
    } finally {
        invitationRepository.findById = originalFindById;
    }
});
