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

async function insertChatroomWithOwner(owner) {
    const [result] = await getMysqlPool().execute(
        "INSERT INTO chatrooms (name, is_public, creator_id, owner_id, created_at, updated_at) VALUES (?, FALSE, ?, ?, NOW(), NOW())",
        [uniqueName("c"), owner._id, owner._id]
    );
    await getMysqlPool().execute(
        "INSERT INTO participations (user_id, chatroom_id, is_admin) VALUES (?, ?, TRUE)",
        [owner._id, result.insertId]
    );

    return result.insertId;
}

async function insertChannel(chatroomId, name, forAdmin = false) {
    const [result] = await getMysqlPool().execute(
        "INSERT INTO channels (chatroom_id, name, for_admin, created_at) VALUES (?, ?, ?, NOW())",
        [chatroomId, name, forAdmin]
    );

    return result.insertId;
}

async function callEditChannel(chatroomId, channelName, body) {
    const { editChannel } = require("../controllers/channelUtils");
    const res = fakeResponse();
    await editChannel({ params: { id: String(chatroomId), name: channelName }, body: body }, res);

    return res;
}

async function withFailingUpdate(run) {
    const channelRepository = require("../repositories/channelRepository");
    const originalUpdate = channelRepository.update;
    const state = { calls: 0 };

    channelRepository.update = async () => {
        state.calls++;
        throw new Error("Guasto di prova sulla modifica");
    };

    try {
        await run(state);
    } finally {
        channelRepository.update = originalUpdate;
    }
}

test("[mysql] editChannel con solo channelName risponde 200, cambia il nome e lascia forAdmin", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);
    await insertChannel(chatroomId, "generale", true);

    const res = await callEditChannel(chatroomId, "generale", { channelName: "novita" });

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.updatedChannel.name, "novita");
    assert.strictEqual(res.body.updatedChannel.forAdmin, true);
});

test("[mysql] editChannel con solo forAdmin false risponde 200, cambia forAdmin a false e lascia il nome", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);
    await insertChannel(chatroomId, "generale", true);

    const res = await callEditChannel(chatroomId, "generale", { forAdmin: false });

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.updatedChannel.forAdmin, false);
    assert.strictEqual(res.body.updatedChannel.name, "generale");
});

test("[mysql] editChannel con channelName e forAdmin false li cambia tutti e due", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);
    await insertChannel(chatroomId, "generale", true);

    const res = await callEditChannel(chatroomId, "generale", { channelName: "novita", forAdmin: false });

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.updatedChannel.name, "novita");
    assert.strictEqual(res.body.updatedChannel.forAdmin, false);
});

test("[mysql] editChannel senza nessun parametro risponde 400", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);
    await insertChannel(chatroomId, "generale", true);

    const res = await callEditChannel(chatroomId, "generale", {});

    assert.strictEqual(res.statusCode, 400);
});

test("[mysql] editChannel con solo un forAdmin non booleano risponde 400 e non cambia niente", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);
    await insertChannel(chatroomId, "generale", true);

    const res = await callEditChannel(chatroomId, "generale", { forAdmin: "abc" });

    assert.strictEqual(res.statusCode, 400);

    const channelRepository = require("../repositories/channelRepository");
    assert.strictEqual((await channelRepository.findByName(chatroomId, "generale")).forAdmin, true);
});

for (const badName of ["", "   ", 123, null]) {
    test(`[mysql] editChannel con channelName ${JSON.stringify(badName)} risponde 400 e non cambia niente`, { skip }, async () => {
        const owner = await insertSampleUser();
        const chatroomId = await insertChatroomWithOwner(owner);
        await insertChannel(chatroomId, "generale", false);

        const res = await callEditChannel(chatroomId, "generale", { channelName: badName, forAdmin: true });

        assert.strictEqual(res.statusCode, 400);

        const channelRepository = require("../repositories/channelRepository");
        assert.strictEqual((await channelRepository.findByName(chatroomId, "generale")).forAdmin, false);
    });
}

