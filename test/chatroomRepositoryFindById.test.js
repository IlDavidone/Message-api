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
        addPartecipant: async (chatroomId, user, isAdmin) => {
            const Chatroom = require("../config/database/chatrooms");
            const entry = { id: String(user._id), username: user.username };
            const update = { $push: { partecipants: entry } };

            if (isAdmin) {
                update.$push.admins = entry;
            }

            await Chatroom.findByIdAndUpdate(chatroomId, update);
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
        addPartecipant: async (chatroomId, user, isAdmin) => {
            await getMysqlPool().execute(
                "INSERT INTO participations (user_id, chatroom_id, is_admin) VALUES (?, ?, ?)",
                [user._id, chatroomId, isAdmin]
            );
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

    test(`[${store}] findById trova la chatroom con proprietario, admin e partecipanti`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const other = await insertSampleUser(userRepository);
        const name = uniqueName("c");
        const chatroomId = await adapter.insertChatroom(owner, name);
        await adapter.addPartecipant(chatroomId, other, false);

        const chatroomRepository = loadFresh("../repositories/chatroomRepository", store);
        const chatroom = await chatroomRepository.findById(chatroomId);

        assert.strictEqual(chatroom.name, name);
        assert.strictEqual(String(chatroom.owner), String(owner._id));
        assert.deepStrictEqual(chatroom.admins.map((admin) => String(admin.id)), [String(owner._id)]);
        assert.deepStrictEqual(
            chatroom.partecipants.map((partecipant) => String(partecipant.id)).sort(),
            [String(owner._id), String(other._id)].sort()
        );
    });

    test(`[${store}] findById con un id che non esiste risponde null`, { skip }, async () => {
        setup(store);
        const chatroomRepository = loadFresh("../repositories/chatroomRepository", store);

        assert.strictEqual(await chatroomRepository.findById(adapter.unknownId()), null);
    });

    test(`[${store}] findById con un id non valido risponde null`, { skip }, async () => {
        setup(store);
        const chatroomRepository = loadFresh("../repositories/chatroomRepository", store);

        assert.strictEqual(await chatroomRepository.findById("abc"), null);
    });
}
