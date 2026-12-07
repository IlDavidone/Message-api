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

const startImage = "https://example.com/start.png";

const adapters = {
    mongo: {
        insertChatroom: async (owner, name) => {
            const Chatroom = require("../config/database/chatrooms");
            const ownerId = String(owner._id);

            const chatroom = await Chatroom.create({
                name: name,
                isPublic: true,
                partecipants: [{ id: ownerId, username: owner.username }],
                creator: ownerId,
                owner: ownerId,
                admins: [{ id: ownerId, username: owner.username }],
                image: startImage,
                creationDate: Date.now(),
                updateDate: Date.now(),
            });

            return chatroom._id;
        },
        unknownId: () => new mongoose.Types.ObjectId().toString(),
    },
    mysql: {
        insertChatroom: async (owner, name) => {
            const [result] = await getMysqlPool().execute(
                "INSERT INTO chatrooms (name, is_public, creator_id, owner_id, image, created_at, updated_at) VALUES (?, TRUE, ?, ?, ?, NOW(), NOW())",
                [name, owner._id, owner._id, startImage]
            );

            await getMysqlPool().execute(
                "INSERT INTO participations (user_id, chatroom_id, is_admin) VALUES (?, ?, TRUE)",
                [owner._id, result.insertId]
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

    test(`[${store}] update con solo name cambia il nome e lascia isPublic e image`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const chatroomId = await adapter.insertChatroom(owner, uniqueName("c"));
        const newName = uniqueName("n");

        const chatroomRepository = loadFresh("../repositories/chatroomRepository", store);
        const updated = await chatroomRepository.update(chatroomId, { name: newName });

        assert.strictEqual(updated.name, newName);
        const stored = await chatroomRepository.findByName(newName);
        assert.strictEqual(stored.isPublic, true);
        assert.strictEqual(stored.image, startImage);
    });

    test(`[${store}] update con solo isPublic cambia isPublic e lascia name e image`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const name = uniqueName("c");
        const chatroomId = await adapter.insertChatroom(owner, name);

        const chatroomRepository = loadFresh("../repositories/chatroomRepository", store);
        const updated = await chatroomRepository.update(chatroomId, { isPublic: false });

        assert.strictEqual(updated.isPublic, false);
        const stored = await chatroomRepository.findByName(name);
        assert.strictEqual(stored.isPublic, false);
        assert.strictEqual(stored.image, startImage);
    });

    test(`[${store}] update con solo image cambia image e lascia name e isPublic`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const name = uniqueName("c");
        const chatroomId = await adapter.insertChatroom(owner, name);

        const chatroomRepository = loadFresh("../repositories/chatroomRepository", store);
        const updated = await chatroomRepository.update(chatroomId, { image: "https://example.com/new.png" });

        assert.strictEqual(updated.image, "https://example.com/new.png");
        const stored = await chatroomRepository.findByName(name);
        assert.strictEqual(stored.isPublic, true);
    });

    test(`[${store}] update con name, isPublic e image li cambia tutti e tre`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const chatroomId = await adapter.insertChatroom(owner, uniqueName("c"));
        const newName = uniqueName("n");

        const chatroomRepository = loadFresh("../repositories/chatroomRepository", store);
        await chatroomRepository.update(chatroomId, { name: newName, isPublic: false, image: "https://example.com/new.png" });

        const stored = await chatroomRepository.findByName(newName);
        assert.strictEqual(stored.isPublic, false);
        assert.strictEqual(stored.image, "https://example.com/new.png");
    });

    test(`[${store}] update con il nome di un'altra chatroom, anche con le maiuscole diverse, risponde DUPLICATE_CHATROOM e non cambia niente`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const otherName = uniqueName("o");
        await adapter.insertChatroom(owner, otherName);
        const name = uniqueName("c");
        const chatroomId = await adapter.insertChatroom(owner, name);

        const chatroomRepository = loadFresh("../repositories/chatroomRepository", store);

        await assert.rejects(
            () => chatroomRepository.update(chatroomId, { name: otherName.toUpperCase(), isPublic: false }),
            (err) => err.code === "DUPLICATE_CHATROOM"
        );

        const stored = await chatroomRepository.findByName(name);
        assert.strictEqual(stored.isPublic, true);
    });

    test(`[${store}] update con il nome che la chatroom ha già non è un conflitto`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const name = uniqueName("c");
        const chatroomId = await adapter.insertChatroom(owner, name);

        const chatroomRepository = loadFresh("../repositories/chatroomRepository", store);
        const updated = await chatroomRepository.update(chatroomId, { name: name, isPublic: false });

        assert.strictEqual(updated.name, name);
        assert.strictEqual(updated.isPublic, false);
    });

    test(`[${store}] update con un nome con il punto non va in conflitto con un nome diverso che combacerebbe come regex`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const suffix = uniqueName("x");
        await adapter.insertChatroom(owner, "abc" + suffix);
        const chatroomId = await adapter.insertChatroom(owner, uniqueName("c"));

        const chatroomRepository = loadFresh("../repositories/chatroomRepository", store);
        const updated = await chatroomRepository.update(chatroomId, { name: "a.c" + suffix });

        assert.strictEqual(updated.name, "a.c" + suffix);
    });

    test(`[${store}] update salva com'è un nome con apostrofo e virgolette`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const chatroomId = await adapter.insertChatroom(owner, uniqueName("c"));
        const trickyName = uniqueName("d") + "'); DROP TABLE chatrooms; --\"";

        const chatroomRepository = loadFresh("../repositories/chatroomRepository", store);
        const updated = await chatroomRepository.update(chatroomId, { name: trickyName });

        assert.strictEqual(updated.name, trickyName);
        assert.strictEqual((await chatroomRepository.findByName(trickyName)).name, trickyName);
    });

    test(`[${store}] update con una chatroom che non esiste risponde null`, { skip }, async () => {
        setup(store);

        const chatroomRepository = loadFresh("../repositories/chatroomRepository", store);

        assert.strictEqual(await chatroomRepository.update(adapter.unknownId(), { isPublic: false }), null);
    });
}
