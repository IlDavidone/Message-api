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
    process.env.MESSAGE_STORE = store;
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
        insertChannel: async (chatroomId, name) => {
            const Channel = require("../config/database/channels");

            const channel = await Channel.create({
                chatroomId: String(chatroomId),
                name: name,
                forAdmin: false,
                creationDate: Date.now(),
            });

            return channel._id;
        },
        countMessages: async (channelId) => require("../config/database/messages").countDocuments({ recipient: String(channelId) }),
        setCreatedAt: async (messageId, date) => {
            await require("../config/database/messages").collection.updateOne(
                { _id: new mongoose.Types.ObjectId(String(messageId)) },
                { $set: { createdAt: date } }
            );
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
        insertChannel: async (chatroomId, name) => {
            const [result] = await getMysqlPool().execute(
                "INSERT INTO channels (chatroom_id, name, for_admin, created_at) VALUES (?, ?, FALSE, NOW())",
                [chatroomId, name]
            );

            return result.insertId;
        },
        countMessages: async (channelId) => {
            const [rows] = await getMysqlPool().execute("SELECT COUNT(*) AS n FROM messages WHERE channel_id = ?", [channelId]);

            return rows[0].n;
        },
        setCreatedAt: async (messageId, date) => {
            await getMysqlPool().execute("UPDATE messages SET created_at = ? WHERE id = ?", [date, messageId]);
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

function loadMessageRepository(store) {
    const messageRepository = loadFresh("../repositories/messageRepository", store);
    closers.push(() => messageRepository.close());

    return messageRepository;
}

async function createChannel(adapter, owner) {
    const chatroomId = await adapter.insertChatroom(owner, uniqueName("c"));

    return await adapter.insertChannel(chatroomId, "generale");
}

async function addMessages(messageRepository, channelId, sender, count) {
    for (let number = 1; number <= count; number++) {
        await messageRepository.insert(channelId, { senderId: sender._id, text: "m" + number });
    }
}

const texts = (messages) => messages.map((message) => message.text);

for (const store of ["mongo", "mysql"]) {
    const skip = missingConfiguration(store);
    const adapter = adapters[store];

    test(`[${store}] findPageByChannelId con 7 messaggi e limit 3 dà le pagine dal più nuovo`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const channelId = await createChannel(adapter, owner);
        const messageRepository = loadMessageRepository(store);
        await addMessages(messageRepository, channelId, owner, 7);

        assert.deepStrictEqual(texts(await messageRepository.findPageByChannelId(channelId, { page: 1, limit: 3 })), ["m7", "m6", "m5"]);
        assert.deepStrictEqual(texts(await messageRepository.findPageByChannelId(channelId, { page: 2, limit: 3 })), ["m4", "m3", "m2"]);
        assert.deepStrictEqual(texts(await messageRepository.findPageByChannelId(channelId, { page: 3, limit: 3 })), ["m1"]);
    });

    test(`[${store}] findPageByChannelId con una pagina oltre i dati dà un elenco vuoto`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const channelId = await createChannel(adapter, owner);
        const messageRepository = loadMessageRepository(store);
        await addMessages(messageRepository, channelId, owner, 7);

        assert.deepStrictEqual(await messageRepository.findPageByChannelId(channelId, { page: 5, limit: 3 }), []);
    });

    test(`[${store}] findPageByChannelId con limit più grande dei messaggi li dà tutti, dal più nuovo`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const channelId = await createChannel(adapter, owner);
        const messageRepository = loadMessageRepository(store);
        await addMessages(messageRepository, channelId, owner, 4);

        assert.deepStrictEqual(texts(await messageRepository.findPageByChannelId(channelId, { page: 1, limit: 100 })), ["m4", "m3", "m2", "m1"]);
    });

    test(`[${store}] findPageByChannelId restituisce i campi del messaggio e i media nello stesso ordine`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const channelId = await createChannel(adapter, owner);
        const messageRepository = loadMessageRepository(store);
        const media = ["https://example.com/b.png", "https://example.com/a.png"];
        const inserted = await messageRepository.insert(channelId, { senderId: owner._id, text: "con media", media: media });
        await messageRepository.insert(channelId, { senderId: owner._id, text: "senza media" });

        const page = await messageRepository.findPageByChannelId(channelId, { page: 2, limit: 1 });

        assert.strictEqual(page.length, 1);
        assert.strictEqual(String(page[0]._id), String(inserted._id));
        assert.strictEqual(String(page[0].sender), String(owner._id));
        assert.strictEqual(String(page[0].recipient), String(channelId));
        assert.strictEqual(page[0].toChatroom, true);
        assert.deepStrictEqual(page[0].media, media);
        assert.ok(page[0].createdAt);
    });

    test(`[${store}] findPageByChannelId e countByChannelId non contano i messaggi di un altro canale`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const channelId = await createChannel(adapter, owner);
        const otherChannelId = await createChannel(adapter, owner);
        const messageRepository = loadMessageRepository(store);
        await addMessages(messageRepository, channelId, owner, 2);
        await addMessages(messageRepository, otherChannelId, owner, 5);

        assert.deepStrictEqual(texts(await messageRepository.findPageByChannelId(channelId, { page: 1, limit: 10 })), ["m2", "m1"]);
        assert.strictEqual(await messageRepository.countByChannelId(channelId), 2);
    });

    test(`[${store}] countByChannelId conta i messaggi del canale e dà 0 per un canale vuoto o che non c'è`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const channelId = await createChannel(adapter, owner);
        const emptyChannelId = await createChannel(adapter, owner);
        const messageRepository = loadMessageRepository(store);
        await addMessages(messageRepository, channelId, owner, 7);

        assert.strictEqual(await messageRepository.countByChannelId(channelId), 7);
        assert.strictEqual(await messageRepository.countByChannelId(emptyChannelId), 0);
        assert.strictEqual(await messageRepository.countByChannelId(adapter.unknownId()), 0);
        assert.deepStrictEqual(await messageRepository.findPageByChannelId(adapter.unknownId(), { page: 1, limit: 3 }), []);
    });

    test(`[${store}] findPageByChannelId ordina per data decrescente, e non per id, quando le date sono diverse`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const channelId = await createChannel(adapter, owner);
        const messageRepository = loadMessageRepository(store);
        const oldest = await messageRepository.insert(channelId, { senderId: owner._id, text: "inserito per primo, il più nuovo" });
        const middle = await messageRepository.insert(channelId, { senderId: owner._id, text: "inserito per secondo, in mezzo" });
        const newest = await messageRepository.insert(channelId, { senderId: owner._id, text: "inserito per ultimo, il più vecchio" });
        await adapter.setCreatedAt(oldest._id, new Date("2026-12-10T10:00:03Z"));
        await adapter.setCreatedAt(middle._id, new Date("2026-12-10T10:00:02Z"));
        await adapter.setCreatedAt(newest._id, new Date("2026-12-10T10:00:01Z"));

        const page = await messageRepository.findPageByChannelId(channelId, { page: 1, limit: 3 });

        assert.deepStrictEqual(texts(page), [
            "inserito per primo, il più nuovo",
            "inserito per secondo, in mezzo",
            "inserito per ultimo, il più vecchio",
        ]);
    });
}
