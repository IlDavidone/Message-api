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
        insertMessage: async (user, channelId, text, toChatroom = true) => {
            const Message = require("../config/database/messages");

            await Message.create({ sender: String(user._id), toChatroom: toChatroom, recipient: String(channelId), text: text });
        },
        insertInvitation: async (chatroomId, sender, recipient) => {
            const Invitation = require("../config/database/invitations");

            await Invitation.create({
                chatroomId: String(chatroomId),
                creator: String(sender._id),
                recipient: String(recipient._id),
                accepted: false,
                creationDate: Date.now(),
                expirationDate: Date.now() + 7 * 24 * 3600 * 1000,
                originalMaxAge: 604800000,
            });
        },
        countChannels: async (chatroomId) => require("../config/database/channels").countDocuments({ chatroomId: String(chatroomId) }),
        countMessages: async (channelIds) => require("../config/database/messages").countDocuments({ recipient: { $in: channelIds.map(String) } }),
        countInvitations: async (chatroomId) => require("../config/database/invitations").countDocuments({ chatroomId: String(chatroomId) }),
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
        insertMessage: async (user, channelId, text) => {
            await getMysqlPool().execute(
                "INSERT INTO messages (user_id, channel_id, text, created_at) VALUES (?, ?, ?, NOW())",
                [user._id, channelId, text]
            );
        },
        insertInvitation: async (chatroomId, sender, recipient) => {
            await getMysqlPool().execute(
                "INSERT INTO invitations (sender_id, recipient_id, chatroom_id, accepted, expiration_date, original_max_age, created_at, updated_at) VALUES (?, ?, ?, FALSE, DATE_ADD(NOW(), INTERVAL 7 DAY), 604800, NOW(), NOW())",
                [sender._id, recipient._id, chatroomId]
            );
        },
        countChannels: async (chatroomId) => {
            const [rows] = await getMysqlPool().execute("SELECT COUNT(*) AS n FROM channels WHERE chatroom_id = ?", [chatroomId]);

            return rows[0].n;
        },
        countMessages: async (channelIds) => {
            const [rows] = await getMysqlPool().query("SELECT COUNT(*) AS n FROM messages WHERE channel_id IN (?)", [channelIds]);

            return rows[0].n;
        },
        countInvitations: async (chatroomId) => {
            const [rows] = await getMysqlPool().execute("SELECT COUNT(*) AS n FROM invitations WHERE chatroom_id = ?", [chatroomId]);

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

function loadChatroomRepository(store) {
    const chatroomRepository = loadFresh("../repositories/chatroomRepository", store);
    closers.push(() => chatroomRepository.close());

    return chatroomRepository;
}

async function buildScenario(adapter, userRepository) {
    const owner = await insertSampleUser(userRepository);
    const guest = await insertSampleUser(userRepository);
    const otherGuest = await insertSampleUser(userRepository);
    const sharedText = uniqueName("stesso-testo");

    const chatroomId = await adapter.insertChatroom(owner, uniqueName("a"));
    const channelA1 = await adapter.insertChannel(chatroomId, "generale");
    const channelA2 = await adapter.insertChannel(chatroomId, "annunci");
    await adapter.insertMessage(owner, channelA1, sharedText);
    await adapter.insertMessage(owner, channelA1, uniqueName("due"));
    await adapter.insertMessage(owner, channelA2, uniqueName("tre"));
    await adapter.insertInvitation(chatroomId, owner, guest);

    const otherChatroomId = await adapter.insertChatroom(owner, uniqueName("b"));
    const channelB = await adapter.insertChannel(otherChatroomId, "generale");
    await adapter.insertMessage(owner, channelB, sharedText);
    await adapter.insertInvitation(otherChatroomId, owner, otherGuest);

    return { owner, chatroomId, channelsOfA: [channelA1, channelA2], otherChatroomId, channelsOfB: [channelB] };
}

for (const store of ["mongo", "mysql"]) {
    const skip = missingConfiguration(store);
    const adapter = adapters[store];

    test(`[${store}] remove cancella la chatroom con i suoi canali, messaggi e inviti e lascia quelli di un'altra chatroom`, { skip }, async () => {
        const userRepository = setup(store);
        const scenario = await buildScenario(adapter, userRepository);
        const chatroomRepository = loadChatroomRepository(store);

        assert.strictEqual(await adapter.countChannels(scenario.chatroomId), 2);
        assert.strictEqual(await adapter.countMessages(scenario.channelsOfA), 3);
        assert.strictEqual(await adapter.countInvitations(scenario.chatroomId), 1);

        assert.strictEqual(await chatroomRepository.remove(scenario.chatroomId), true);

        assert.strictEqual(await chatroomRepository.findById(scenario.chatroomId), null);
        assert.strictEqual(await adapter.countChannels(scenario.chatroomId), 0);
        assert.strictEqual(await adapter.countMessages(scenario.channelsOfA), 0);
        assert.strictEqual(await adapter.countInvitations(scenario.chatroomId), 0);

        assert.ok(await chatroomRepository.findById(scenario.otherChatroomId));
        assert.strictEqual(await adapter.countChannels(scenario.otherChatroomId), 1);
        assert.strictEqual(await adapter.countMessages(scenario.channelsOfB), 1);
        assert.strictEqual(await adapter.countInvitations(scenario.otherChatroomId), 1);
    });

    test(`[${store}] remove non cancella gli utenti`, { skip }, async () => {
        const userRepository = setup(store);
        const scenario = await buildScenario(adapter, userRepository);
        const chatroomRepository = loadChatroomRepository(store);

        await chatroomRepository.remove(scenario.chatroomId);

        assert.ok(await userRepository.findByUsername(scenario.owner.username));
    });

    test(`[${store}] remove di una chatroom che non esiste risponde false`, { skip }, async () => {
        setup(store);
        const chatroomRepository = loadChatroomRepository(store);

        assert.strictEqual(await chatroomRepository.remove(adapter.unknownId()), false);
    });

    test(`[${store}] remove con un id non valido risponde false`, { skip }, async () => {
        setup(store);
        const chatroomRepository = loadChatroomRepository(store);

        assert.strictEqual(await chatroomRepository.remove("abc"), false);
    });
}

test("[mongo] remove non cancella i messaggi che non sono di un canale", { skip: missingConfiguration("mongo") }, async () => {
    const Message = require("../config/database/messages");
    const userRepository = setup("mongo");
    const scenario = await buildScenario(adapters.mongo, userRepository);
    const chatroomRepository = loadChatroomRepository("mongo");
    const direct = await Message.create({
        sender: String(scenario.owner._id),
        toChatroom: false,
        recipient: String(scenario.channelsOfA[0]),
        text: uniqueName("diretto"),
    });

    assert.strictEqual(await chatroomRepository.remove(scenario.chatroomId), true);

    assert.ok(await Message.findById(direct._id));
});

test("[mysql] remove cancella anche le partecipazioni della chatroom e lascia quelle di un'altra", { skip: missingConfiguration("mysql") }, async () => {
    const userRepository = setup("mysql");
    const scenario = await buildScenario(adapters.mysql, userRepository);
    const chatroomRepository = loadChatroomRepository("mysql");
    const count = async (chatroomId) => {
        const [rows] = await getMysqlPool().execute("SELECT COUNT(*) AS n FROM participations WHERE chatroom_id = ?", [chatroomId]);

        return rows[0].n;
    };

    assert.strictEqual(await count(scenario.chatroomId), 1);

    await chatroomRepository.remove(scenario.chatroomId);

    assert.strictEqual(await count(scenario.chatroomId), 0);
    assert.strictEqual(await count(scenario.otherChatroomId), 1);
});
