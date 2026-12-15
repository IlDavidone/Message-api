// Le funzioni di questo file scrivono nel database passando da una connessione (connection.execute).
// Non aprono e non chiudono nessuna connessione e non fanno COMMIT né ROLLBACK: lo fa lo script che le chiama.
// Ogni funzione scrive una tabella con una INSERT per riga, nell'ordine dell'elenco.
// Le chiavi esterne si riempiono con gli id di MySQL, presi dalle corrispondenze (Map) { _id di Mongo -> id di MySQL }.

const { connect } = require("mongoose");

// Prende l'id di MySQL dalla corrispondenza; se non c'è, lancia un errore (meglio fermarsi che scrivere NULL).
const mapId = (ids, mongoId, what) => {
  if (!ids.has(mongoId)) throw new Error("id mancante nella corrispondenza (" + what + "): " + mongoId);
  return ids.get(mongoId);
};

// users: ogni elemento è { mongoId, username, email, passwordSalt, passwordHash, profilePicture, isAdmin, isVerified, createdAt }.
// Colonne, in quest'ordine: username, email, password_salt, password_hash, profile_picture, is_admin, is_verified, created_at.
// Restituisce una Map { mongoId -> id che MySQL ha assegnato } (l'id nuovo è in result.insertId).
const writeUsers = async (connection, users) => {
  const ids = new Map();

  for (const user of users) {
    // 1. una INSERT per utente: connection.execute("INSERT INTO users (colonne...) VALUES (?, ?, ...)", [valori...])
    //    (un ? per ogni colonna; profilePicture null resta null)
    const [result] = await connection.execute("INSERT INTO users (username, email, password_salt, password_hash, profile_picture, is_admin, is_verified, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [user.username, user.email, user.passwordSalt, user.passwordHash, user.profilePicture, user.isAdmin, user.isVerified, user.createdAt]
    );

    // 2. ricorda la corrispondenza: ids.set(user.mongoId, <l'insertId>)
    ids.set(user.mongoId, result.insertId);
  }

  return ids;
};

// chatrooms: ogni elemento è { mongoId, name, isPublic, creatorMongoId, ownerMongoId, image, createdAt, updatedAt }.
// Colonne, in quest'ordine: name, is_public, creator_id, owner_id, image, created_at, updated_at.
// creator_id e owner_id sono gli id di MySQL degli utenti: prendili da userIds con mapId (lancia un errore se manca).
const writeChatrooms = async (connection, chatrooms, userIds) => {
  const ids = new Map();

  for (const chatroom of chatrooms) {
    // 3. gli id di MySQL di creatore e proprietario: mapId(userIds, chatroom.creatorMongoId, "creator") ...
    const creatorId = mapId(userIds, chatroom.creatorMongoId, "creator");
    const ownerId = mapId(userIds, chatroom.ownerMongoId, "owner");

    // 4. la INSERT (prima di scrivere, i due id devono esistere: così, se manca, non si scrive niente)
    const [result] = await connection.execute("INSERT INTO chatrooms (name, is_public, creator_id, owner_id, image, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [chatroom.name, chatroom.isPublic, creatorId, ownerId, chatroom.image, chatroom.createdAt, chatroom.updatedAt]
    );

    // 5. ids.set(chatroom.mongoId, <l'insertId>)
    ids.set(chatroom.mongoId, result.insertId);
  }

  return ids;
};

// participations: ogni elemento è { chatroomMongoId, userMongoId, isAdmin }.
// Colonne: user_id, chatroom_id, is_admin. La tabella non ha un id proprio: non restituisce nessuna corrispondenza.
const writeParticipations = async (connection, participations, userIds, chatroomIds) => {
  for (const participation of participations) {
    const userId = mapId(userIds, participation.userMongoId, "user");
    const chatroomId = mapId(chatroomIds, participation.chatroomMongoId, "chatroom");

    await connection.execute("INSERT INTO participations (user_id, chatroom_id, is_admin) VALUES (?, ?, ?)", [
      userId,
      chatroomId,
      participation.isAdmin,
    ]);
  }
};

