const { describe, it, before, after } = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const fs = require("node:fs");

const envPath = path.join(__dirname, "..", ".env");
if (fs.existsSync(envPath)) {
    process.loadEnvFile(envPath);
}

const { generatePassword, validPassword } = require("../controllers/passwordUtils");
const { planUsers } = require("../scripts/import/users");
const { writeUsers } = require("../scripts/import/writer");

// Verifica (non è un test rosso: il codice c'è già) che un utente nel formato di Mongo, passato da planUsers e
// writeUsers, possa fare il login con la repository MySQL. Scrive UN utente inventato in un database di test e lo cancella.

const requiredVariables = ["DB_HOST", "DB_PORT", "DB_USER", "DB_PASSWORD", "DB_NAME"];

function skipReason() {
    const missing = requiredVariables.filter((name) => !process.env[name]);
    if (missing.length > 0) return "Configurazione mancante: " + missing.join(", ");
    // Questo test scrive: si fida solo di un database il cui nome finisce per _test.
    if (!process.env.DB_NAME.endsWith("_test")) return "DB_NAME non è un database di test: " + process.env.DB_NAME;
    return false;
}

const skip = skipReason();

// Dati inventati, unici a ogni lancio.
const unique = Date.now().toString(36) + process.pid.toString(36);
const USERNAME = "imp_" + unique;
const EMAIL = USERNAME + "@prova.test";
const PASSWORD = "password-inventata-" + unique;

describe("login di un utente importato da Mongo (MySQL)", { skip }, () => {
    let connection;
    let userRepository;
    let found;

    before(async () => {
        // 1. Un utente nel formato di Mongo, con salt e hash generati dalla stessa funzione che usa l'app.
        const { salt, hash } = generatePassword(PASSWORD);
        const mongoUser = {
            _id: "000000000000000000000001",
            username: USERNAME,
            email: EMAIL,
            passwordSalt: salt,
            passwordHash: hash,
            admin: false,
            verification: true,
            creationDate: new Date("2026-01-01T10:00:00Z"),
        };

        // 2. Passa da planUsers e writeUsers, come nell'importazione.
        const { toImport } = planUsers([mongoUser]);
        assert.strictEqual(toImport.length, 1, "planUsers deve tenere l'utente");

        connection = await require("mysql2/promise").createConnection({
            host: process.env.DB_HOST,
            port: process.env.DB_PORT,
            user: process.env.DB_USER,
            password: process.env.DB_PASSWORD,
            database: process.env.DB_NAME,
        });
        await writeUsers(connection, toImport);

        // 3. La repository di MySQL (stesso caricamento degli altri test).
        process.env.DATA_STORE = "mysql";
        const modulePath = require.resolve("../repositories/userRepository");
        delete require.cache[modulePath];
        userRepository = require(modulePath);
        found = await userRepository.findByEmail(EMAIL);
    });

    after(async () => {
        // Cancella solo l'utente creato da questo test.
        if (connection) {
            await connection.execute("DELETE FROM users WHERE email = ?", [EMAIL]);
            await connection.end();
        }
        if (userRepository) await userRepository.close();
    });

    it("trova l'utente importato per email", () => {
        assert.ok(found, "l'utente deve esserci");
        assert.strictEqual(found.username, USERNAME);
    });

    // --- Da scrivere da te: le due verifiche sulla password (vedi il messaggio in chat) ---

    it("accetta la password giusta", () => {
        assert.strictEqual(validPassword(PASSWORD, found.passwordHash, found.passwordSalt), true);
    });

    it("rifiuta una password sbagliata", () => {
        assert.strictEqual(validPassword(unique, found.passwordHash, found.passwordSalt), false);
    });
});
