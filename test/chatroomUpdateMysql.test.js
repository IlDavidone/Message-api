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

const startImage = "https://example.com/start.png";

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

async function createPublicChatroomWithImage(owner) {
    const chatroomRepository = require("../repositories/chatroomRepository");
    const chatroom = await chatroomRepository.create(owner, uniqueName("c"));

    await getMysqlPool().execute(
        "UPDATE chatrooms SET is_public = TRUE, image = ? WHERE id = ?",
        [startImage, chatroom._id]
    );

    return chatroom;
}

async function callUpdateChatroom(chatroomId, body, requester) {
    const { updateChatroom } = require("../controllers/chatroomUtils");
    const res = fakeResponse();
    await updateChatroom({ params: { id: String(chatroomId) }, body: body, user: { _id: requester._id } }, res);

    return res;
}

async function withFakeUpload(run) {
    const cloudinary = require("../config/images/cloudinary");
    const originalUpload = cloudinary.uploader.upload;
    const calls = [];

    cloudinary.uploader.upload = async (source) => {
        calls.push(source);
        return { secure_url: "https://example.com/uploaded.png" };
    };

    try {
        await run(calls);
    } finally {
        cloudinary.uploader.upload = originalUpload;
    }
}

test("[mysql] updateChatroom con solo isPublic risponde 200, cambia isPublic e lascia name e image", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroom = await createPublicChatroomWithImage(owner);

    const res = await callUpdateChatroom(chatroom._id, { isPublic: false }, owner);

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.isPublic, false);
    assert.strictEqual(res.body.name, chatroom.name);
    assert.strictEqual(res.body.image, startImage);
});

test("[mysql] updateChatroom con solo name risponde 200, cambia il nome e lascia isPublic e image", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroom = await createPublicChatroomWithImage(owner);
    const newName = uniqueName("n");

    const res = await callUpdateChatroom(chatroom._id, { name: newName }, owner);

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.name, newName);
    assert.strictEqual(res.body.isPublic, true);
    assert.strictEqual(res.body.image, startImage);
});

test("[mysql] updateChatroom con il nome che la chatroom ha già risponde 200", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroom = await createPublicChatroomWithImage(owner);

    const res = await callUpdateChatroom(chatroom._id, { name: chatroom.name, isPublic: false }, owner);

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.isPublic, false);
});

test("[mysql] updateChatroom con il nome di un'altra chatroom, anche in maiuscolo, risponde 409, non cambia niente e non chiama l'upload", { skip }, async () => {
    const owner = await insertSampleUser();
    const other = await createPublicChatroomWithImage(owner);
    const chatroom = await createPublicChatroomWithImage(owner);

    await withFakeUpload(async (calls) => {
        const res = await callUpdateChatroom(
            chatroom._id,
            { name: other.name.toUpperCase(), isPublic: false, image: "https://example.com/new.png" },
            owner
        );

        assert.strictEqual(res.statusCode, 409);
        assert.strictEqual(calls.length, 0);
    });

    const chatroomRepository = require("../repositories/chatroomRepository");
    const stored = await chatroomRepository.findById(chatroom._id);
    assert.strictEqual(stored.name, chatroom.name);
    assert.strictEqual(stored.isPublic, true);
    assert.strictEqual(stored.image, startImage);
});

test("[mysql] updateChatroom con una image valida chiama l'upload una volta e salva l'indirizzo restituito", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroom = await createPublicChatroomWithImage(owner);

    await withFakeUpload(async (calls) => {
        const res = await callUpdateChatroom(chatroom._id, { image: "https://example.com/new.png" }, owner);

        assert.strictEqual(res.statusCode, 200);
        assert.deepStrictEqual(calls, ["https://example.com/new.png"]);
        assert.strictEqual(res.body.image, "https://example.com/uploaded.png");
        assert.strictEqual(res.body.isPublic, true);
    });
});

