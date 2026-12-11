const mongoose = require("mongoose");
const Invitation = require("../config/database/invitations");
const Chatroom = require("../config/database/chatrooms");
const User = require("../config/database/users");
const { getMysqlPool, closeMysqlPool } = require("./mysqlPool");
const { toMysqlId } = require("./helpers");

const toInvitation = (invitation) => ({
  _id: invitation._id,
  chatroomId: invitation.chatroomId,
  creator: invitation.creator,
  recipient: invitation.recipient,
  accepted: invitation.accepted,
  creationDate: invitation.creationDate,
  expirationDate: invitation.expirationDate,
  originalMaxAge: invitation.originalMaxAge,
});

const mongoFindById = async (id) => {
  if (!mongoose.isValidObjectId(id)) {
    return null;
  }

  const invitation = await Invitation.findById(id);

  return invitation ? toInvitation(invitation) : null;
};

const mongoFindPending = async (chatroomId, recipientId) => {
  if (!mongoose.isValidObjectId(chatroomId) || !mongoose.isValidObjectId(recipientId)) {
    return null;
  }

  const invitation = await Invitation.findOne({
    chatroomId: String(chatroomId),
    recipient: String(recipientId),
    accepted: false,
  });

  return invitation ? toInvitation(invitation) : null;
};

const mongoFindByRecipient = async (recipientId) => {
  if (!mongoose.isValidObjectId(recipientId)) {
    return [];
  }

  const invitations = await Invitation.find({ recipient: String(recipientId) }).sort({ _id: 1 });

  return invitations.map(toInvitation);
};

const mongoInsert = async ({ chatroomId, creator, recipient }) => {
  const invitation = await Invitation.create({
    chatroomId: String(chatroomId),
    creator: String(creator),
    recipient: String(recipient),
    accepted: false,
    creationDate: Date.now(),
  });

  return toInvitation(invitation);
};

const fromMysqlRow = (row) =>
  toInvitation({
    _id: row.id,
    chatroomId: row.chatroom_id,
    creator: row.sender_id,
    recipient: row.recipient_id,
    accepted: Boolean(row.accepted),
    creationDate: row.created_at,
    expirationDate: row.expiration_date,
    originalMaxAge: row.original_max_age,
  });

const mysqlFindById = async (id) => {
  const mysqlId = toMysqlId(id);

  if (mysqlId === null) {
    return null;
  }

  const [rows] = await getMysqlPool().execute(
    "SELECT id, sender_id, recipient_id, chatroom_id, accepted, expiration_date, original_max_age, created_at FROM invitations WHERE id = ?",
    [mysqlId]
  );

  return rows.length === 0 ? null : fromMysqlRow(rows[0]);
};

const mysqlFindPending = async (chatroomId, recipientId) => {
  const mysqlChatroomId = toMysqlId(chatroomId);
  const mysqlRecipientId = toMysqlId(recipientId);

  if (mysqlChatroomId === null || mysqlRecipientId === null) {
    return null;
  }

  const [rows] = await getMysqlPool().execute(
    "SELECT id, sender_id, recipient_id, chatroom_id, accepted, expiration_date, original_max_age, created_at FROM invitations WHERE chatroom_id = ? AND recipient_id = ? AND accepted = FALSE ORDER BY id LIMIT 1",
    [mysqlChatroomId, mysqlRecipientId]
  );

  return rows.length === 0 ? null : fromMysqlRow(rows[0]);
};

const mysqlFindByRecipient = async (recipientId) => {
  const mysqlRecipientId = toMysqlId(recipientId);

  if (mysqlRecipientId === null) {
    return [];
  }

  const [rows] = await getMysqlPool().execute(
    "SELECT id, sender_id, recipient_id, chatroom_id, accepted, expiration_date, original_max_age, created_at FROM invitations WHERE recipient_id = ? ORDER BY id",
    [mysqlRecipientId]
  );

  return rows.map(fromMysqlRow);
};

const mysqlInsert = async ({ chatroomId, creator, recipient }) => {
  const [result] = await getMysqlPool().execute(
    "INSERT INTO invitations (sender_id, recipient_id, chatroom_id, accepted, created_at, updated_at) VALUES (?, ?, ?, FALSE, NOW(), NOW())",
    [creator, recipient, chatroomId]
  );

  return await mysqlFindById(result.insertId);
};

const invitationError = (code, message) => {
  const error = new Error(message);
  error.code = code;

  return error;
};

