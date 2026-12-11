const { test, after } = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const fs = require("node:fs");
const mongoose = require("mongoose");

const envPath = path.join(__dirname, "..", ".env");
if (fs.existsSync(envPath)) {
    process.loadEnvFile(envPath);
}

const requiredVariables = {
    mongo: ["DB_ACCESS_STRING"],
    mysql: ["DB_HOST", "DB_PORT", "DB_USER", "DB_PASSWORD", "DB_NAME"],
};

function missingConfiguration(store) {
    const missing = requiredVariables[store].filter((name) => !process.env[name]);
    return missing.length > 0 ? "Configurazione mancante: " + missing.join(", ") : false;
}

function loadFresh(modulePath, store) {
    process.env.USER_STORE = store;
    process.env.CHATROOM_STORE = store;
    process.env.CHANNEL_STORE = store;
    process.env.INVITATION_STORE = store;
    const resolvedPath = require.resolve(modulePath);
    delete require.cache[resolvedPath];
    return require(resolvedPath);
}

const mongoSkip = missingConfiguration("mongo");
if (!mongoSkip) {
    mongoose.connect(process.env.DB_ACCESS_STRING);
}

const closers = [];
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
    for (const close of closers) {
        await close();
    }
    if (mysqlPool) {
        await mysqlPool.end();
    }
    await mongoose.disconnect();
});

const adapters = {
    mongo: {
        insertChatroom: async (owner, name) => {
            const Chatroom = require("../config/database/chatrooms");
            const ownerId = String(owner._id);

            const chatroom = await Chatroom.create({
                name: name,
                isPublic: false,
                partecipants: [{ id: ownerId, username: owner.username }],
                creator: ownerId,
                owner: ownerId,
                admins: [{ id: ownerId, username: owner.username }],
                image: "",
                creationDate: Date.now(),
                updateDate: Date.now(),
            });

            return chatroom._id;
        },
        insertInvitation: async (chatroomId, sender, recipient, accepted, expirationDate, originalMaxAge) => {
            const Invitation = require("../config/database/invitations");

            const invitation = await Invitation.create({
                chatroomId: String(chatroomId),
                creator: String(sender._id),
                recipient: String(recipient._id),
                accepted: accepted,
                creationDate: Date.now(),
                expirationDate: expirationDate,
                originalMaxAge: originalMaxAge,
            });

            return invitation._id;
        },
        unknownId: () => new mongoose.Types.ObjectId().toString(),
    },
    mysql: {
        insertChatroom: async (owner, name) => {
            const [result] = await getMysqlPool().execute(
                "INSERT INTO chatrooms (name, is_public, creator_id, owner_id, created_at, updated_at) VALUES (?, FALSE, ?, ?, NOW(), NOW())",
                [name, owner._id, owner._id]
            );

            await getMysqlPool().execute(
                "INSERT INTO participations (user_id, chatroom_id, is_admin) VALUES (?, ?, TRUE)",
                [owner._id, result.insertId]
            );

            return result.insertId;
        },
        insertInvitation: async (chatroomId, sender, recipient, accepted, expirationDate, originalMaxAge) => {
            const [result] = await getMysqlPool().execute(
                "INSERT INTO invitations (sender_id, recipient_id, chatroom_id, accepted, expiration_date, original_max_age, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, NOW(), NOW())",
                [sender._id, recipient._id, chatroomId, accepted, expirationDate, originalMaxAge]
            );

            return result.insertId;
        },
        unknownId: () => 2000000000,
    },
};

function uniqueName(prefix) {
    return prefix + Date.now().toString() + "_" + Math.random().toString(36).slice(2);
}

async function insertSampleUser(userRepository) {
    const username = uniqueName("u");

    return await userRepository.insertUser({
        username: username,
        email: username + "@mail.com",
        passwordSalt: "salt",
        passwordHash: "hash",
    });
}

function setup(store) {
    const userRepository = loadFresh("../repositories/userRepository", store);
    closers.push(() => userRepository.close());

    return userRepository;
}

const expirationDate = new Date(Math.floor(Date.now() / 1000) * 1000 + 24 * 60 * 60 * 1000);

for (const store of ["mongo", "mysql"]) {
    const skip = missingConfiguration(store);
    const adapter = adapters[store];

    async function prepare() {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const recipient = await insertSampleUser(userRepository);
        const other = await insertSampleUser(userRepository);
        const chatroomId = await adapter.insertChatroom(owner, uniqueName("c"));
        const invitationRepository = loadFresh("../repositories/invitationRepository", store);

        return { owner, recipient, other, chatroomId, invitationRepository };
    }

    test(`[${store}] findByRecipient restituisce tutti gli inviti del destinatario (anche quelli accettati), in ordine di creazione, e non quelli degli altri`, { skip }, async () => {
        const { owner, recipient, other, chatroomId, invitationRepository } = await prepare();
        const first = await adapter.insertInvitation(chatroomId, owner, recipient, false, expirationDate, 86400000);
        const second = await adapter.insertInvitation(chatroomId, owner, recipient, true, expirationDate, 86400000);
        await adapter.insertInvitation(chatroomId, owner, other, false, expirationDate, 86400000);

        const invitations = await invitationRepository.findByRecipient(recipient._id);

        assert.deepStrictEqual(invitations.map((invitation) => String(invitation._id)), [String(first), String(second)]);
        assert.deepStrictEqual(invitations.map((invitation) => invitation.accepted), [false, true]);
    });

    test(`[${store}] findByRecipient restituisce i campi dell'invito`, { skip }, async () => {
        const { owner, recipient, chatroomId, invitationRepository } = await prepare();
        const invitationId = await adapter.insertInvitation(chatroomId, owner, recipient, false, expirationDate, 86400000);

        const [invitation] = await invitationRepository.findByRecipient(recipient._id);

        assert.strictEqual(String(invitation._id), String(invitationId));
        assert.strictEqual(String(invitation.chatroomId), String(chatroomId));
        assert.strictEqual(String(invitation.creator), String(owner._id));
        assert.strictEqual(String(invitation.recipient), String(recipient._id));
        assert.strictEqual(invitation.accepted, false);
        assert.strictEqual(invitation.originalMaxAge, 86400000);
    });

    test(`[${store}] findByRecipient di un utente senza inviti restituisce un elenco vuoto`, { skip }, async () => {
        const { other, invitationRepository } = await prepare();

        assert.deepStrictEqual(await invitationRepository.findByRecipient(other._id), []);
    });

    test(`[${store}] findByRecipient con un id non valido restituisce un elenco vuoto e non lancia errori`, { skip }, async () => {
        const { invitationRepository } = await prepare();

        for (const id of ["abc", "", "0", null, undefined]) {
            assert.deepStrictEqual(await invitationRepository.findByRecipient(id), [], "id: " + JSON.stringify(id));
        }
    });
}