test("[mysql] editChannel con il nome di un altro canale della stessa chatroom, anche in maiuscolo, risponde 409 e non cambia niente", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);
    await insertChannel(chatroomId, "annunci");
    await insertChannel(chatroomId, "generale", true);

    const res = await callEditChannel(chatroomId, "generale", { channelName: "ANNUNCI", forAdmin: false });

    assert.strictEqual(res.statusCode, 409);

    const channelRepository = require("../repositories/channelRepository");
    assert.strictEqual((await channelRepository.findByName(chatroomId, "generale")).forAdmin, true);
});

test("[mysql] editChannel con il proprio nome in maiuscolo risponde 200", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);
    await insertChannel(chatroomId, "generale");

    const res = await callEditChannel(chatroomId, "generale", { channelName: "GENERALE" });

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.updatedChannel.name, "GENERALE");
});

test("[mysql] editChannel con il nome di un canale di un'altra chatroom risponde 200", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);
    const otherChatroomId = await insertChatroomWithOwner(owner);
    await insertChannel(otherChatroomId, "annunci");
    await insertChannel(chatroomId, "generale");

    const res = await callEditChannel(chatroomId, "generale", { channelName: "annunci" });

    assert.strictEqual(res.statusCode, 200);
});

test("[mysql] editChannel su un canale chiamato con il punto non modifica un canale che combacerebbe come regex e risponde 404", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);
    await insertChannel(chatroomId, "abc", true);

    const res = await callEditChannel(chatroomId, "a.c", { channelName: "rinominato" });

    assert.strictEqual(res.statusCode, 404);

    const channelRepository = require("../repositories/channelRepository");
    assert.ok(await channelRepository.findByName(chatroomId, "abc"));
    assert.strictEqual(await channelRepository.findByName(chatroomId, "rinominato"), null);
});

test("[mysql] editChannel con un canale che non esiste risponde 404", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);

    const res = await callEditChannel(chatroomId, "nonesiste", { channelName: "x" });

    assert.strictEqual(res.statusCode, 404);
});

test("[mysql] editChannel con una chatroom che non esiste risponde 404", { skip }, async () => {
    const res = await callEditChannel(2000000000, "generale", { channelName: "x" });

    assert.strictEqual(res.statusCode, 404);
});

test("[mysql] editChannel con un id di chatroom non valido risponde 400", { skip }, async () => {
    const res = await callEditChannel("abc", "generale", { channelName: "x" });

    assert.strictEqual(res.statusCode, 400);
});

test("[mysql] editChannel, se la modifica fallisce, risponde 500 e non cambia niente", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);
    await insertChannel(chatroomId, "generale", true);

    await withFailingUpdate(async (state) => {
        const res = await callEditChannel(chatroomId, "generale", { channelName: "novita" });

        assert.strictEqual(res.statusCode, 500);
        assert.strictEqual(state.calls, 1);
    });

    const channelRepository = require("../repositories/channelRepository");
    assert.strictEqual((await channelRepository.findByName(chatroomId, "generale")).forAdmin, true);
});

test("[mysql] editChannel, se il canale sparisce prima della modifica (update risponde null), risponde 404", { skip }, async () => {
    const owner = await insertSampleUser();
    const chatroomId = await insertChatroomWithOwner(owner);
    await insertChannel(chatroomId, "generale");

    const channelRepository = require("../repositories/channelRepository");
    const originalUpdate = channelRepository.update;
    const state = { calls: 0 };
    channelRepository.update = async () => {
        state.calls++;
        return null;
    };

    try {
        const res = await callEditChannel(chatroomId, "generale", { channelName: "novita" });

        assert.strictEqual(res.statusCode, 404);
        assert.strictEqual(state.calls, 1);
    } finally {
        channelRepository.update = originalUpdate;
    }
});
