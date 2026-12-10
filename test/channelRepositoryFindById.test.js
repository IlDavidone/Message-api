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
        insertChannel: async (chatroomId, name, forAdmin) => {
            const [result] = await getMysqlPool().execute(
                "INSERT INTO channels (chatroom_id, name, for_admin, created_at) VALUES (?, ?, ?, NOW())",
                [chatroomId, name, forAdmin]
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

function loadChannelRepository(store) {
    const channelRepository = loadFresh("../repositories/channelRepository", store);
    closers.push(() => channelRepository.close());

    return channelRepository;
}

for (const store of ["mongo", "mysql"]) {
    const skip = missingConfiguration(store);
    const adapter = adapters[store];

    test(`[${store}] findById restituisce il canale con chatroomId, nome, forAdmin e data`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const chatroomId = await adapter.insertChatroom(owner, uniqueName("c"));
        const channelId = await adapter.insertChannel(chatroomId, "generale", false);
        await adapter.insertChannel(chatroomId, "altro", true);
        const channelRepository = loadChannelRepository(store);

        const channel = await channelRepository.findById(channelId);

        assert.strictEqual(String(channel._id), String(channelId));
        assert.strictEqual(String(channel.chatroomId), String(chatroomId));
        assert.strictEqual(channel.name, "generale");
        assert.strictEqual(channel.forAdmin, false);
        assert.ok(channel.creationDate);
    });

    test(`[${store}] findById di un canale riservato agli admin dà forAdmin true`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const chatroomId = await adapter.insertChatroom(owner, uniqueName("c"));
        const channelId = await adapter.insertChannel(chatroomId, "riservato", true);
        const channelRepository = loadChannelRepository(store);

        const channel = await channelRepository.findById(channelId);

        assert.strictEqual(channel.forAdmin, true);
    });

    for (const [name, id] of [["un id che non c'è", null], ["un id non valido", "abc"], ["una stringa vuota", ""]]) {
        test(`[${store}] findById con ${name} risponde null`, { skip }, async () => {
            setup(store);
            const channelRepository = loadChannelRepository(store);

            assert.strictEqual(await channelRepository.findById(id === null ? adapter.unknownId() : id), null);
        });
    }
}
