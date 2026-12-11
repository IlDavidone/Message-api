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
        countMedia: async (messageId) => {
            const [rows] = await getMysqlPool().execute("SELECT COUNT(*) AS n FROM message_media WHERE message_id = ?", [messageId]);

            return rows[0].n;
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

const validIds = {
    mongo: { valid: ["507f1f77bcf86cd799439011"], invalid: ["12", "abc", "", "-5"] },
    mysql: { valid: ["12", 12], invalid: ["abc", "", "-5", "0", "1.5", "507f1f77bcf86cd799439011"] },
};

async function messageWithMedia(store, adapter, media) {
    const userRepository = setup(store);
    const owner = await insertSampleUser(userRepository);
    const channelId = await createChannel(adapter, owner);
    const messageRepository = loadMessageRepository(store);
    const message = await messageRepository.insert(channelId, { senderId: owner._id, text: "da cancellare", media: media });

    return { owner, channelId, messageRepository, message };
}

for (const store of ["mongo", "mysql"]) {
    const skip = missingConfiguration(store);
    const adapter = adapters[store];

    test(`[${store}] findById restituisce il messaggio con mittente, canale, testo e media`, { skip }, async () => {
        const media = ["https://example.com/b.png", "https://example.com/a.png"];
        const { owner, channelId, messageRepository, message } = await messageWithMedia(store, adapter, media);

        const found = await messageRepository.findById(message._id);

        assert.strictEqual(String(found._id), String(message._id));
        assert.strictEqual(String(found.sender), String(owner._id));
        assert.strictEqual(String(found.recipient), String(channelId));
        assert.strictEqual(found.toChatroom, true);
        assert.strictEqual(found.text, "da cancellare");
        assert.deepStrictEqual(found.media, media);
        assert.ok(found.createdAt);
    });

    for (const [name, id] of [["un id che non c'è", null], ["un id non valido", "abc"], ["una stringa vuota", ""]]) {
        test(`[${store}] findById con ${name} risponde null`, { skip }, async () => {
            setup(store);
            const messageRepository = loadMessageRepository(store);

            assert.strictEqual(await messageRepository.findById(id === null ? adapter.unknownId() : id), null);
        });
    }

    test(`[${store}] remove cancella il messaggio, risponde true e lascia gli altri messaggi del canale`, { skip }, async () => {
        const { owner, channelId, messageRepository, message } = await messageWithMedia(store, adapter, []);
        const other = await messageRepository.insert(channelId, { senderId: owner._id, text: "resta" });

        assert.strictEqual(await messageRepository.remove(message._id), true);

        assert.strictEqual(await messageRepository.findById(message._id), null);
        assert.strictEqual(String((await messageRepository.findById(other._id))._id), String(other._id));
        assert.strictEqual(await adapter.countMessages(channelId), 1);
    });

    test(`[${store}] remove di un messaggio che non c'è o con un id non valido risponde false e non cancella niente`, { skip }, async () => {
        const { channelId, messageRepository } = await messageWithMedia(store, adapter, []);

        assert.strictEqual(await messageRepository.remove(adapter.unknownId()), false);
        assert.strictEqual(await messageRepository.remove("abc"), false);
        assert.strictEqual(await messageRepository.remove(""), false);
        assert.strictEqual(await adapter.countMessages(channelId), 1);
    });

    test(`[${store}] isValidId riconosce gli id validi di questo database`, { skip }, async () => {
        setup(store);
        const messageRepository = loadMessageRepository(store);

        for (const id of validIds[store].valid) {
            assert.strictEqual(messageRepository.isValidId(id), true, "valido: " + id);
        }

        for (const id of validIds[store].invalid) {
            assert.strictEqual(messageRepository.isValidId(id), false, "non valido: " + id);
        }
    });
}

test("[mysql] remove di un messaggio cancella anche i suoi media e lascia quelli degli altri messaggi", { skip: missingConfiguration("mysql") }, async () => {
    const { owner, channelId, messageRepository, message } = await messageWithMedia("mysql", adapters.mysql, ["https://example.com/a.png", "https://example.com/b.png"]);
    const other = await messageRepository.insert(channelId, { senderId: owner._id, text: "con un media", media: ["https://example.com/c.png"] });

    assert.strictEqual(await adapters.mysql.countMedia(message._id), 2);

    assert.strictEqual(await messageRepository.remove(message._id), true);

    assert.strictEqual(await adapters.mysql.countMedia(message._id), 0);
    assert.strictEqual(await adapters.mysql.countMedia(other._id), 1);
});
