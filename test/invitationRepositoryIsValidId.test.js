const { test } = require("node:test");
const assert = require("node:assert");

function loadFresh(store) {
    process.env.INVITATION_STORE = store;
    const resolvedPath = require.resolve("../repositories/invitationRepository");
    delete require.cache[resolvedPath];
    return require(resolvedPath);
}

const ids = {
    mongo: { valid: ["507f1f77bcf86cd799439011"], invalid: ["12", "abc", "", "-5", "0", null, undefined] },
    mysql: { valid: ["12", 12], invalid: ["abc", "", "-5", "0", "1.5", "507f1f77bcf86cd799439011", null, undefined] },
};

for (const store of ["mongo", "mysql"]) {
    test(`[${store}] isValidId accetta gli id del suo database`, () => {
        const invitationRepository = loadFresh(store);

        for (const id of ids[store].valid) {
            assert.strictEqual(invitationRepository.isValidId(id), true, "id: " + JSON.stringify(id));
        }
    });

    test(`[${store}] isValidId rifiuta gli id che non sono del suo database`, () => {
        const invitationRepository = loadFresh(store);

        for (const id of ids[store].invalid) {
            assert.strictEqual(invitationRepository.isValidId(id), false, "id: " + JSON.stringify(id));
        }
    });
}
