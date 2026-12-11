const mongoose = require("mongoose");
const Chatroom = require("../config/database/chatrooms");
const User = require("../config/database/users");
const Channel = require("../config/database/channels");
const Message = require("../config/database/messages");
const Invitation = require("../config/database/invitations");
const { getMysqlPool, closeMysqlPool } = require("./mysqlPool");
const { toMysqlId, escapeRegex } = require("./helpers");

const toChatroom = (chatroom) => ({
  _id: chatroom._id,
  name: chatroom.name,
  isPublic: chatroom.isPublic,
  creator: chatroom.creator,
  owner: chatroom.owner,
  image: chatroom.image,
  creationDate: chatroom.creationDate,
  updateDate: chatroom.updateDate,
  partecipants: chatroom.partecipants.map((partecipant) => ({
    id: partecipant.id,
    username: partecipant.username,
  })),
  admins: chatroom.admins.map((admin) => ({
    id: admin.id,
    username: admin.username,
  })),
});

const mongoFindByUserId = async (userId) => {
  const user = await User.findById(userId);

  if (!user) {
    return [];
  }

  const chatrooms = [];

  for (const entry of user.partecipates) {
    const chatroom = await Chatroom.findById(entry.chatroomId);

    if (chatroom) {
      chatrooms.push(toChatroom(chatroom));
    }
  }

  return chatrooms;
};

const mongoFindByName = async (name) => {
  const chatroom = await Chatroom.findOne({
    name: { $regex: `^${escapeRegex(name)}$`, $options: "i" },
  });

  return chatroom ? toChatroom(chatroom) : null;
};

const mongoFindById = async (chatroomId) => {
  if (!mongoose.isValidObjectId(chatroomId)) {
    return null;
  }

  const chatroom = await Chatroom.findById(chatroomId);

  return chatroom ? toChatroom(chatroom) : null;
};

const mongoFindMembership = async (chatroomId, userId) => {
  if (!mongoose.isValidObjectId(chatroomId)) {
    return null;
  }

  const chatroom = await Chatroom.findById(chatroomId);

  if (!chatroom) {
    return null;
  }

  return {
    participant: chatroom.partecipants.some((partecipant) => String(partecipant.id) === String(userId)),
    admin: chatroom.admins.some((admin) => String(admin.id) === String(userId)),
  };
};

const mongoIsParticipant = async (chatroomId, userId) => {
  const membership = await mongoFindMembership(chatroomId, userId);

  return membership ? membership.participant : null;
};

const mongoIsAdmin = async (chatroomId, userId) => {
  const membership = await mongoFindMembership(chatroomId, userId);

  return membership ? membership.admin : null;
};

const mongoAddAdmin = async (chatroomId, user) => {
  if (!mongoose.isValidObjectId(chatroomId)) {
    return false;
  }

  const result = await Chatroom.updateOne(
    { _id: chatroomId, "partecipants.id": String(user._id) },
    { $push: { admins: { id: String(user._id), username: user.username } } }
  );

  return result.matchedCount === 1;
};

const mongoRemoveAdmin = async (chatroomId, userId) => {
  if (!mongoose.isValidObjectId(chatroomId)) {
    return false;
  }

  const result = await Chatroom.updateOne(
    { _id: chatroomId, "partecipants.id": String(userId) },
    { $pull: { admins: { id: String(userId) } } }
  );

  return result.matchedCount === 1;
};

const duplicateChatroomError = (message) => {
  const error = new Error(message);
  error.code = "DUPLICATE_CHATROOM";

  return error;
};

const mongoCreate = async (owner, name) => {
  if (await mongoFindByName(name)) {
    throw duplicateChatroomError("A chatroom with this name already exists");
  }

  const ownerId = String(owner._id);

  const chatroom = await Chatroom.create({
    name: name,
    isPublic: false,
    partecipants: [{ id: ownerId, username: owner.username }],
    creator: ownerId,
    owner: ownerId,
    admins: [{ id: ownerId, username: owner.username }],
    image: "",
    creationDate: Date.now(),
    updateDate: Date.now(),
  });

  await User.findByIdAndUpdate(owner._id, {
    $push: {
      partecipates: {
        chatroomId: String(chatroom._id),
        chatroomName: chatroom.name,
      },
    },
  });

  return toChatroom(chatroom);
};

