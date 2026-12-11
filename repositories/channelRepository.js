const mongoose = require("mongoose");
const Channel = require("../config/database/channels");
const Message = require("../config/database/messages");
const { getMysqlPool, closeMysqlPool } = require("./mysqlPool");
const { toMysqlId, escapeRegex } = require("./helpers");

const toChannel = (channel) => ({
  _id: channel._id,
  chatroomId: channel.chatroomId,
  name: channel.name,
  forAdmin: channel.forAdmin,
  creationDate: channel.creationDate,
});

const mongoFindByChatroomId = async (chatroomId) => {
  const channels = await Channel.find({ chatroomId: String(chatroomId) }).sort({ _id: 1 });

  return channels.map(toChannel);
};

const mongoFindPublicByChatroomId = async (chatroomId) => {
  const channels = await Channel.find({ chatroomId: String(chatroomId), forAdmin: false }).sort({ _id: 1 });

  return channels.map(toChannel);
};

const mongoFindByName = async (chatroomId, name) => {
  const channel = await Channel.findOne({
    chatroomId: String(chatroomId),
    name: { $regex: `^${escapeRegex(name)}$`, $options: "i" },
  });

  return channel ? toChannel(channel) : null;
};

const duplicateChannelError = (message) => {
  const error = new Error(message);
  error.code = "DUPLICATE_CHANNEL";

  return error;
};

const mongoInsert = async (chatroomId, { name, forAdmin }) => {
  const existingChannel = await mongoFindByName(chatroomId, name);

  if (existingChannel) {
    throw duplicateChannelError("A channel with this name already exists in the chatroom");
  }

  const channel = await Channel.create({
    chatroomId: String(chatroomId),
    name: name,
    forAdmin: forAdmin,
    creationDate: Date.now(),
  });

  return toChannel(channel);
};

const mongoRemove = async (channelId) => {
  if (!mongoose.isValidObjectId(channelId)) {
    return false;
  }

  const result = await Channel.deleteOne({ _id: channelId });

  if (result.deletedCount !== 1) {
    return false;
  }

  await Message.deleteMany({ recipient: String(channelId), toChatroom: true });

  return true;
};

const mongoUpdate = async (channelId, { name, forAdmin }) => {
  if (!mongoose.isValidObjectId(channelId)) {
    return null;
  }

  const channel = await Channel.findById(channelId);

  if (!channel) {
    return null;
  }

  const changes = {};

  if (name !== undefined) {
    const sameName = await mongoFindByName(channel.chatroomId, name);

    if (sameName && String(sameName._id) !== String(channel._id)) {
      throw duplicateChannelError("A channel with this name already exists in the chatroom");
    }

    changes.name = name;
  }

  if (forAdmin !== undefined) {
    changes.forAdmin = forAdmin;
  }

  if (Object.keys(changes).length === 0) {
    return toChannel(channel);
  }

  const updated = await Channel.findByIdAndUpdate(channel._id, { $set: changes }, { new: true });

  return toChannel(updated);
};

const mongoFindById = async (channelId) => {
  if (!mongoose.isValidObjectId(channelId)) {
    return null;
  }

  const channel = await Channel.findById(channelId);

  return channel ? toChannel(channel) : null;
};

const mongoRepository = {
  findById: mongoFindById,
  findByChatroomId: mongoFindByChatroomId,
  findPublicByChatroomId: mongoFindPublicByChatroomId,
  findByName: mongoFindByName,
  insert: mongoInsert,
  remove: mongoRemove,
  update: mongoUpdate,
  close: async () => {},
};

const mysqlToChannel = (row) => ({
  _id: row.id,
  chatroomId: row.chatroom_id,
  name: row.name,
  forAdmin: Boolean(row.for_admin),
  creationDate: row.created_at,
});

const mysqlFindByChatroomId = async (chatroomId) => {
  const mysqlChatroomId = toMysqlId(chatroomId);

  if (mysqlChatroomId === null) {
    return [];
  }

  const [rows] = await getMysqlPool().execute(
    "SELECT id, chatroom_id, name, for_admin, created_at FROM channels WHERE chatroom_id = ? ORDER BY id",
    [mysqlChatroomId]
  );

  return rows.map(mysqlToChannel);
};

