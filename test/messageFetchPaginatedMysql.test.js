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

async function callFetchPaginatedMessages(chatroomId, channelName, query) {
    const { fetchPaginatedMessages } = require("../controllers/messageUtils");
    const res = fakeResponse();
    await fetchPaginatedMessages({ params: { id: String(chatroomId), name: channelName }, query: query }, res);

    return res;
}

async function channelWithMessages(count) {
    const { owner, chatroom, channel } = await createChatroomWithChannel();

    for (let number = 1; number <= count; number++) {
        await addMessage(channel, owner, "m" + number);
    }

    return { owner, chatroom, channel };
}

const texts = (res) => res.body.messages.map((message) => message.text);

test("[mysql] fetchPaginatedMessages con 7 messaggi, page 2 e limit 3 dà m4, m3, m2, totalPages 3 e currentPage numero", { skip }, async () => {
    const { chatroom, channel } = await channelWithMessages(7);

    const res = await callFetchPaginatedMessages(chatroom._id, channel.name, { page: "2", limit: "3" });

    assert.strictEqual(res.statusCode, 200);
    assert.deepStrictEqual(texts(res), ["m4", "m3", "m2"]);
    assert.strictEqual(res.body.totalPages, 3);
    assert.strictEqual(res.body.currentPage, 2);
    assert.strictEqual(typeof res.body.currentPage, "number");
});

test("[mysql] fetchPaginatedMessages senza page e limit usa page 1 e limit 10", { skip }, async () => {
    const { chatroom, channel } = await channelWithMessages(12);

    const res = await callFetchPaginatedMessages(chatroom._id, channel.name, {});

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.messages.length, 10);
    assert.strictEqual(res.body.messages[0].text, "m12");
    assert.strictEqual(res.body.totalPages, 2);
    assert.strictEqual(res.body.currentPage, 1);
});

test("[mysql] fetchPaginatedMessages con una pagina oltre i dati risponde 200 con un elenco vuoto e il totale giusto", { skip }, async () => {
    const { chatroom, channel } = await channelWithMessages(7);

    const res = await callFetchPaginatedMessages(chatroom._id, channel.name, { page: "5", limit: "3" });

    assert.strictEqual(res.statusCode, 200);
    assert.deepStrictEqual(res.body.messages, []);
    assert.strictEqual(res.body.totalPages, 3);
    assert.strictEqual(res.body.currentPage, 5);
});

test("[mysql] fetchPaginatedMessages con un canale senza messaggi risponde 200 con un elenco vuoto e totalPages 0", { skip }, async () => {
    const { chatroom, channel } = await channelWithMessages(0);

    const res = await callFetchPaginatedMessages(chatroom._id, channel.name, { page: "1", limit: "10" });

    assert.strictEqual(res.statusCode, 200);
    assert.deepStrictEqual(res.body.messages, []);
    assert.strictEqual(res.body.totalPages, 0);
});

test("[mysql] fetchPaginatedMessages con limit 100 risponde 200", { skip }, async () => {
    const { chatroom, channel } = await channelWithMessages(2);

    const res = await callFetchPaginatedMessages(chatroom._id, channel.name, { page: "1", limit: "100" });

    assert.strictEqual(res.statusCode, 200);
    assert.deepStrictEqual(texts(res), ["m2", "m1"]);
});

test("[mysql] fetchPaginatedMessages non mescola i messaggi di un altro canale", { skip }, async () => {
    const { owner, chatroom, channel } = await channelWithMessages(2);
    const channelRepository = require("../repositories/channelRepository");
    const other = await channelRepository.insert(chatroom._id, { name: uniqueName("altro"), forAdmin: false });
    await addMessage(other, owner, "dell'altro canale");

    const res = await callFetchPaginatedMessages(chatroom._id, channel.name, { page: "1", limit: "10" });

    assert.deepStrictEqual(texts(res), ["m2", "m1"]);
    assert.strictEqual(res.body.totalPages, 1);
});

for (const [name, query] of [
    ["page non numerica", { page: "abc", limit: "3" }],
    ["page 0", { page: "0", limit: "3" }],
    ["page negativa", { page: "-1", limit: "3" }],
    ["page decimale", { page: "1.5", limit: "3" }],
    ["page vuota", { page: "", limit: "3" }],
    ["limit non numerico", { page: "1", limit: "abc" }],
    ["limit 0", { page: "1", limit: "0" }],
    ["limit negativo", { page: "1", limit: "-5" }],
    ["limit decimale", { page: "1", limit: "2.5" }],
    ["limit sopra 100", { page: "1", limit: "101" }],
]) {
    test(`[mysql] fetchPaginatedMessages con ${name} risponde 400`, { skip }, async () => {
        const { chatroom, channel } = await channelWithMessages(3);

        const res = await callFetchPaginatedMessages(chatroom._id, channel.name, query);

        assert.strictEqual(res.statusCode, 400);
    });
}

test("[mysql] fetchPaginatedMessages con una chatroom che non c'è risponde 404", { skip }, async () => {
    const { channel } = await channelWithMessages(1);

    const res = await callFetchPaginatedMessages(999999999, channel.name, { page: "1", limit: "10" });

    assert.strictEqual(res.statusCode, 404);
});

test("[mysql] fetchPaginatedMessages con un canale che non c'è in quella chatroom risponde 404", { skip }, async () => {
    const { chatroom } = await channelWithMessages(1);

    const res = await callFetchPaginatedMessages(chatroom._id, uniqueName("nessuno"), { page: "1", limit: "10" });

    assert.strictEqual(res.statusCode, 404);
});