// channels: ogni elemento è { mongoId, chatroomMongoId, name, forAdmin, createdAt }.
// Colonne: chatroom_id, name, for_admin, created_at. Restituisce la corrispondenza { mongoId -> id di MySQL }.
const writeChannels = async (connection, channels, chatroomIds) => {
  const ids = new Map();

  for (const channel of channels) {
    const chatroomId = mapId(chatroomIds, channel.chatroomMongoId, "chatroom");

    const [result] = await connection.execute(
      "INSERT INTO channels (chatroom_id, name, for_admin, created_at) VALUES (?, ?, ?, ?)",
      [chatroomId, channel.name, channel.forAdmin, channel.createdAt]
    );

    ids.set(channel.mongoId, result.insertId);
  }

  return ids;
};

// invitations: ogni elemento è { mongoId, chatroomMongoId, senderMongoId (anche null), recipientMongoId, accepted,
// expirationDate (anche null), originalMaxAge (anche null), createdAt, updatedAt }.
// Colonne: sender_id, recipient_id, chatroom_id, accepted, expiration_date, original_max_age, created_at, updated_at.
// Il mittente null resta null (sender_id può essere NULL); destinatario e chatroom devono esserci.
const writeInvitations = async (connection, invitations, userIds, chatroomIds) => {
  for (const invitation of invitations) {
    const senderId = invitation.senderMongoId === null ? null : mapId(userIds, invitation.senderMongoId, "sender");
    const recipientId = mapId(userIds, invitation.recipientMongoId, "recipient");
    const chatroomId = mapId(chatroomIds, invitation.chatroomMongoId, "chatroom");

    await connection.execute(
      "INSERT INTO invitations (sender_id, recipient_id, chatroom_id, accepted, expiration_date, original_max_age, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [
        senderId,
        recipientId,
        chatroomId,
        invitation.accepted,
        invitation.expirationDate,
        invitation.originalMaxAge,
        invitation.createdAt,
        invitation.updatedAt,
      ]
    );
  }
};

// messages: ogni elemento è { mongoId, channelMongoId, userMongoId (anche null), text, media (lista di indirizzi), createdAt }.
// Colonne di messages: user_id, channel_id, text, created_at. Per ogni indirizzo di media una riga di message_media
// (message_id, position, url), con position da 0 nell'ordine della lista.
// Restituisce { messages, media }: quante righe ha scritto nelle due tabelle.
const writeMessages = async (connection, messages, userIds, channelIds) => {
  let messageCount = 0;
  let mediaCount = 0;

  for (const message of messages) {
    const userId = message.userMongoId === null ? null : mapId(userIds, message.userMongoId, "user");
    const channelId = mapId(channelIds, message.channelMongoId, "channel");

    const [result] = await connection.execute(
      "INSERT INTO messages (user_id, channel_id, text, created_at) VALUES (?, ?, ?, ?)",
      [userId, channelId, message.text, message.createdAt]
    );
    messageCount += 1;

    for (let position = 0; position < message.media.length; position++) {
      await connection.execute("INSERT INTO message_media (message_id, position, url) VALUES (?, ?, ?)", [
        result.insertId,
        position,
        message.media[position],
      ]);
      mediaCount += 1;
    }
  }

  return { messages: messageCount, media: mediaCount };
};

// plans: { users, chatrooms, participations, channels, invitations, messages }: gli elenchi "toImport" dei piani.
// Scrive tutto nell'ordine delle chiavi esterne, passando gli id di una tabella alle successive.
// Restituisce quante righe ha scritto per tabella. Non cattura gli errori: li lascia salire, e li gestisce chi chiama
// (con il ROLLBACK).
const writeImport = async (connection, plans) => {
  const userIds = await writeUsers(connection, plans.users);
  const chatroomIds = await writeChatrooms(connection, plans.chatrooms, userIds);
  await writeParticipations(connection, plans.participations, userIds, chatroomIds);
  const channelIds = await writeChannels(connection, plans.channels, chatroomIds);
  await writeInvitations(connection, plans.invitations, userIds, chatroomIds);
  const messages = await writeMessages(connection, plans.messages, userIds, channelIds);

  return {
    users: userIds.size,
    chatrooms: chatroomIds.size,
    participations: plans.participations.length,
    channels: channelIds.size,
    invitations: plans.invitations.length,
    messages: messages.messages,
    message_media: messages.media,
  };
};

module.exports = {
  writeUsers,
  writeChatrooms,
  writeParticipations,
  writeChannels,
  writeInvitations,
  writeMessages,
  writeImport,
};
