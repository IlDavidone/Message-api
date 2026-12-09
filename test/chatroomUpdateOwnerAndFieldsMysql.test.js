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

async function addPartecipant(chatroomId, user) {
    await getMysqlPool().execute(
        "INSERT INTO participations (user_id, chatroom_id, is_admin) VALUES (?, ?, FALSE)",
        [user._id, chatroomId]
    );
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

async function assertUnchanged(chatroom, owner) {
    const chatroomRepository = require("../repositories/chatroomRepository");
    const stored = await chatroomRepository.findById(chatroom._id);

    assert.strictEqual(stored.name, chatroom.name);
    assert.strictEqual(stored.isPublic, true);
    assert.strictEqual(stored.image, startImage);
    assert.strictEqual(String(stored.owner), String(owner._id));
}

test("[mysql] updateChatroom con owner e name risponde 200, cambia nome e proprietario, rende admin il nuovo, lascia admin il vecchio e non tocca isPublic e image", { skip }, async () => {
    const owner = await insertSampleUser();
    const newOwner = await insertSampleUser();
    const chatroom = await createPublicChatroomWithImage(owner);
    await addPartecipant(chatroom._id, newOwner);
    const newName = uniqueName("n");

    const res = await callUpdateChatroom(chatroom._id, { owner: newOwner.username, name: newName }, owner);

    assert.strictEqual(res.statusCode, 200);

    const chatroomRepository = require("../repositories/chatroomRepository");
    const stored = await chatroomRepository.findById(chatroom._id);
    assert.strictEqual(stored.name, newName);
    assert.strictEqual(String(stored.owner), String(newOwner._id));
    assert.strictEqual(stored.isPublic, true);
    assert.strictEqual(stored.image, startImage);
    assert.strictEqual(await chatroomRepository.isAdmin(chatroom._id, newOwner._id), true);
    assert.strictEqual(await chatroomRepository.isAdmin(chatroom._id, owner._id), true);
});

test("[mysql] updateChatroom con owner e isPublic false risponde 200 e cambia tutti e due, lasciando nome e image", { skip }, async () => {
    const owner = await insertSampleUser();
    const newOwner = await insertSampleUser();
    const chatroom = await createPublicChatroomWithImage(owner);
    await addPartecipant(chatroom._id, newOwner);

    const res = await callUpdateChatroom(chatroom._id, { owner: newOwner.username, isPublic: false }, owner);

    assert.strictEqual(res.statusCode, 200);

    const chatroomRepository = require("../repositories/chatroomRepository");
    const stored = await chatroomRepository.findById(chatroom._id);
    assert.strictEqual(String(stored.owner), String(newOwner._id));
    assert.strictEqual(stored.isPublic, false);
    assert.strictEqual(stored.name, chatroom.name);
    assert.strictEqual(stored.image, startImage);
});

test("[mysql] updateChatroom con owner e una image valida chiama l'upload una volta, salva l'indirizzo e cambia il proprietario", { skip }, async () => {
    const owner = await insertSampleUser();
    const newOwner = await insertSampleUser();
    const chatroom = await createPublicChatroomWithImage(owner);
    await addPartecipant(chatroom._id, newOwner);

    await withFakeUpload(async (calls) => {
        const res = await callUpdateChatroom(chatroom._id, { owner: newOwner.username, image: "https://example.com/new.png" }, owner);

        assert.strictEqual(res.statusCode, 200);
        assert.deepStrictEqual(calls, ["https://example.com/new.png"]);
    });

    const chatroomRepository = require("../repositories/chatroomRepository");
    const stored = await chatroomRepository.findById(chatroom._id);
    assert.strictEqual(stored.image, "https://example.com/uploaded.png");
    assert.strictEqual(String(stored.owner), String(newOwner._id));
    assert.strictEqual(stored.name, chatroom.name);
});

test("[mysql] updateChatroom con owner che non è partecipante risponde 400, non cambia niente e non chiama l'upload", { skip }, async () => {
    const owner = await insertSampleUser();
    const stranger = await insertSampleUser();
    const chatroom = await createPublicChatroomWithImage(owner);

    await withFakeUpload(async (calls) => {
        const res = await callUpdateChatroom(
            chatroom._id,
            { owner: stranger.username, name: uniqueName("n"), image: "https://example.com/new.png" },
            owner
        );

        assert.strictEqual(res.statusCode, 400);
        assert.strictEqual(calls.length, 0);
    });

    await assertUnchanged(chatroom, owner);
});

test("[mysql] updateChatroom con owner che non esiste risponde 404 e non cambia niente", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroom = await createPublicChatroomWithImage(owner);

    const res = await callUpdateChatroom(chatroom._id, { owner: uniqueName("nessuno"), name: uniqueName("n") }, owner);

    assert.strictEqual(res.statusCode, 404);
    await assertUnchanged(chatroom, owner);
});