const mongoChangeOwner = async (chatroomId, newOwnerId) => {
  if (!mongoose.isValidObjectId(chatroomId)) {
    return null;
  }

  const chatroom = await Chatroom.findById(chatroomId);
  const newOwner = await User.findById(newOwnerId);

  if (!chatroom || !newOwner) {
    return null;
  }

  const newOwnerString = String(newOwner._id);
  const update = { $set: { owner: newOwnerString, updateDate: Date.now() } };

  if (!chatroom.admins.some((admin) => String(admin.id) === newOwnerString)) {
    update.$push = { admins: { id: newOwnerString, username: newOwner.username } };
  }

  const updated = await Chatroom.findByIdAndUpdate(chatroom._id, update, { new: true });

  return toChatroom(updated);
};

const mongoUpdate = async (chatroomId, { name, isPublic, image }) => {
  if (!mongoose.isValidObjectId(chatroomId)) {
    return null;
  }

  const chatroom = await Chatroom.findById(chatroomId);

  if (!chatroom) {
    return null;
  }

  const changes = { updateDate: Date.now() };

  if (name !== undefined) {
    const sameName = await mongoFindByName(name);

    if (sameName && String(sameName._id) !== String(chatroom._id)) {
      throw duplicateChatroomError("A chatroom with this name already exists");
    }

    changes.name = name;
  }

  if (isPublic !== undefined) {
    changes.isPublic = isPublic;
  }

  if (image !== undefined) {
    changes.image = image;
  }

  const updated = await Chatroom.findByIdAndUpdate(chatroom._id, { $set: changes }, { new: true });

  return toChatroom(updated);
};

const mongoRemove = async (chatroomId) => {
  if (!mongoose.isValidObjectId(chatroomId)) {
    return false;
  }

  const result = await Chatroom.deleteOne({ _id: chatroomId });

  if (result.deletedCount !== 1) {
    return false;
  }

  // Mongo has no foreign keys: what MySQL deletes with ON DELETE CASCADE is deleted here by hand.
  // The channel ids are read before the channels are deleted.
  const channels = await Channel.find({ chatroomId: String(chatroomId) }, { _id: 1 });
  const channelIds = channels.map((channel) => String(channel._id));

  await Message.deleteMany({ recipient: { $in: channelIds }, toChatroom: true });
  await Channel.deleteMany({ chatroomId: String(chatroomId) });
  await Invitation.deleteMany({ chatroomId: String(chatroomId) });

  return true;
};

const mongoRepository = {
  findByUserId: mongoFindByUserId,
  findByName: mongoFindByName,
  findById: mongoFindById,
  isParticipant: mongoIsParticipant,
  isAdmin: mongoIsAdmin,
  isValidId: (chatroomId) => mongoose.isValidObjectId(chatroomId),
  addAdmin: mongoAddAdmin,
  removeAdmin: mongoRemoveAdmin,
  create: mongoCreate,
  changeOwner: mongoChangeOwner,
  update: mongoUpdate,
  remove: mongoRemove,
  close: async () => {},
};

const mysqlFindByUserId = async (userId) => {
  const [chatroomRows] = await getMysqlPool().execute(
    "SELECT c.id, c.name, c.is_public, c.creator_id, c.owner_id, c.image, c.created_at, c.updated_at FROM participations p JOIN chatrooms c ON c.id = p.chatroom_id WHERE p.user_id = ?",
    [userId]
  );

  if (chatroomRows.length === 0) {
    return [];
  }

  const placeholders = chatroomRows.map(() => "?").join(", ");

  const [memberRows] = await getMysqlPool().execute(
    `SELECT p.chatroom_id, p.user_id, p.is_admin, u.username FROM participations p JOIN users u ON u.id = p.user_id WHERE p.chatroom_id IN (${placeholders})`,
    chatroomRows.map((row) => row.id)
  );

  return chatroomRows.map((row) => {
    const members = memberRows.filter((member) => member.chatroom_id === row.id);

    return {
      _id: row.id,
      name: row.name,
      isPublic: Boolean(row.is_public),
      creator: row.creator_id,
      owner: row.owner_id,
      image: row.image,
      creationDate: row.created_at,
      updateDate: row.updated_at,
      partecipants: members.map((member) => ({
        id: member.user_id,
        username: member.username,
      })),
      admins: members
        .filter((member) => member.is_admin)
        .map((member) => ({ id: member.user_id, username: member.username })),
    };
  });
};

