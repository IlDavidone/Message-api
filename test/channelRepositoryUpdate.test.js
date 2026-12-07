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

for (const store of ["mongo", "mysql"]) {
    const skip = missingConfiguration(store);
    const adapter = adapters[store];

    test(`[${store}] update con solo name cambia il nome e lascia forAdmin`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const chatroomId = await adapter.insertChatroom(owner, uniqueName("c"));
        const channelId = await adapter.insertChannel(chatroomId, "generale", true);

        const channelRepository = loadFresh("../repositories/channelRepository", store);
        const updated = await channelRepository.update(channelId, { name: "novita" });

        assert.strictEqual(updated.name, "novita");
        assert.strictEqual(updated.forAdmin, true);
        assert.strictEqual(String(updated.chatroomId), String(chatroomId));
        assert.strictEqual((await channelRepository.findByName(chatroomId, "novita")).forAdmin, true);
    });

    test(`[${store}] update con solo forAdmin false cambia forAdmin a false e lascia il nome`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const chatroomId = await adapter.insertChatroom(owner, uniqueName("c"));
        const channelId = await adapter.insertChannel(chatroomId, "generale", true);

        const channelRepository = loadFresh("../repositories/channelRepository", store);
        const updated = await channelRepository.update(channelId, { forAdmin: false });

        assert.strictEqual(updated.forAdmin, false);
        assert.strictEqual(updated.name, "generale");
        assert.strictEqual((await channelRepository.findByName(chatroomId, "generale")).forAdmin, false);
    });

    test(`[${store}] update con solo forAdmin true cambia forAdmin a true e lascia il nome`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const chatroomId = await adapter.insertChatroom(owner, uniqueName("c"));
        const channelId = await adapter.insertChannel(chatroomId, "generale", false);

        const channelRepository = loadFresh("../repositories/channelRepository", store);
        const updated = await channelRepository.update(channelId, { forAdmin: true });

        assert.strictEqual(updated.forAdmin, true);
        assert.strictEqual(updated.name, "generale");
    });

    test(`[${store}] update con name e forAdmin li cambia tutti e due`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const chatroomId = await adapter.insertChatroom(owner, uniqueName("c"));
        const channelId = await adapter.insertChannel(chatroomId, "generale", true);

        const channelRepository = loadFresh("../repositories/channelRepository", store);
        const updated = await channelRepository.update(channelId, { name: "novita", forAdmin: false });

        assert.strictEqual(updated.name, "novita");
        assert.strictEqual(updated.forAdmin, false);
    });

    test(`[${store}] update con il nome di un altro canale della stessa chatroom, anche in maiuscolo, lancia DUPLICATE_CHANNEL e non cambia niente`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const chatroomId = await adapter.insertChatroom(owner, uniqueName("c"));
        await adapter.insertChannel(chatroomId, "annunci", false);
        const channelId = await adapter.insertChannel(chatroomId, "generale", true);

        const channelRepository = loadFresh("../repositories/channelRepository", store);

        await assert.rejects(
            () => channelRepository.update(channelId, { name: "ANNUNCI", forAdmin: false }),
            (error) => error.code === "DUPLICATE_CHANNEL"
        );

        const stored = await channelRepository.findByName(chatroomId, "generale");
        assert.strictEqual(stored.forAdmin, true);
    });

    test(`[${store}] update con il nome di un canale di un'altra chatroom non è un conflitto`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const chatroomId = await adapter.insertChatroom(owner, uniqueName("c"));
        const otherChatroomId = await adapter.insertChatroom(owner, uniqueName("o"));
        await adapter.insertChannel(otherChatroomId, "annunci", false);
        const channelId = await adapter.insertChannel(chatroomId, "generale", false);

        const channelRepository = loadFresh("../repositories/channelRepository", store);
        const updated = await channelRepository.update(channelId, { name: "annunci" });

        assert.strictEqual(updated.name, "annunci");
    });

    test(`[${store}] update con il proprio nome, anche con le maiuscole diverse, non è un conflitto`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const chatroomId = await adapter.insertChatroom(owner, uniqueName("c"));
        const channelId = await adapter.insertChannel(chatroomId, "generale", false);

        const channelRepository = loadFresh("../repositories/channelRepository", store);
        const updated = await channelRepository.update(channelId, { name: "GENERALE", forAdmin: true });

        assert.strictEqual(updated.name, "GENERALE");
        assert.strictEqual(updated.forAdmin, true);
    });

    test(`[${store}] update con un nome con il punto non va in conflitto con un nome diverso che combacerebbe come regex`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const chatroomId = await adapter.insertChatroom(owner, uniqueName("c"));
        await adapter.insertChannel(chatroomId, "abc", false);
        const channelId = await adapter.insertChannel(chatroomId, "generale", false);

        const channelRepository = loadFresh("../repositories/channelRepository", store);
        const updated = await channelRepository.update(channelId, { name: "a.c" });

        assert.strictEqual(updated.name, "a.c");
    });

    test(`[${store}] update di un canale che non esiste risponde null`, { skip }, async () => {
        setup(store);

        const channelRepository = loadFresh("../repositories/channelRepository", store);

        assert.strictEqual(await channelRepository.update(adapter.unknownId(), { forAdmin: false }), null);
    });

    test(`[${store}] update con un id non valido risponde null`, { skip }, async () => {
        setup(store);

        const channelRepository = loadFresh("../repositories/channelRepository", store);

        assert.strictEqual(await channelRepository.update("abc", { forAdmin: false }), null);
    });
}
