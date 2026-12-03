const mongoose = require("mongoose");
const Invitation = require("../config/database/invitations");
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

const mongoRepository = {
  findById: mongoFindById,
  close: async () => {},
};

const mysqlRepository = {
  findById: mysqlFindById,
  close: closeMysqlPool,
};

module.exports = process.env.INVITATION_STORE === "mysql" ? mysqlRepository : mongoRepository;
