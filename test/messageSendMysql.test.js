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

async function withFakeUpload(run) {
    const cloudinary = require("../config/images/cloudinary");
    const originalUpload = cloudinary.uploader.upload;
    const calls = [];

    cloudinary.uploader.upload = async (source) => {
        calls.push(source);
        return { secure_url: "https://example.com/uploaded-" + calls.length + ".png" };
    };

    try {
        await run(calls);
    } finally {
        cloudinary.uploader.upload = originalUpload;
    }
}

async function callSendMessages(chatroomId, channelName, body, sender) {
    const { sendMessages } = require("../controllers/messageUtils");
    const res = fakeResponse();
    await sendMessages(
        { params: { id: String(chatroomId), name: channelName }, body: body, user: { _id: sender._id } },
        res
    );

    return res;
}

async function storedMessages(channel) {
    return await require("../repositories/messageRepository").findByChannelId(channel._id);
}

test("[mysql] sendMessages con solo testo risponde 201 e il messaggio è scritto nel canale", { skip }, async () => {
    const { owner, chatroom, channel } = await createChatroomWithChannel();

    const res = await callSendMessages(chatroom._id, channel.name, { text: "ciao" }, owner);

    assert.strictEqual(res.statusCode, 201);
    assert.strictEqual(res.body.messageInsertion.text, "ciao");
    assert.strictEqual(String(res.body.messageInsertion.sender), String(owner._id));
    assert.strictEqual(String(res.body.messageInsertion.recipient), String(channel._id));
    assert.strictEqual(res.body.messageInsertion.toChatroom, true);
    assert.deepStrictEqual(res.body.messageInsertion.media, []);

    const stored = await storedMessages(channel);
    assert.strictEqual(stored.length, 1);
    assert.strictEqual(String(stored[0]._id), String(res.body.messageInsertion._id));
});

test("[mysql] sendMessages con due media li carica in ordine e li scrive nel messaggio", { skip }, async () => {
    const { owner, chatroom, channel } = await createChatroomWithChannel();

    await withFakeUpload(async (calls) => {
        const res = await callSendMessages(
            chatroom._id,
            channel.name,
            { media: ["https://example.com/a.png", "https://example.com/b.png"] },
            owner
        );

        assert.strictEqual(res.statusCode, 201);
        assert.deepStrictEqual(calls, ["https://example.com/a.png", "https://example.com/b.png"]);
        assert.deepStrictEqual(res.body.messageInsertion.media, [
            "https://example.com/uploaded-1.png",
            "https://example.com/uploaded-2.png",
        ]);

        const stored = await storedMessages(channel);
        assert.strictEqual(stored.length, 1);
        assert.deepStrictEqual(stored[0].media, [
            "https://example.com/uploaded-1.png",
            "https://example.com/uploaded-2.png",
        ]);
    });
});

test("[mysql] sendMessages senza testo né media risponde 400 e non scrive niente", { skip }, async () => {
    const { owner, chatroom, channel } = await createChatroomWithChannel();

    const res = await callSendMessages(chatroom._id, channel.name, {}, owner);

    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual((await storedMessages(channel)).length, 0);
});

test("[mysql] sendMessages con una chatroom che non c'è risponde 404, non carica e non scrive", { skip }, async () => {
    const { owner, channel } = await createChatroomWithChannel();

    await withFakeUpload(async (calls) => {
        const res = await callSendMessages(999999999, channel.name, { media: ["https://example.com/a.png"] }, owner);

        assert.strictEqual(res.statusCode, 404);
        assert.strictEqual(calls.length, 0);
        assert.strictEqual((await storedMessages(channel)).length, 0);
    });
});

test("[mysql] sendMessages con un canale che non c'è in quella chatroom risponde 404, non carica e non scrive", { skip }, async () => {
    const { owner, chatroom, channel } = await createChatroomWithChannel();

    await withFakeUpload(async (calls) => {
        const res = await callSendMessages(chatroom._id, uniqueName("nessuno"), { media: ["https://example.com/a.png"] }, owner);

        assert.strictEqual(res.statusCode, 404);
        assert.strictEqual(calls.length, 0);
        assert.strictEqual((await storedMessages(channel)).length, 0);
    });
});

test("[mysql] sendMessages con un media non valido risponde 400, non carica e non scrive", { skip }, async () => {
    const { owner, chatroom, channel } = await createChatroomWithChannel();

    await withFakeUpload(async (calls) => {
        const res = await callSendMessages(chatroom._id, channel.name, { media: ["/etc/passwd"] }, owner);

        assert.strictEqual(res.statusCode, 400);
        assert.strictEqual(calls.length, 0);
        assert.strictEqual((await storedMessages(channel)).length, 0);
    });
});

test("[mysql] sendMessages con un media valido e uno non valido risponde 400 e non carica niente", { skip }, async () => {
    const { owner, chatroom, channel } = await createChatroomWithChannel();

    await withFakeUpload(async (calls) => {
        const res = await callSendMessages(
            chatroom._id,
            channel.name,
            { media: ["https://example.com/a.png", "/etc/passwd"] },
            owner
        );

        assert.strictEqual(res.statusCode, 400);
        assert.strictEqual(calls.length, 0);
        assert.strictEqual((await storedMessages(channel)).length, 0);
    });
});

test("[mysql] sendMessages se la scrittura fallisce dopo il caricamento risponde 500 e non scrive niente", { skip }, async () => {
    const { owner, chatroom, channel } = await createChatroomWithChannel();
    const messageRepository = require("../repositories/messageRepository");
    const originalInsert = messageRepository.insert;

    messageRepository.insert = async () => {
        throw new Error("scrittura fallita di proposito");
    };

    try {
        await withFakeUpload(async (calls) => {
            const res = await callSendMessages(chatroom._id, channel.name, { media: ["https://example.com/a.png"] }, owner);

            assert.strictEqual(res.statusCode, 500);
            assert.strictEqual(calls.length, 1);
        });
    } finally {
        messageRepository.insert = originalInsert;
    }

    assert.strictEqual((await storedMessages(channel)).length, 0);
});
