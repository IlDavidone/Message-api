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

for (const store of ["mongo", "mysql"]) {
    const skip = missingConfiguration(store);
    const adapter = adapters[store];

    async function addMembership(user, chatroomName) {
        const chatroomId = await adapter.insertChatroom(user, chatroomName);

        if (store === "mongo") {
            const User = require("../config/database/users");
            await User.findByIdAndUpdate(user._id, {
                $push: { partecipates: { chatroomId: String(chatroomId), chatroomName: chatroomName } },
            });
        }

        return chatroomId;
    }

    test(`[${store}] findPublicById restituisce l'utente senza passwordHash e passwordSalt`, { skip }, async () => {
        const userRepository = setup(store);
        const user = await insertSampleUser(userRepository);

        const found = await userRepository.findPublicById(user._id);

        assert.strictEqual(String(found._id), String(user._id));
        assert.strictEqual(found.username, user.username);
        assert.strictEqual(found.email, user.email);
        assert.strictEqual("passwordHash" in found, false);
        assert.strictEqual("passwordSalt" in found, false);
        assert.strictEqual(JSON.stringify(found).includes("hash"), false);
        assert.strictEqual(JSON.stringify(found).includes("salt"), false);
    });

    test(`[${store}] findPublicById restituisce anche admin, verification, creationDate e partecipates`, { skip }, async () => {
        const userRepository = setup(store);
        const user = await insertSampleUser(userRepository);

        const found = await userRepository.findPublicById(user._id);

        assert.strictEqual(found.admin === true || found.admin === false || found.admin === undefined, true);
        assert.strictEqual(found.verification, false);
        assert.ok(found.creationDate);
        assert.deepStrictEqual(found.partecipates, []);
    });

    test(`[${store}] findPublicById elenca le chatroom a cui partecipa l'utente come partecipates (chatroomId e chatroomName)`, { skip }, async () => {
        const userRepository = setup(store);
        const user = await insertSampleUser(userRepository);
        const name = uniqueName("c");
        const chatroomId = await addMembership(user, name);

        const found = await userRepository.findPublicById(user._id);

        assert.deepStrictEqual(
            found.partecipates.map((entry) => ({ chatroomId: String(entry.chatroomId), chatroomName: entry.chatroomName })),
            [{ chatroomId: String(chatroomId), chatroomName: name }]
        );
    });

    test(`[${store}] findPublicById di un utente che non c'è o con un id non valido restituisce null`, { skip }, async () => {
        const userRepository = setup(store);

        for (const id of [adapter.unknownId(), "abc", "", "0", null, undefined]) {
            assert.strictEqual(await userRepository.findPublicById(id), null, "id: " + JSON.stringify(id));
        }
    });
}
