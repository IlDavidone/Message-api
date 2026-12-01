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

function loadRepository(store) {
    process.env.USER_STORE = store;
    const modulePath = require.resolve("../repositories/userRepository");
    delete require.cache[modulePath];
    return require(modulePath);
}

function missingConfiguration(store) {
    const missing = requiredVariables[store].filter((name) => !process.env[name]);
    return missing.length > 0 ? "Configurazione mancante: " + missing.join(", ") : false;
}

const mongoSkip = missingConfiguration("mongo");
if (!mongoSkip) {
    mongoose.connect(process.env.DB_ACCESS_STRING);
}

const repositories = [];

after(async () => {
    for (const repository of repositories) {
        await repository.close();
    }
    await mongoose.disconnect();
});

for (const store of ["mongo", "mysql"]) {
    const skip = missingConfiguration(store);
    const repository = skip ? null : loadRepository(store);
    if (repository) {
        repositories.push(repository);
    }

    test(`[${store}] findByUsername restituisce l'utente con quello username`, { skip }, async () => {
        const username = "u" + Date.now().toString() + "_" + Math.random().toString(36).slice(2);

        const insertedUser = await repository.insertUser({
            username: username,
            email: username + "@mail.com",
            passwordSalt: "salt",
            passwordHash: "hash",
        });

        const foundUser = await repository.findByUsername(username);
        console.log(foundUser);

        assert.ok(foundUser);
        assert.strictEqual(String(foundUser._id), String(insertedUser._id));
        assert.strictEqual(foundUser.username, username);
    });

    test(`[${store}] findByUsername non distingue le maiuscole`, { skip }, async () => {
        const username = "u" + Date.now().toString() + "_" + Math.random().toString(36).slice(2);

        await repository.insertUser({
            username: username,
            email: username + "@mail.com",
            passwordSalt: "salt",
            passwordHash: "hash",
        });

        const foundUser = await repository.findByUsername(username.toUpperCase());
        console.log(foundUser);

        assert.ok(foundUser);
        assert.strictEqual(foundUser.username, username);
    });

    test(`[${store}] findByUsername con uno username parziale restituisce null`, { skip }, async () => {
        const username = "u" + Date.now().toString() + "_" + Math.random().toString(36).slice(2);

        await repository.insertUser({
            username: username,
            email: username + "@mail.com",
            passwordSalt: "salt",
            passwordHash: "hash",
        });

        const foundUser = await repository.findByUsername(username.slice(0, -1));
        console.log(foundUser);

        assert.strictEqual(foundUser, null);
    });

    test(`[${store}] findByUsername restituisce null per uno username che non esiste`, { skip }, async () => {
        const foundUser = await repository.findByUsername("inesistente_" + Date.now().toString());
        console.log(foundUser);

        assert.strictEqual(foundUser, null);
    });
}
