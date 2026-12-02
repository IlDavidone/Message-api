const { test } = require("../support/httpTest");
const assert = require("node:assert");

const BASE_URL = "http://localhost:3000/api/v1";

async function registerUser() {
    const username = Date.now().toString() + "_" + Math.random().toString(36).slice(2);

    const registrationTestBody = {
        username: username,
        email: username + "@mail.com",
        password: (Date.now() * (Math.random() * 100)).toString(),
    };

    const registrationResponse = await fetch(`${BASE_URL}/authentication/register`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
        },
        body: JSON.stringify(registrationTestBody),
    });

    const user = await registrationResponse.json();

    const rawCookie = registrationResponse.headers.getSetCookie()[0];
    const cookie = rawCookie.split(";")[0];

    return { user, cookie };
}

async function registerUsers(count) {
    const users = [];
    const usersCookies = [];

    for (let i = 0; i < count; i++) {
        const { user, cookie } = await registerUser();
        users.push(user);
        usersCookies.push(cookie);
    }

    return { users, usersCookies };
}

test("Leggere i messaggi di una chatroom con un id che non è valido restituisce 400", async () => {
    const { cookie } = await registerUser();

    const fetchResponse = await fetch(`${BASE_URL}/message/fetch/abc/generale`, {
        method: "GET",
        headers: { Cookie: cookie },
    });

    const fetchBody = await fetchResponse.json();
    console.log(fetchResponse.status, fetchBody);
    assert.strictEqual(fetchResponse.status, 400);
});

test("Leggere i messaggi di una chatroom che non esiste restituisce 404", async () => {
    const { cookie } = await registerUser();

    const fetchResponse = await fetch(`${BASE_URL}/message/fetch/64b64b64b64b64b64b64b64b/generale`, {
        method: "GET",
        headers: { Cookie: cookie },
    });

    const fetchBody = await fetchResponse.json();
    console.log(fetchResponse.status, fetchBody);
    assert.strictEqual(fetchResponse.status, 404);
});