const mysqlFindByName = async (name) => {
  const [chatroomRows] = await getMysqlPool().execute(
    "SELECT c.id, c.name, c.is_public, c.creator_id, c.owner_id, c.image, c.created_at, c.updated_at FROM chatrooms c WHERE c.name = ?",
    [name]
  );

  if (chatroomRows.length === 0) {
    return null;
  }

  const row = chatroomRows[0];

  const [memberRows] = await getMysqlPool().execute(
    "SELECT p.user_id, p.is_admin, u.username FROM participations p JOIN users u ON u.id = p.user_id WHERE p.chatroom_id = ?",
    [row.id]
  );

  return {
    _id: row.id,
    name: row.name,
    isPublic: Boolean(row.is_public),
    creator: row.creator_id,
    owner: row.owner_id,
    image: row.image,
    creationDate: row.created_at,
    updateDate: row.updated_at,
    partecipants: memberRows.map((member) => ({
      id: member.user_id,
      username: member.username,
    })),
    admins: memberRows
      .filter((member) => member.is_admin)
      .map((member) => ({ id: member.user_id, username: member.username })),
  };
};

const mysqlFindById = async (chatroomId) => {
  const mysqlChatroomId = toMysqlId(chatroomId);

  if (mysqlChatroomId === null) {
    return null;
  }

  const [rows] = await getMysqlPool().execute(
    "SELECT name FROM chatrooms WHERE id = ?",
    [mysqlChatroomId]
  );

  return rows.length === 0 ? null : await mysqlFindByName(rows[0].name);
};

const mysqlFindMembership = async (chatroomId, userId) => {
  const mysqlChatroomId = toMysqlId(chatroomId);

  if (mysqlChatroomId === null) {
    return null;
  }

  const [rows] = await getMysqlPool().execute(
    "SELECT c.id, p.user_id, p.is_admin FROM chatrooms c LEFT JOIN participations p ON p.chatroom_id = c.id AND p.user_id = ? WHERE c.id = ?",
    [userId, mysqlChatroomId]
  );

  if (rows.length === 0) {
    return null;
  }

  return { participant: rows[0].user_id !== null, admin: Boolean(rows[0].is_admin) };
};

const mysqlIsParticipant = async (chatroomId, userId) => {
  const membership = await mysqlFindMembership(chatroomId, userId);

  return membership ? membership.participant : null;
};

const mysqlIsAdmin = async (chatroomId, userId) => {
  const membership = await mysqlFindMembership(chatroomId, userId);

  return membership ? membership.admin : null;
};

const mysqlAddAdmin = async (chatroomId, user) => {
  const mysqlChatroomId = toMysqlId(chatroomId);

  if (mysqlChatroomId === null) {
    return false;
  }

  const [result] = await getMysqlPool().execute(
    "UPDATE participations SET is_admin = TRUE WHERE chatroom_id = ? AND user_id = ?",
    [mysqlChatroomId, user._id]
  );

  return result.affectedRows === 1;
};

const mysqlRemoveAdmin = async (chatroomId, userId) => {
  const mysqlChatroomId = toMysqlId(chatroomId);

  if (mysqlChatroomId === null) {
    return false;
  }

  const [result] = await getMysqlPool().execute(
    "UPDATE participations SET is_admin = FALSE WHERE chatroom_id = ? AND user_id = ?",
    [mysqlChatroomId, userId]
  );

  return result.affectedRows === 1;
};

