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

after(async () => {
    for (const close of closers) {
        await close();
    }
    await mongoose.disconnect();
});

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

    test(`[${store}] create crea la chatroom con il proprietario come unico partecipante e admin`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const name = uniqueName("c");

        const chatroomRepository = loadFresh("../repositories/chatroomRepository", store);
        const chatroom = await chatroomRepository.create(owner, name);

        assert.ok(chatroom._id);
        assert.strictEqual(chatroom.name, name);
        assert.strictEqual(chatroom.isPublic, false);
        assert.strictEqual(String(chatroom.owner), String(owner._id));
        assert.strictEqual(String(chatroom.creator), String(owner._id));
        assert.deepStrictEqual(chatroom.partecipants.map((item) => String(item.id)), [String(owner._id)]);
        assert.deepStrictEqual(chatroom.admins.map((item) => String(item.id)), [String(owner._id)]);

        const found = await chatroomRepository.findByName(name);
        assert.strictEqual(String(found._id), String(chatroom._id));
        assert.strictEqual(found.partecipants.length, 1);
    });

    test(`[${store}] create con lo stesso nome lancia DUPLICATE_CHATROOM e non crea una seconda chatroom`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const otherOwner = await insertSampleUser(userRepository);
        const name = uniqueName("c");

        const chatroomRepository = loadFresh("../repositories/chatroomRepository", store);
        const first = await chatroomRepository.create(owner, name);

        await assert.rejects(
            () => chatroomRepository.create(otherOwner, name),
            (error) => error.code === "DUPLICATE_CHATROOM"
        );

        const found = await chatroomRepository.findByName(name);
        assert.strictEqual(String(found._id), String(first._id));
        assert.strictEqual(found.partecipants.length, 1);
    });

    test(`[${store}] create con lo stesso nome e le maiuscole diverse lancia DUPLICATE_CHATROOM`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const name = uniqueName("c");

        const chatroomRepository = loadFresh("../repositories/chatroomRepository", store);
        await chatroomRepository.create(owner, name);

        await assert.rejects(
            () => chatroomRepository.create(owner, name.toUpperCase()),
            (error) => error.code === "DUPLICATE_CHATROOM"
        );
    });

    test(`[${store}] create con un nome contenuto in quello di una chatroom esistente crea la chatroom`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const name = uniqueName("rosso");

        const chatroomRepository = loadFresh("../repositories/chatroomRepository", store);
        await chatroomRepository.create(owner, name);

        const shortName = name.slice(0, -3);
        const chatroom = await chatroomRepository.create(owner, shortName);

        assert.strictEqual(chatroom.name, shortName);
    });
}

test("[mysql] create, se la scrittura su participations fallisce, non lascia la chatroom", { skip: missingConfiguration("mysql") }, async () => {
    const userRepository = setup("mysql");
    const owner = await insertSampleUser(userRepository);
    const name = uniqueName("c");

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
                if (/INSERT INTO participations/.test(sql)) {
                    throw new Error("Guasto di prova sulla seconda scrittura");
                }

                return connection.execute(sql, params);
            },
        };
    };

    try {
        await assert.rejects(() => chatroomRepository.create(owner, name), /Guasto di prova/);
    } finally {
        pool.getConnection = originalGetConnection;
    }

    assert.strictEqual(await chatroomRepository.findByName(name), null);
});
