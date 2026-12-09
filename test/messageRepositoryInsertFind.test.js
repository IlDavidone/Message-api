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

for (const store of ["mongo", "mysql"]) {
    const skip = missingConfiguration(store);
    const adapter = adapters[store];

    test(`[${store}] insert restituisce il messaggio con mittente, canale, testo e media`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const channelId = await createChannel(adapter, owner);
        const messageRepository = loadMessageRepository(store);

        const message = await messageRepository.insert(channelId, {
            senderId: owner._id,
            text: "ciao a tutti",
            media: ["https://example.com/a.png", "https://example.com/b.png"],
        });

        assert.ok(message._id);
        assert.strictEqual(String(message.sender), String(owner._id));
        assert.strictEqual(message.toChatroom, true);
        assert.strictEqual(String(message.recipient), String(channelId));
        assert.strictEqual(message.text, "ciao a tutti");
        assert.deepStrictEqual(message.media, ["https://example.com/a.png", "https://example.com/b.png"]);
        assert.ok(message.createdAt);
    });

    for (const media of [[], ["https://example.com/a.png"], ["https://example.com/c.png", "https://example.com/a.png", "https://example.com/b.png"]]) {
        test(`[${store}] insert e findByChannelId con ${media.length} indirizzi di media li restituiscono nello stesso ordine`, { skip }, async () => {
            const userRepository = setup(store);
            const owner = await insertSampleUser(userRepository);
            const channelId = await createChannel(adapter, owner);
            const messageRepository = loadMessageRepository(store);

            await messageRepository.insert(channelId, { senderId: owner._id, text: "con media", media: media });

            const messages = await messageRepository.findByChannelId(channelId);

            assert.strictEqual(messages.length, 1);
            assert.deepStrictEqual(messages[0].media, media);
        });
    }

    test(`[${store}] insert di un messaggio con solo media dà text stringa vuota`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const channelId = await createChannel(adapter, owner);
        const messageRepository = loadMessageRepository(store);

        const message = await messageRepository.insert(channelId, { senderId: owner._id, media: ["https://example.com/a.png"] });
        const [stored] = await messageRepository.findByChannelId(channelId);

        assert.strictEqual(message.text, "");
        assert.strictEqual(stored.text, "");
    });

    test(`[${store}] findByChannelId restituisce solo i messaggi di quel canale`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const channelId = await createChannel(adapter, owner);
        const otherChannelId = await createChannel(adapter, owner);
        const messageRepository = loadMessageRepository(store);

        await messageRepository.insert(channelId, { senderId: owner._id, text: "uno" });
        await messageRepository.insert(otherChannelId, { senderId: owner._id, text: "altro canale" });
        await messageRepository.insert(channelId, { senderId: owner._id, text: "due" });

        const messages = await messageRepository.findByChannelId(channelId);

        assert.deepStrictEqual(messages.map((message) => message.text), ["uno", "due"]);
    });

    test(`[${store}] findByChannelId restituisce i messaggi dal più vecchio, anche se inseriti nello stesso istante`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const channelId = await createChannel(adapter, owner);
        const messageRepository = loadMessageRepository(store);
        const texts = ["a", "b", "c", "d", "e", "f"];

        for (const text of texts) {
            await messageRepository.insert(channelId, { senderId: owner._id, text: text });
        }

        const messages = await messageRepository.findByChannelId(channelId);

        assert.deepStrictEqual(messages.map((message) => message.text), texts);
    });

    test(`[${store}] findByChannelId con un canale senza messaggi o che non esiste restituisce un elenco vuoto`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const channelId = await createChannel(adapter, owner);
        const messageRepository = loadMessageRepository(store);

        assert.deepStrictEqual(await messageRepository.findByChannelId(channelId), []);
        assert.deepStrictEqual(await messageRepository.findByChannelId(adapter.unknownId()), []);
        assert.deepStrictEqual(await messageRepository.findByChannelId("abc"), []);
    });
}

test("[mysql] insert con un indirizzo di media troppo lungo fallisce e non lascia nessun messaggio", { skip: missingConfiguration("mysql") }, async () => {
    const userRepository = setup("mysql");
    const owner = await insertSampleUser(userRepository);
    const channelId = await createChannel(adapters.mysql, owner);
    const messageRepository = loadMessageRepository("mysql");

    await assert.rejects(
        messageRepository.insert(channelId, {
            senderId: owner._id,
            text: "con un indirizzo troppo lungo",
            media: ["https://example.com/ok.png", "https://example.com/" + "x".repeat(600)],
        })
    );

    assert.strictEqual(await adapters.mysql.countMessages(channelId), 0);
});

test("[mysql] insert in un canale che non esiste fallisce", { skip: missingConfiguration("mysql") }, async () => {
    const userRepository = setup("mysql");
    const owner = await insertSampleUser(userRepository);
    const messageRepository = loadMessageRepository("mysql");

    await assert.rejects(messageRepository.insert(adapters.mysql.unknownId(), { senderId: owner._id, text: "nel vuoto" }));
});

test("[mysql] dopo un insert fallito il successivo funziona e nel canale c'è solo il messaggio riuscito", { skip: missingConfiguration("mysql") }, async () => {
    const userRepository = setup("mysql");
    const owner = await insertSampleUser(userRepository);
    const channelId = await createChannel(adapters.mysql, owner);
    const messageRepository = loadMessageRepository("mysql");

    await assert.rejects(
        messageRepository.insert(channelId, { senderId: owner._id, text: "fallito", media: ["https://example.com/" + "x".repeat(600)] })
    );
    await messageRepository.insert(channelId, { senderId: owner._id, text: "riuscito", media: ["https://example.com/a.png"] });

    const messages = await messageRepository.findByChannelId(channelId);

    assert.deepStrictEqual(messages.map((message) => message.text), ["riuscito"]);
});