test("[mysql] updateChatroom con owner e il nome di un'altra chatroom risponde 409 e il proprietario non cambia", { skip }, async () => {
    const owner = await insertSampleUser();
    const newOwner = await insertSampleUser();
    const other = await createPublicChatroomWithImage(owner);
    const chatroom = await createPublicChatroomWithImage(owner);
    await addPartecipant(chatroom._id, newOwner);

    const res = await callUpdateChatroom(chatroom._id, { owner: newOwner.username, name: other.name.toUpperCase() }, owner);

    assert.strictEqual(res.statusCode, 409);
    await assertUnchanged(chatroom, owner);

    const chatroomRepository = require("../repositories/chatroomRepository");
    assert.strictEqual(await chatroomRepository.isAdmin(chatroom._id, newOwner._id), false);
});

test("[mysql] updateChatroom con owner e isPublic non booleano risponde 400 e il proprietario non cambia", { skip }, async () => {
    const owner = await insertSampleUser();
    const newOwner = await insertSampleUser();
    const chatroom = await createPublicChatroomWithImage(owner);
    await addPartecipant(chatroom._id, newOwner);

    const res = await callUpdateChatroom(chatroom._id, { owner: newOwner.username, isPublic: "abc" }, owner);

    assert.strictEqual(res.statusCode, 400);
    await assertUnchanged(chatroom, owner);
});

test("[mysql] updateChatroom con owner e una image non valida risponde 400 e non cambia niente", { skip }, async () => {
    const owner = await insertSampleUser();
    const newOwner = await insertSampleUser();
    const chatroom = await createPublicChatroomWithImage(owner);
    await addPartecipant(chatroom._id, newOwner);

    await withFakeUpload(async (calls) => {
        const res = await callUpdateChatroom(
            chatroom._id,
            { owner: newOwner.username, name: uniqueName("n"), image: "/etc/passwd" },
            owner
        );

        assert.strictEqual(res.statusCode, 400);
        assert.strictEqual(calls.length, 0);
    });

    await assertUnchanged(chatroom, owner);
});

test("[mysql] updateChatroom con owner e name risponde 403 a chi è admin ma non proprietario e non cambia niente", { skip }, async () => {
    const owner = await insertSampleUser();
    const admin = await insertSampleUser();
    const chatroom = await createPublicChatroomWithImage(owner);
    await addPartecipant(chatroom._id, admin);
    await getMysqlPool().execute(
        "UPDATE participations SET is_admin = TRUE WHERE user_id = ? AND chatroom_id = ?",
        [admin._id, chatroom._id]
    );

    const res = await callUpdateChatroom(chatroom._id, { owner: admin.username, name: uniqueName("n") }, admin);

    assert.strictEqual(res.statusCode, 403);
    await assertUnchanged(chatroom, owner);
});

for (const notString of [5, { username: "x" }, ["x"]]) {
    test(`[mysql] updateChatroom con owner ${JSON.stringify(notString)} (non una stringa) e name risponde 400 e non cambia niente`, { skip }, async () => {
        const owner = await insertSampleUser();
        const chatroom = await createPublicChatroomWithImage(owner);

        const res = await callUpdateChatroom(chatroom._id, { owner: notString, name: uniqueName("n") }, owner);

        assert.strictEqual(res.statusCode, 400);
        await assertUnchanged(chatroom, owner);
    });
}

test("[mysql] updateChatroom con owner e name: se la scrittura di nome e campi risponde che il nome è preso (409), il proprietario non cambia", { skip }, async () => {
    const owner = await insertSampleUser();
    const newOwner = await insertSampleUser();
    const chatroom = await createPublicChatroomWithImage(owner);
    await addPartecipant(chatroom._id, newOwner);

    const chatroomRepository = require("../repositories/chatroomRepository");
    const originalUpdate = chatroomRepository.update;

    chatroomRepository.update = async () => {
        const error = new Error("A chatroom with this name already exists");
        error.code = "DUPLICATE_CHATROOM";
        throw error;
    };

    try {
        const res = await callUpdateChatroom(chatroom._id, { owner: newOwner.username, name: uniqueName("n") }, owner);

        assert.strictEqual(res.statusCode, 409);
    } finally {
        chatroomRepository.update = originalUpdate;
    }

    await assertUnchanged(chatroom, owner);
    assert.strictEqual(await chatroomRepository.isAdmin(chatroom._id, newOwner._id), false);
});
