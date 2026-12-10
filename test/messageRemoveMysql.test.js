const { test, after } = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const fs = require("node:fs");
const mongoose = require("mongoose");

const envPath = path.join(__dirname, "..", ".env");
if (fs.existsSync(envPath)) {
    process.loadEnvFile(envPath);
}

process.env.USER_STORE = "mysql";
process.env.CHATROOM_STORE = "mysql";
process.env.CHANNEL_STORE = "mysql";
process.env.MESSAGE_STORE = "mysql";

const requiredVariables = ["DB_ACCESS_STRING", "DB_HOST", "DB_PORT", "DB_USER", "DB_PASSWORD", "DB_NAME"];
const missing = requiredVariables.filter((name) => !process.env[name]);
const skip = missing.length > 0 ? "Configurazione mancante: " + missing.join(", ") : false;

if (!skip) {
    mongoose.connect(process.env.DB_ACCESS_STRING);
}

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
    if (!skip) {
        await require("../repositories/userRepository").close();
        await require("../repositories/chatroomRepository").close();
        await require("../repositories/channelRepository").close();
        await require("../repositories/messageRepository").close();
    }
    if (mysqlPool) {
        await mysqlPool.end();
    }
    await mongoose.disconnect();
});

function uniqueName(prefix) {
    return prefix + Date.now().toString() + "_" + Math.random().toString(36).slice(2);
}

function fakeResponse() {
    return {
        statusCode: undefined,
        body: undefined,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        },
    };
}

async function insertSampleUser() {
    const userRepository = require("../repositories/userRepository");
    const username = uniqueName("u");

    return await userRepository.insertUser({
        username: username,
        email: username + "@mail.com",
        passwordSalt: "salt",
        passwordHash: "hash",
    });
}

async function setupChatroom() {
    const admin = await insertSampleUser();
    const member = await insertSampleUser();
    const outsider = await insertSampleUser();
    const [result] = await getMysqlPool().execute(
        "INSERT INTO chatrooms (name, is_public, creator_id, owner_id, created_at, updated_at) VALUES (?, FALSE, ?, ?, NOW(), NOW())",
        [uniqueName("c"), admin._id, admin._id]
    );
    await getMysqlPool().execute(
        "INSERT INTO participations (user_id, chatroom_id, is_admin) VALUES (?, ?, TRUE), (?, ?, FALSE)",
        [admin._id, result.insertId, member._id, result.insertId]
    );
    const channel = await require("../repositories/channelRepository").insert(result.insertId, { name: "generale", forAdmin: false });

    return { admin, member, outsider, chatroomId: result.insertId, channel };
}

async function addMessage(channel, sender, text, media) {
    return await require("../repositories/messageRepository").insert(channel._id, {
        senderId: sender._id,
        text: text,
        media: media || [],
    });
}

async function callRemoveMessage(messageId, user) {
    const { removeMessage } = require("../controllers/messageUtils");
    const res = fakeResponse();
    await removeMessage({ params: { id: String(messageId) }, user: { _id: user._id } }, res);

    return res;
}

async function stillThere(message) {
    return (await require("../repositories/messageRepository").findById(message._id)) !== null;
}

test("[mysql] removeMessage lascia cancellare il messaggio al suo mittente (non admin) e risponde 200 con il messaggio cancellato", { skip }, async () => {
    const { member, channel } = await setupChatroom();
    const message = await addMessage(channel, member, "mio messaggio");

    const res = await callRemoveMessage(message._id, member);

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.message, "The message has been deleted successfully");
    assert.strictEqual(String(res.body.deletedMessage._id), String(message._id));
    assert.strictEqual(res.body.deletedMessage.text, "mio messaggio");
    assert.strictEqual(await stillThere(message), false);
});

test("[mysql] removeMessage riconosce il mittente anche se il suo id arriva come stringa", { skip }, async () => {
    const { member, channel } = await setupChatroom();
    const message = await addMessage(channel, member, "mio messaggio");

    const res = await callRemoveMessage(message._id, { _id: String(member._id) });

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(await stillThere(message), false);
});

test("[mysql] removeMessage lascia cancellare il messaggio di un altro a un admin della chatroom", { skip }, async () => {
    const { admin, member, channel } = await setupChatroom();
    const message = await addMessage(channel, member, "di un partecipante");

    const res = await callRemoveMessage(message._id, admin);

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(await stillThere(message), false);
});

test("[mysql] removeMessage risponde 403 a un partecipante che non è né mittente né admin, e non cancella", { skip }, async () => {
    const { admin, member, channel } = await setupChatroom();
    const message = await addMessage(channel, admin, "dell'admin");

    const res = await callRemoveMessage(message._id, member);

    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(await stillThere(message), true);
});

test("[mysql] removeMessage risponde 403 a chi non è nella chatroom, e non cancella", { skip }, async () => {
    const { admin, outsider, channel } = await setupChatroom();
    const message = await addMessage(channel, admin, "dell'admin");

    const res = await callRemoveMessage(message._id, outsider);

    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(await stillThere(message), true);
});

test("[mysql] removeMessage risponde 404 per un messaggio che non c'è", { skip }, async () => {
    const { member } = await setupChatroom();

    const res = await callRemoveMessage(2000000000, member);

    assert.strictEqual(res.statusCode, 404);
});

for (const [name, id] of [["una parola", "abc"], ["un id Mongo", "507f1f77bcf86cd799439011"], ["un numero negativo", "-5"]]) {
    test(`[mysql] removeMessage con ${name} come id risponde 400`, { skip }, async () => {
        const { member } = await setupChatroom();

        const res = await callRemoveMessage(id, member);

        assert.strictEqual(res.statusCode, 400);
    });
}

test("[mysql] removeMessage cancella anche i media del messaggio e lascia gli altri messaggi del canale", { skip }, async () => {
    const { member, channel } = await setupChatroom();
    const message = await addMessage(channel, member, "con media", ["https://example.com/a.png", "https://example.com/b.png"]);
    const other = await addMessage(channel, member, "resta", ["https://example.com/c.png"]);

    const res = await callRemoveMessage(message._id, member);

    assert.strictEqual(res.statusCode, 200);
    assert.deepStrictEqual(res.body.deletedMessage.media, ["https://example.com/a.png", "https://example.com/b.png"]);
    const [media] = await getMysqlPool().execute("SELECT message_id FROM message_media WHERE message_id IN (?, ?)", [message._id, other._id]);
    assert.deepStrictEqual(media.map((row) => row.message_id), [other._id]);
    assert.strictEqual(await stillThere(other), true);
});

for (const [name, fakeRemove] of [
    ["lancia un errore", async () => { throw new Error("cancellazione fallita di proposito"); }],
    ["risponde false", async () => false],
]) {
    test(`[mysql] removeMessage risponde 500 se la cancellazione ${name}`, { skip }, async () => {
        const { member, channel } = await setupChatroom();
        const message = await addMessage(channel, member, "mio messaggio");
        const messageRepository = require("../repositories/messageRepository");
        const originalRemove = messageRepository.remove;
        messageRepository.remove = fakeRemove;

        try {
            const res = await callRemoveMessage(message._id, member);

            assert.strictEqual(res.statusCode, 500);
        } finally {
            messageRepository.remove = originalRemove;
        }

        assert.strictEqual(await stillThere(message), true);
    });
}