const mysqlCreate = async (owner, name) => {
  const connection = await getMysqlPool().getConnection();

  try {
    await connection.beginTransaction();

    const [result] = await connection.execute(
      "INSERT INTO chatrooms (name, is_public, creator_id, owner_id, created_at, updated_at) VALUES (?, FALSE, ?, ?, NOW(), NOW())",
      [name, owner._id, owner._id]
    );

    await connection.execute(
      "INSERT INTO participations (user_id, chatroom_id, is_admin) VALUES (?, ?, TRUE)",
      [owner._id, result.insertId]
    );

    await connection.commit();
  } catch (err) {
    await connection.rollback();

    if (err.errno === 1062) {
      throw duplicateChatroomError(err.message);
    }

    throw err;
  } finally {
    connection.release();
  }

  return await mysqlFindByName(name);
};

const mysqlChangeOwner = async (chatroomId, newOwnerId) => {
  const mysqlChatroomId = toMysqlId(chatroomId);
  const mysqlNewOwnerId = toMysqlId(newOwnerId);

  if (mysqlChatroomId === null || mysqlNewOwnerId === null) {
    return null;
  }

  const [rows] = await getMysqlPool().execute(
    "SELECT name FROM chatrooms WHERE id = ?",
    [mysqlChatroomId]
  );

  if (rows.length === 0) {
    return null;
  }

  const connection = await getMysqlPool().getConnection();

  try {
    await connection.beginTransaction();

    await connection.execute(
      "UPDATE chatrooms SET owner_id = ?, updated_at = NOW() WHERE id = ?",
      [mysqlNewOwnerId, mysqlChatroomId]
    );

    await connection.execute(
      "UPDATE participations SET is_admin = TRUE WHERE user_id = ? AND chatroom_id = ?",
      [mysqlNewOwnerId, mysqlChatroomId]
    );

    await connection.commit();
  } catch (err) {
    await connection.rollback();

    throw err;
  } finally {
    connection.release();
  }

  return await mysqlFindByName(rows[0].name);
};

const mysqlUpdatableColumns = {
  name: "name",
  isPublic: "is_public",
  image: "image",
};

const mysqlUpdate = async (chatroomId, fields) => {
  const mysqlChatroomId = toMysqlId(chatroomId);

  if (mysqlChatroomId === null) {
    return null;
  }

  const [rows] = await getMysqlPool().execute(
    "SELECT id FROM chatrooms WHERE id = ?",
    [mysqlChatroomId]
  );

  if (rows.length === 0) {
    return null;
  }

  const assignments = [];
  const values = [];

  for (const [field, column] of Object.entries(mysqlUpdatableColumns)) {
    if (fields[field] !== undefined) {
      assignments.push(`${column} = ?`);
      values.push(fields[field]);
    }
  }

  if (assignments.length > 0) {
    try {
      await getMysqlPool().execute(
        `UPDATE chatrooms SET ${assignments.join(", ")}, updated_at = NOW() WHERE id = ?`,
        [...values, mysqlChatroomId]
      );
    } catch (err) {
      if (err.errno === 1062) {
        throw duplicateChatroomError(err.message);
      }

      throw err;
    }
  }

  return await mysqlFindById(mysqlChatroomId);
};

const mysqlRemove = async (chatroomId) => {
  const mysqlChatroomId = toMysqlId(chatroomId);

  if (mysqlChatroomId === null) {
    return false;
  }

  // participations, channels (and their messages) and invitations go with the chatroom: ON DELETE CASCADE.
  const [result] = await getMysqlPool().execute(
    "DELETE FROM chatrooms WHERE id = ?",
    [mysqlChatroomId]
  );

  return result.affectedRows === 1;
};

const mysqlRepository = {
  findByUserId: mysqlFindByUserId,
  findByName: mysqlFindByName,
  findById: mysqlFindById,
  isParticipant: mysqlIsParticipant,
  isAdmin: mysqlIsAdmin,
  isValidId: (chatroomId) => toMysqlId(chatroomId) !== null,
  addAdmin: mysqlAddAdmin,
  removeAdmin: mysqlRemoveAdmin,
  create: mysqlCreate,
  changeOwner: mysqlChangeOwner,
  update: mysqlUpdate,
  remove: mysqlRemove,
  close: closeMysqlPool,
};

const { readDataStore } = require("./dataStore");

module.exports = readDataStore() === "mysql" ? mysqlRepository : mongoRepository;
