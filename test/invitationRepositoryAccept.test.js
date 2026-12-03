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

    test(`[${store}] accept segna l'invito come accettato e aggiunge l'utente come partecipante non admin`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const recipient = await insertSampleUser(userRepository);
        const chatroomName = uniqueName("c");
        const chatroomId = await adapter.insertChatroom(owner, chatroomName);
        const invitationId = await adapter.insertInvitation(chatroomId, owner, recipient, false, expirationDate, 86400000);

        const invitationRepository = loadFresh("../repositories/invitationRepository", store);
        const chatroomRepository = loadFresh("../repositories/chatroomRepository", store);
        const accepted = await invitationRepository.accept(invitationId, recipient);

        assert.strictEqual(accepted.accepted, true);
        assert.strictEqual((await invitationRepository.findById(invitationId)).accepted, true);
        assert.strictEqual(await chatroomRepository.isParticipant(chatroomId, recipient._id), true);
        assert.strictEqual(await chatroomRepository.isAdmin(chatroomId, recipient._id), false);

        const chatrooms = await chatroomRepository.findByUserId(recipient._id);
        assert.deepStrictEqual(chatrooms.map((chatroom) => chatroom.name), [chatroomName]);
    });

    test(`[${store}] accept di un invito già accettato lancia ALREADY_ACCEPTED`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const recipient = await insertSampleUser(userRepository);
        const chatroomId = await adapter.insertChatroom(owner, uniqueName("c"));
        const invitationId = await adapter.insertInvitation(chatroomId, owner, recipient, true, expirationDate, 86400000);

        const invitationRepository = loadFresh("../repositories/invitationRepository", store);
        const chatroomRepository = loadFresh("../repositories/chatroomRepository", store);

        await assert.rejects(
            () => invitationRepository.accept(invitationId, recipient),
            (error) => error.code === "ALREADY_ACCEPTED"
        );

        assert.strictEqual(await chatroomRepository.isParticipant(chatroomId, recipient._id), false);
    });

    test(`[${store}] accept per un utente già partecipante lancia ALREADY_PARTICIPANT e l'invito resta non accettato`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const sender = await insertSampleUser(userRepository);
        const chatroomId = await adapter.insertChatroom(owner, uniqueName("c"));
        const invitationId = await adapter.insertInvitation(chatroomId, sender, owner, false, expirationDate, 86400000);

        const invitationRepository = loadFresh("../repositories/invitationRepository", store);

        await assert.rejects(
            () => invitationRepository.accept(invitationId, owner),
            (error) => error.code === "ALREADY_PARTICIPANT"
        );

        assert.strictEqual((await invitationRepository.findById(invitationId)).accepted, false);
    });
}

test("[mysql] accept, se la scrittura su chatrooms fallisce, non lascia né l'invito accettato né il partecipante", { skip: missingConfiguration("mysql") }, async () => {
    const userRepository = setup("mysql");
    const owner = await insertSampleUser(userRepository);
    const recipient = await insertSampleUser(userRepository);
    const chatroomId = await adapters.mysql.insertChatroom(owner, uniqueName("c"));
    const invitationId = await adapters.mysql.insertInvitation(chatroomId, owner, recipient, false, expirationDate, 86400000);

    const invitationRepository = loadFresh("../repositories/invitationRepository", "mysql");
    const chatroomRepository = loadFresh("../repositories/chatroomRepository", "mysql");
    const pool = require("../repositories/mysqlPool").getMysqlPool();
    const originalGetConnection = pool.getConnection.bind(pool);

    pool.getConnection = async () => {
        const connection = await originalGetConnection();

        return {
            beginTransaction: () => connection.beginTransaction(),
            commit: () => connection.commit(),
            rollback: () => connection.rollback(),
            release: () => connection.release(),
            execute: async (sql, params) => {
                if (/UPDATE chatrooms/.test(sql)) {
                    throw new Error("Guasto di prova sulla terza scrittura");
                }

                return connection.execute(sql, params);
            },
        };
    };

    try {
        await assert.rejects(() => invitationRepository.accept(invitationId, recipient), /Guasto di prova/);
    } finally {
        pool.getConnection = originalGetConnection;
    }

    assert.strictEqual((await invitationRepository.findById(invitationId)).accepted, false);
    assert.strictEqual(await chatroomRepository.isParticipant(chatroomId, recipient._id), false);
});