const mysqlFindPublicByChatroomId = async (chatroomId) => {
  const mysqlChatroomId = toMysqlId(chatroomId);

  if (mysqlChatroomId === null) {
    return [];
  }

  const [rows] = await getMysqlPool().execute(
    "SELECT id, chatroom_id, name, for_admin, created_at FROM channels WHERE chatroom_id = ? AND for_admin = FALSE ORDER BY id",
    [mysqlChatroomId]
  );

  return rows.map(mysqlToChannel);
};

const mysqlFindByName = async (chatroomId, name) => {
  const mysqlChatroomId = toMysqlId(chatroomId);

  if (mysqlChatroomId === null) {
    return null;
  }

  const [rows] = await getMysqlPool().execute(
    "SELECT id, chatroom_id, name, for_admin, created_at FROM channels WHERE chatroom_id = ? AND name = ?",
    [mysqlChatroomId, name]
  );

  return rows.length === 0 ? null : mysqlToChannel(rows[0]);
};

const mysqlFindById = async (channelId) => {
  const mysqlChannelId = toMysqlId(channelId);

  if (mysqlChannelId === null) {
    return null;
  }

  const [rows] = await getMysqlPool().execute(
    "SELECT id, chatroom_id, name, for_admin, created_at FROM channels WHERE id = ?",
    [mysqlChannelId]
  );

  return rows.length === 0 ? null : mysqlToChannel(rows[0]);
};

const mysqlInsert = async (chatroomId, { name, forAdmin }) => {
  const mysqlChatroomId = toMysqlId(chatroomId);

  if (mysqlChatroomId === null) {
    throw new Error("Invalid chatroom id");
  }

  let result;

  try {
    [result] = await getMysqlPool().execute(
      "INSERT INTO channels (chatroom_id, name, for_admin, created_at) VALUES (?, ?, ?, NOW())",
      [mysqlChatroomId, name, forAdmin]
    );
  } catch (err) {
    if (err.errno === 1062) {
      throw duplicateChannelError(err.message);
    }

    throw err;
  }

  const [rows] = await getMysqlPool().execute(
    "SELECT id, chatroom_id, name, for_admin, created_at FROM channels WHERE id = ?",
    [result.insertId]
  );

  return mysqlToChannel(rows[0]);
};

const mysqlRemove = async (channelId) => {
  const mysqlChannelId = toMysqlId(channelId);

  if (mysqlChannelId === null) {
    return false;
  }

  const [result] = await getMysqlPool().execute(
    "DELETE FROM channels WHERE id = ?",
    [mysqlChannelId]
  );

  return result.affectedRows === 1;
};

const mysqlUpdatableColumns = {
  name: "name",
  forAdmin: "for_admin",
};

const mysqlUpdate = async (channelId, fields) => {
  const mysqlChannelId = toMysqlId(channelId);

  if (mysqlChannelId === null) {
    return null;
  }

  const [existing] = await getMysqlPool().execute(
    "SELECT id FROM channels WHERE id = ?",
    [mysqlChannelId]
  );

  if (existing.length === 0) {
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
        `UPDATE channels SET ${assignments.join(", ")} WHERE id = ?`,
        [...values, mysqlChannelId]
      );
    } catch (err) {
      if (err.errno === 1062) {
        throw duplicateChannelError(err.message);
      }

      throw err;
    }
  }

  const [rows] = await getMysqlPool().execute(
    "SELECT id, chatroom_id, name, for_admin, created_at FROM channels WHERE id = ?",
    [mysqlChannelId]
  );

  return mysqlToChannel(rows[0]);
};

const mysqlRepository = {
  findById: mysqlFindById,
  findByChatroomId: mysqlFindByChatroomId,
  findPublicByChatroomId: mysqlFindPublicByChatroomId,
  findByName: mysqlFindByName,
  insert: mysqlInsert,
  remove: mysqlRemove,
  update: mysqlUpdate,
  close: closeMysqlPool,
};

const { readDataStore } = require("./dataStore");

module.exports = readDataStore() === "mysql" ? mysqlRepository : mongoRepository;
