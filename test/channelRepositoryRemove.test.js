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

    test(`[${store}] remove cancella il canale, risponde true e lascia gli altri canali della chatroom`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const chatroomId = await adapter.insertChatroom(owner, uniqueName("c"));
        const channelId = await adapter.insertChannel(chatroomId, "generale", false);
        await adapter.insertChannel(chatroomId, "annunci", false);

        const channelRepository = loadFresh("../repositories/channelRepository", store);

        assert.strictEqual(await channelRepository.remove(channelId), true);
        assert.strictEqual(await channelRepository.findByName(chatroomId, "generale"), null);
        assert.deepStrictEqual((await channelRepository.findByChatroomId(chatroomId)).map((item) => item.name), ["annunci"]);
    });

    test(`[${store}] remove di un canale con lo stesso nome in un'altra chatroom cancella solo quello indicato`, { skip }, async () => {
        const userRepository = setup(store);
        const owner = await insertSampleUser(userRepository);
        const chatroomId = await adapter.insertChatroom(owner, uniqueName("c"));
        const otherChatroomId = await adapter.insertChatroom(owner, uniqueName("o"));
        const channelId = await adapter.insertChannel(chatroomId, "generale", false);
        await adapter.insertChannel(otherChatroomId, "generale", false);

        const channelRepository = loadFresh("../repositories/channelRepository", store);
        await channelRepository.remove(channelId);

        assert.strictEqual(await channelRepository.findByName(chatroomId, "generale"), null);
        assert.ok(await channelRepository.findByName(otherChatroomId, "generale"));
    });

    test(`[${store}] remove di un canale che non esiste risponde false`, { skip }, async () => {
        setup(store);

        const channelRepository = loadFresh("../repositories/channelRepository", store);

        assert.strictEqual(await channelRepository.remove(adapter.unknownId()), false);
    });

    test(`[${store}] remove con un id non valido risponde false`, { skip }, async () => {
        setup(store);

        const channelRepository = loadFresh("../repositories/channelRepository", store);

        assert.strictEqual(await channelRepository.remove("abc"), false);
    });
}

test("[mysql] remove cancella anche i messaggi del canale e lascia quelli degli altri canali", { skip: missingConfiguration("mysql") }, async () => {
    const userRepository = setup("mysql");
    const owner = await insertSampleUser(userRepository);
    const chatroomId = await adapters.mysql.insertChatroom(owner, uniqueName("c"));
    const channelId = await adapters.mysql.insertChannel(chatroomId, "generale", false);
    const otherChannelId = await adapters.mysql.insertChannel(chatroomId, "annunci", false);

    for (const [id, text] of [[channelId, "uno"], [channelId, "due"], [otherChannelId, "tre"]]) {
        await getMysqlPool().execute(
            "INSERT INTO messages (user_id, channel_id, text, created_at) VALUES (?, ?, ?, NOW())",
            [owner._id, id, text]
        );
    }

    const channelRepository = loadFresh("../repositories/channelRepository", "mysql");
    await channelRepository.remove(channelId);

    const [removed] = await getMysqlPool().execute("SELECT COUNT(*) AS n FROM messages WHERE channel_id = ?", [channelId]);
    const [kept] = await getMysqlPool().execute("SELECT COUNT(*) AS n FROM messages WHERE channel_id = ?", [otherChannelId]);
    assert.strictEqual(removed[0].n, 0);
    assert.strictEqual(kept[0].n, 1);
});

test("[mongo] remove cancella i messaggi del canale e lascia quelli degli altri canali e di un'altra chatroom", { skip: missingConfiguration("mongo") }, async () => {
    const Message = require("../config/database/messages");
    const userRepository = setup("mongo");
    const owner = await insertSampleUser(userRepository);
    const chatroomId = await adapters.mongo.insertChatroom(owner, uniqueName("c"));
    const otherChatroomId = await adapters.mongo.insertChatroom(owner, uniqueName("o"));
    const channelId = await adapters.mongo.insertChannel(chatroomId, "generale", false);
    const otherChannelId = await adapters.mongo.insertChannel(chatroomId, "annunci", false);
    const channelInOtherChatroomId = await adapters.mongo.insertChannel(otherChatroomId, "generale", false);
    const sharedText = uniqueName("stesso-testo");

    for (const [id, text] of [[channelId, sharedText], [channelId, uniqueName("due")], [otherChannelId, uniqueName("tre")], [channelInOtherChatroomId, sharedText]]) {
        await Message.create({ sender: String(owner._id), toChatroom: true, recipient: String(id), text: text });
    }

    const channelRepository = loadFresh("../repositories/channelRepository", "mongo");
    assert.strictEqual(await channelRepository.remove(channelId), true);

    assert.strictEqual(await Message.countDocuments({ recipient: String(channelId) }), 0);
    assert.strictEqual(await Message.countDocuments({ recipient: String(otherChannelId) }), 1);
    assert.strictEqual(await Message.countDocuments({ recipient: String(channelInOtherChatroomId), text: sharedText }), 1);
});

test("[mongo] remove non cancella i messaggi che non sono di un canale", { skip: missingConfiguration("mongo") }, async () => {
    const Message = require("../config/database/messages");
    const userRepository = setup("mongo");
    const owner = await insertSampleUser(userRepository);
    const chatroomId = await adapters.mongo.insertChatroom(owner, uniqueName("c"));
    const channelId = await adapters.mongo.insertChannel(chatroomId, "generale", false);
    const direct = await Message.create({ sender: String(owner._id), toChatroom: false, recipient: String(channelId), text: uniqueName("diretto") });
    const withoutRecipient = await Message.create({ sender: String(owner._id), text: uniqueName("senza-destinatario") });

    const channelRepository = loadFresh("../repositories/channelRepository", "mongo");
    assert.strictEqual(await channelRepository.remove(channelId), true);

    assert.ok(await Message.findById(direct._id));
    assert.ok(await Message.findById(withoutRecipient._id));
});