test("[mysql] updateChatroom con una image non valida risponde 400 e non cambia niente", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroom = await createPublicChatroomWithImage(owner);

    await withFakeUpload(async (calls) => {
        const res = await callUpdateChatroom(chatroom._id, { isPublic: false, image: "/etc/passwd" }, owner);

        assert.strictEqual(res.statusCode, 400);
        assert.strictEqual(calls.length, 0);
    });

    const chatroomRepository = require("../repositories/chatroomRepository");
    const stored = await chatroomRepository.findById(chatroom._id);
    assert.strictEqual(stored.isPublic, true);
    assert.strictEqual(stored.image, startImage);
});

for (const notBoolean of ["abc", "false", 0, null]) {
    test(`[mysql] updateChatroom con isPublic ${JSON.stringify(notBoolean)} risponde 400 e non cambia niente`, { skip }, async () => {
        const owner = await insertSampleUser();
        const chatroom = await createPublicChatroomWithImage(owner);

        const res = await callUpdateChatroom(chatroom._id, { name: uniqueName("n"), isPublic: notBoolean }, owner);

        assert.strictEqual(res.statusCode, 400);

        const chatroomRepository = require("../repositories/chatroomRepository");
        const stored = await chatroomRepository.findById(chatroom._id);
        assert.strictEqual(stored.name, chatroom.name);
        assert.strictEqual(stored.isPublic, true);
        assert.strictEqual(stored.image, startImage);
    });
}

test("[mysql] updateChatroom con isPublic non booleano e una image valida risponde 400 e non chiama l'upload", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroom = await createPublicChatroomWithImage(owner);

    await withFakeUpload(async (calls) => {
        const res = await callUpdateChatroom(chatroom._id, { isPublic: "abc", image: "https://example.com/new.png" }, owner);

        assert.strictEqual(res.statusCode, 400);
        assert.strictEqual(calls.length, 0);
    });

    const chatroomRepository = require("../repositories/chatroomRepository");
    const stored = await chatroomRepository.findById(chatroom._id);
    assert.strictEqual(stored.image, startImage);
});

for (const badName of ["", "   ", 123, null]) {
    test(`[mysql] updateChatroom con name ${JSON.stringify(badName)} risponde 400 e non cambia niente`, { skip }, async () => {
        const owner = await insertSampleUser();
        const chatroom = await createPublicChatroomWithImage(owner);

        const res = await callUpdateChatroom(chatroom._id, { name: badName, isPublic: false }, owner);

        assert.strictEqual(res.statusCode, 400);

        const chatroomRepository = require("../repositories/chatroomRepository");
        const stored = await chatroomRepository.findById(chatroom._id);
        assert.strictEqual(stored.name, chatroom.name);
        assert.strictEqual(stored.isPublic, true);
    });
}

test("[mysql] updateChatroom risponde 403 a chi non è il proprietario, anche se è admin, e non cambia niente", { skip }, async () => {
    const owner = await insertSampleUser();
    const admin = await insertSampleUser();
    const chatroom = await createPublicChatroomWithImage(owner);
    await getMysqlPool().execute(
        "INSERT INTO participations (user_id, chatroom_id, is_admin) VALUES (?, ?, TRUE)",
        [admin._id, chatroom._id]
    );

    const res = await callUpdateChatroom(chatroom._id, { isPublic: false }, admin);

    assert.strictEqual(res.statusCode, 403);

    const chatroomRepository = require("../repositories/chatroomRepository");
    assert.strictEqual((await chatroomRepository.findById(chatroom._id)).isPublic, true);
});

test("[mysql] updateChatroom con una chatroom che non esiste risponde 404", { skip }, async () => {
    const owner = await insertSampleUser();

    const res = await callUpdateChatroom(2000000000, { isPublic: false }, owner);

    assert.strictEqual(res.statusCode, 404);
});

test("[mysql] updateChatroom con un id non valido risponde 400", { skip }, async () => {
    const owner = await insertSampleUser();

    const res = await callUpdateChatroom("abc", { isPublic: false }, owner);

    assert.strictEqual(res.statusCode, 400);
});
