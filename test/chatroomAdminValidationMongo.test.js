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

test("Leggere i canali di una chatroom con un id che non è valido restituisce 400", async () => {
    const { cookie } = await registerUser();

    const response = await fetch(`${BASE_URL}/channel/all/abc`, {
        method: "GET",
        headers: { Cookie: cookie },
    });

    const responseBody = await response.json();
    console.log(response.status, responseBody);
    assert.strictEqual(response.status, 400);
});

test("Un partecipante che non è admin non può leggere tutti i canali di una chatroom", async () => {
    const { users, usersCookies } = await registerUsers(2);
    const [owner, recipient] = users;
    const [ownerCookie, recipientCookie] = usersCookies;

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

    const sendInvitationResponse = await fetch(`${BASE_URL}/invitations/send/${owner.username}/${recipient.id}`, {
        method: "POST",
        headers: { Cookie: ownerCookie },
    });
    const invitation = await sendInvitationResponse.json();
    assert.strictEqual(sendInvitationResponse.status, 201);

    const acceptInvitationResponse = await fetch(`${BASE_URL}/invitations/accept/${invitation.id}`, {
        method: "PATCH",
        headers: { Cookie: recipientCookie },
    });
    assert.strictEqual(acceptInvitationResponse.status, 200);

    const response = await fetch(`${BASE_URL}/channel/all/${chatroomInfo._id}`, {
        method: "GET",
        headers: { Cookie: recipientCookie },
    });

    const responseBody = await response.json();
    console.log(response.status, responseBody);
    assert.strictEqual(response.status, 403);
});
