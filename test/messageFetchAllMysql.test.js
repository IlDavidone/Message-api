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
process.env.INVITATION_STORE = "mysql";
process.env.MESSAGE_STORE = "mysql";

const requiredVariables = ["DB_ACCESS_STRING", "DB_HOST", "DB_PORT", "DB_USER", "DB_PASSWORD", "DB_NAME"];
const missing = requiredVariables.filter((name) => !process.env[name]);
const skip = missing.length > 0 ? "Configurazione mancante: " + missing.join(", ") : false;

if (!skip) {
    mongoose.connect(process.env.DB_ACCESS_STRING);
}

after(async () => {
    if (!skip) {
        await require("../repositories/userRepository").close();
        await require("../repositories/chatroomRepository").close();
        await require("../repositories/channelRepository").close();
        await require("../repositories/messageRepository").close();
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

async function createChatroomWithChannel() {
    const chatroomRepository = require("../repositories/chatroomRepository");
    const channelRepository = require("../repositories/channelRepository");
    const owner = await insertSampleUser();
    const chatroom = await chatroomRepository.create(owner, uniqueName("c"));
    const channel = await channelRepository.insert(chatroom._id, { name: uniqueName("ch"), forAdmin: false });

    return { owner, chatroom, channel };
}

async function addMessage(channel, sender, text, media) {
    return await require("../repositories/messageRepository").insert(channel._id, {
        senderId: sender._id,
        text: text,
        media: media || [],
    });
}

async function callFetchAllMessages(chatroomId, channelName) {
    const { fetchAllMessages } = require("../controllers/messageUtils");
    const res = fakeResponse();
    await fetchAllMessages({ params: { id: String(chatroomId), name: channelName } }, res);

    return res;
}

test("[mysql] fetchAllMessages risponde 200 con i messaggi del canale, dal più vecchio, con tutti i campi", { skip }, async () => {
    const { owner, chatroom, channel } = await createChatroomWithChannel();
    const first = await addMessage(channel, owner, "primo", ["https://example.com/a.png"]);
    await addMessage(channel, owner, "secondo");
    await addMessage(channel, owner, "terzo");

    const res = await callFetchAllMessages(chatroom._id, channel.name);

    assert.strictEqual(res.statusCode, 200);
    assert.deepStrictEqual(res.body.messages.map((message) => message.text), ["primo", "secondo", "terzo"]);
    assert.strictEqual(String(res.body.messages[0]._id), String(first._id));
    assert.strictEqual(String(res.body.messages[0].sender), String(owner._id));
    assert.strictEqual(String(res.body.messages[0].recipient), String(channel._id));
    assert.strictEqual(res.body.messages[0].toChatroom, true);
    assert.deepStrictEqual(res.body.messages[0].media, ["https://example.com/a.png"]);
    assert.deepStrictEqual(res.body.messages[1].media, []);
});

test("[mysql] fetchAllMessages con un canale senza messaggi risponde 200 con un elenco vuoto", { skip }, async () => {
    const { chatroom, channel } = await createChatroomWithChannel();

    const res = await callFetchAllMessages(chatroom._id, channel.name);

    assert.strictEqual(res.statusCode, 200);
    assert.deepStrictEqual(res.body, { messages: [] });
});

test("[mysql] fetchAllMessages non restituisce i messaggi di un altro canale", { skip }, async () => {
    const { owner, chatroom, channel } = await createChatroomWithChannel();
    const channelRepository = require("../repositories/channelRepository");
    const other = await channelRepository.insert(chatroom._id, { name: uniqueName("altro"), forAdmin: false });
    await addMessage(channel, owner, "mio");
    await addMessage(other, owner, "dell'altro canale");

    const res = await callFetchAllMessages(chatroom._id, channel.name);

    assert.strictEqual(res.statusCode, 200);
    assert.deepStrictEqual(res.body.messages.map((message) => message.text), ["mio"]);
});

test("[mysql] fetchAllMessages con una chatroom che non c'è risponde 404", { skip }, async () => {
    const { channel } = await createChatroomWithChannel();

    const res = await callFetchAllMessages(999999999, channel.name);

    assert.strictEqual(res.statusCode, 404);
});

test("[mysql] fetchAllMessages con un canale che non c'è in quella chatroom risponde 404", { skip }, async () => {
    const { chatroom } = await createChatroomWithChannel();

    const res = await callFetchAllMessages(chatroom._id, uniqueName("nessuno"));

    assert.strictEqual(res.statusCode, 404);
});
