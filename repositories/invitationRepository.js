const mongoose = require("mongoose");
const Invitation = require("../config/database/invitations");
const Chatroom = require("../config/database/chatrooms");
const User = require("../config/database/users");
const { getMysqlPool, closeMysqlPool } = require("./mysqlPool");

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

const toMysqlId = (id) => {
  if (typeof id === "number" && Number.isInteger(id) && id > 0) {
    return id;
  }

  if (typeof id === "string" && /^\d+$/.test(id)) {
    return Number(id);
  }

  return null;
};

const mysqlFindById = async (id) => {
  const mysqlId = toMysqlId(id);

  if (mysqlId === null) {
    return null;
  }

  const [rows] = await getMysqlPool().execute(
    "SELECT id, sender_id, recipient_id, chatroom_id, accepted, expiration_date, original_max_age, created_at FROM invitations WHERE id = ?",
    [mysqlId]
  );

  if (rows.length === 0) {
    return null;
  }

  const row = rows[0];

  return toInvitation({
    _id: row.id,
    chatroomId: row.chatroom_id,
    creator: row.sender_id,
    recipient: row.recipient_id,
    accepted: Boolean(row.accepted),
    creationDate: row.created_at,
    expirationDate: row.expiration_date,
    originalMaxAge: row.original_max_age,
  });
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

const mongoRepository = {
  findById: mongoFindById,
  accept: mongoAccept,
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

const mysqlRepository = {
  findById: mysqlFindById,
  accept: mysqlAccept,
  close: closeMysqlPool,
};

module.exports = process.env.INVITATION_STORE === "mysql" ? mysqlRepository : mongoRepository;
