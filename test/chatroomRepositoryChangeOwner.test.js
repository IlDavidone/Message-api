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

    test(`[${store}] changeOwner cambia il proprietario e risponde con la chatroom aggiornata`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const newOwner = await insertSampleUser(userRepository);
        const name = uniqueName("c");
        const chatroomId = await adapter.insertChatroom(owner, name);
        await adapter.addPartecipant(chatroomId, newOwner, false);

        const chatroomRepository = loadFresh("../repositories/chatroomRepository", store);
        const updated = await chatroomRepository.changeOwner(chatroomId, newOwner._id);

        assert.strictEqual(String(updated.owner), String(newOwner._id));
        assert.strictEqual(String((await chatroomRepository.findByName(name)).owner), String(newOwner._id));
    });

    test(`[${store}] changeOwner rende admin il nuovo proprietario`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const newOwner = await insertSampleUser(userRepository);
        const chatroomId = await adapter.insertChatroom(owner, uniqueName("c"));
        await adapter.addPartecipant(chatroomId, newOwner, false);

        const chatroomRepository = loadFresh("../repositories/chatroomRepository", store);
        await chatroomRepository.changeOwner(chatroomId, newOwner._id);

        assert.strictEqual(await chatroomRepository.isAdmin(chatroomId, newOwner._id), true);
    });

    test(`[${store}] changeOwner lascia admin il vecchio proprietario`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const newOwner = await insertSampleUser(userRepository);
        const chatroomId = await adapter.insertChatroom(owner, uniqueName("c"));
        await adapter.addPartecipant(chatroomId, newOwner, false);

        const chatroomRepository = loadFresh("../repositories/chatroomRepository", store);
        await chatroomRepository.changeOwner(chatroomId, newOwner._id);

        assert.strictEqual(await chatroomRepository.isAdmin(chatroomId, owner._id), true);
        assert.strictEqual(await chatroomRepository.isParticipant(chatroomId, owner._id), true);
    });

    test(`[${store}] changeOwner con il nuovo proprietario già admin lo lascia una volta sola tra gli admin`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const newOwner = await insertSampleUser(userRepository);
        const name = uniqueName("c");
        const chatroomId = await adapter.insertChatroom(owner, name);
        await adapter.addPartecipant(chatroomId, newOwner, true);

        const chatroomRepository = loadFresh("../repositories/chatroomRepository", store);
        await chatroomRepository.changeOwner(chatroomId, newOwner._id);

        const chatroom = await chatroomRepository.findByName(name);
        const adminIds = chatroom.admins.map((admin) => String(admin.id)).sort();

        assert.deepStrictEqual(adminIds, [String(owner._id), String(newOwner._id)].sort());
    });

    test(`[${store}] changeOwner con una chatroom che non esiste risponde null`, { skip }, async () => {
        const userRepository = setup(store);
        const newOwner = await insertSampleUser(userRepository);

        const chatroomRepository = loadFresh("../repositories/chatroomRepository", store);

        assert.strictEqual(await chatroomRepository.changeOwner(adapter.unknownId(), newOwner._id), null);
    });
}

test("[mysql] changeOwner, se la scrittura su participations fallisce, non cambia il proprietario e il nuovo proprietario non diventa admin", { skip: missingConfiguration("mysql") }, async () => {
    const userRepository = setup("mysql");
    const owner = await insertSampleUser(userRepository);
    const newOwner = await insertSampleUser(userRepository);
    const name = uniqueName("c");
    const chatroomId = await adapters.mysql.insertChatroom(owner, name);
    await adapters.mysql.addPartecipant(chatroomId, newOwner, false);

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
                if (/UPDATE participations/.test(sql)) {
                    throw new Error("Guasto di prova sulla seconda scrittura");
                }

                return connection.execute(sql, params);
            },
        };
    };

    try {
        await assert.rejects(() => chatroomRepository.changeOwner(chatroomId, newOwner._id), /Guasto di prova/);
    } finally {
        pool.getConnection = originalGetConnection;
    }

    assert.strictEqual(String((await chatroomRepository.findByName(name)).owner), String(owner._id));
    assert.strictEqual(await chatroomRepository.isAdmin(chatroomId, newOwner._id), false);
});