const mongoAccept = async (invitationId, user) => {
  const invitation = await Invitation.findById(invitationId);

  if (!invitation) {
    return null;
  }

  if (invitation.accepted === true) {
    throw invitationError("ALREADY_ACCEPTED", "The invitation is already accepted");
  }

  const chatroom = await Chatroom.findById(invitation.chatroomId);

  if (!chatroom) {
    return null;
  }

  const userId = String(user._id);

  if (chatroom.partecipants.some((partecipant) => String(partecipant.id) === userId)) {
    throw invitationError("ALREADY_PARTICIPANT", "The user is already a partecipant of the chatroom");
  }

  const updatedInvitation = await Invitation.findByIdAndUpdate(
    invitationId,
    { accepted: true },
    { new: true }
  );

  await Chatroom.findByIdAndUpdate(chatroom._id, {
    $push: { partecipants: { id: userId, username: user.username } },
    $set: { updateDate: Date.now() },
  });

  await User.findByIdAndUpdate(user._id, {
    $push: {
      partecipates: {
        chatroomId: String(chatroom._id),
        chatroomName: chatroom.name,
      },
    },
  });

  return toInvitation(updatedInvitation);
};

const mongoRejectIfPending = async (invitationId) => {
  let result = false; 

  if (!mongoose.isValidObjectId(invitationId)) {
      return false;
  }

  const invitation = await Invitation.findById(invitationId);

  if(!invitation) {
    return false;
  }

  if(invitation.accepted === false){
    const deletedInvitation = await Invitation.deleteOne({"_id": invitationId, "accepted": false});

    if(deletedInvitation.deletedCount === 1) result = true;
  }

  return result;
}

const mongoRepository = {
  isValidId: (invitationId) => mongoose.isValidObjectId(invitationId),
  findById: mongoFindById,
  findPending: mongoFindPending,
  findByRecipient: mongoFindByRecipient,
  insert: mongoInsert,
  accept: mongoAccept,
  rejectIfPending: mongoRejectIfPending,
  close: async () => {},
};

const mysqlAccept = async (invitationId, user) => {
  const invitation = await mysqlFindById(invitationId);

  if (!invitation) {
    return null;
  }

  if (invitation.accepted === true) {
    throw invitationError("ALREADY_ACCEPTED", "The invitation is already accepted");
  }

  const connection = await getMysqlPool().getConnection();

  try {
    await connection.beginTransaction();

    const [updated] = await connection.execute(
      "UPDATE invitations SET accepted = TRUE, updated_at = NOW() WHERE id = ? AND accepted = FALSE",
      [invitation._id]
    );

    if (updated.affectedRows === 0) {
      throw invitationError("ALREADY_ACCEPTED", "The invitation is already accepted");
    }

    await connection.execute(
      "INSERT INTO participations (user_id, chatroom_id, is_admin) VALUES (?, ?, FALSE)",
      [user._id, invitation.chatroomId]
    );

    await connection.execute(
      "UPDATE chatrooms SET updated_at = NOW() WHERE id = ?",
      [invitation.chatroomId]
    );

    await connection.commit();
  } catch (err) {
    await connection.rollback();

    if (err.errno === 1062) {
      throw invitationError("ALREADY_PARTICIPANT", err.message);
    }

    throw err;
  } finally {
    connection.release();
  }

  return await mysqlFindById(invitationId);
};

const mysqlRejectIfPending = async (invitationId) => {
  const invitation = await mysqlFindById(invitationId);

  if (!invitation) {
    return false;
  }

  let affectedRows;

  if (invitation.accepted === false) {
    affectedRows = await getMysqlPool().execute(
    "DELETE FROM invitations WHERE id = ? AND accepted = FALSE", 
    [invitationId]);
  } else return false;

  let result = affectedRows[0].affectedRows === 1 ? true : false;
  
  return result;
}

const mysqlRepository = {
  isValidId: (invitationId) => toMysqlId(invitationId) !== null,
  findById: mysqlFindById,
  findPending: mysqlFindPending,
  findByRecipient: mysqlFindByRecipient,
  insert: mysqlInsert,
  accept: mysqlAccept,
  rejectIfPending: mysqlRejectIfPending,
  close: closeMysqlPool,
};

const { readDataStore } = require("./dataStore");

module.exports = readDataStore() === "mysql" ? mysqlRepository : mongoRepository;
