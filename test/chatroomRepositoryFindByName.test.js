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
            const User = require("../config/database/users");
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

            await User.findByIdAndUpdate(owner._id, {
                $push: { partecipates: { chatroomId: String(chatroom._id), chatroomName: name } },
            });

            return chatroom._id;
        },
        addMember: async (chatroomId, member, name) => {
            const Chatroom = require("../config/database/chatrooms");
            const User = require("../config/database/users");

            await Chatroom.findByIdAndUpdate(chatroomId, {
                $push: { partecipants: { id: String(member._id), username: member.username } },
            });

            await User.findByIdAndUpdate(member._id, {
                $push: { partecipates: { chatroomId: String(chatroomId), chatroomName: name } },
            });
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
        addMember: async (chatroomId, member) => {
            await getMysqlPool().execute(
                "INSERT INTO participations (user_id, chatroom_id, is_admin) VALUES (?, ?, FALSE)",
                [member._id, chatroomId]
            );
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

    test(`[${store}] findByName restituisce la chatroom con il nome esatto, con partecipanti e admin`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const member = await insertSampleUser(userRepository);
        const name = uniqueName("c");
        const chatroomId = await adapter.insertChatroom(owner, name);
        await adapter.addMember(chatroomId, member, name);

        const chatroomRepository = loadFresh("../repositories/chatroomRepository", store);
        const chatroom = await chatroomRepository.findByName(name);
        console.log(chatroom);

        assert.strictEqual(chatroom.name, name);
        assert.strictEqual(String(chatroom.owner), String(owner._id));
        assert.strictEqual(chatroom.partecipants.length, 2);
        assert.ok(chatroom.partecipants.some((p) => String(p.id) === String(member._id) && p.username === member.username));
        assert.ok(chatroom.admins.some((a) => String(a.id) === String(owner._id)));
        assert.strictEqual(chatroom.admins.some((a) => String(a.id) === String(member._id)), false);
    });

    test(`[${store}] findByName restituisce null per un nome che non esiste`, { skip }, async () => {
        setup(store);

        const chatroomRepository = loadFresh("../repositories/chatroomRepository", store);
        const chatroom = await chatroomRepository.findByName(uniqueName("inesistente"));
        console.log(chatroom);

        assert.strictEqual(chatroom, null);
    });

    test(`[${store}] findByName con un nome parziale restituisce null`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const name = uniqueName("c");
        await adapter.insertChatroom(owner, name);

        const chatroomRepository = loadFresh("../repositories/chatroomRepository", store);
        const chatroom = await chatroomRepository.findByName(name.slice(0, -1));
        console.log(chatroom);

        assert.strictEqual(chatroom, null);
    });

    test(`[${store}] findByName non distingue le maiuscole`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const name = uniqueName("c");
        await adapter.insertChatroom(owner, name);

        const chatroomRepository = loadFresh("../repositories/chatroomRepository", store);
        const chatroom = await chatroomRepository.findByName(name.toUpperCase());
        console.log(chatroom);

        assert.strictEqual(chatroom.name, name);
    });
}
