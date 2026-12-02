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

test("Creare un canale con un nome già usato nella stessa chatroom restituisce 409", async () => {
    const { user: owner, cookie: ownerCookie } = await registerUser();

    const createChatroomResponse = await fetch(`${BASE_URL}/chatroom/create/${owner.username}`, {
        method: "POST",
        headers: { Cookie: ownerCookie },
    });
    assert.strictEqual(createChatroomResponse.status, 201);

    const chatroomInfoResponse = await fetch(`${BASE_URL}/chatroom/info/${owner.username}`, {
        method: "GET",
        headers: { Cookie: ownerCookie },
    });
    const chatroomInfo = await chatroomInfoResponse.json();

    const firstResponse = await fetch(`${BASE_URL}/channel/create/${chatroomInfo._id}/generale`, {
        method: "POST",
        headers: { Cookie: ownerCookie },
    });
    console.log(firstResponse.status, await firstResponse.json());
    assert.strictEqual(firstResponse.status, 201);

    const secondResponse = await fetch(`${BASE_URL}/channel/create/${chatroomInfo._id}/GENERALE`, {
        method: "POST",
        headers: { Cookie: ownerCookie },
    });

    const secondBody = await secondResponse.json();
    console.log(secondResponse.status, secondBody);
    assert.strictEqual(secondResponse.status, 409);
});
