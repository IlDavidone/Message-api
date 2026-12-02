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
        insertChannel: async (chatroomId, name, forAdmin) => {
            const Channel = require("../config/database/channels");

            const channel = await Channel.create({
                chatroomId: String(chatroomId),
                name: name,
                forAdmin: forAdmin,
                creationDate: Date.now(),
            });

            return channel._id;
        },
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
        insertChannel: async (chatroomId, name, forAdmin) => {
            const [result] = await getMysqlPool().execute(
                "INSERT INTO channels (chatroom_id, name, for_admin, created_at) VALUES (?, ?, ?, NOW())",
                [chatroomId, name, forAdmin]
            );

            return result.insertId;
        },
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

    test(`[${store}] findByChatroomId restituisce tutti i canali della chatroom, anche quelli per admin, in ordine di creazione`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const chatroomId = await adapter.insertChatroom(owner, uniqueName("c"));
        await adapter.insertChannel(chatroomId, "generale", false);
        await adapter.insertChannel(chatroomId, "annunci", true);

        const channelRepository = loadFresh("../repositories/channelRepository", store);
        const channels = await channelRepository.findByChatroomId(chatroomId);
        console.log(channels);

        assert.strictEqual(channels.length, 2);
        assert.deepStrictEqual(channels.map((channel) => channel.name), ["generale", "annunci"]);
        assert.deepStrictEqual(channels.map((channel) => channel.forAdmin), [false, true]);
        assert.strictEqual(String(channels[0].chatroomId), String(chatroomId));
        assert.ok(channels[0]._id);
        assert.ok(channels[0].creationDate);
    });

    test(`[${store}] findByChatroomId restituisce un array vuoto per una chatroom senza canali`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const chatroomId = await adapter.insertChatroom(owner, uniqueName("c"));

        const channelRepository = loadFresh("../repositories/channelRepository", store);
        const channels = await channelRepository.findByChatroomId(chatroomId);
        console.log(channels);

        assert.deepStrictEqual(channels, []);
    });

    test(`[${store}] findByChatroomId non mescola i canali di un'altra chatroom`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const firstId = await adapter.insertChatroom(owner, uniqueName("c"));
        const secondId = await adapter.insertChatroom(owner, uniqueName("c"));
        await adapter.insertChannel(firstId, "primo", false);
        await adapter.insertChannel(secondId, "secondo", false);

        const channelRepository = loadFresh("../repositories/channelRepository", store);
        const channels = await channelRepository.findByChatroomId(firstId);
        console.log(channels);

        assert.deepStrictEqual(channels.map((channel) => channel.name), ["primo"]);
    });

    test(`[${store}] findPublicByChatroomId esclude i canali riservati agli admin`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const chatroomId = await adapter.insertChatroom(owner, uniqueName("c"));
        await adapter.insertChannel(chatroomId, "generale", false);
        await adapter.insertChannel(chatroomId, "annunci", true);
        await adapter.insertChannel(chatroomId, "archivio", false);

        const channelRepository = loadFresh("../repositories/channelRepository", store);
        const channels = await channelRepository.findPublicByChatroomId(chatroomId);
        console.log(channels);

        assert.deepStrictEqual(channels.map((channel) => channel.name), ["generale", "archivio"]);
        assert.strictEqual(channels.some((channel) => channel.forAdmin), false);
    });
}
