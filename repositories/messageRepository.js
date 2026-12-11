const mongoose = require("mongoose");
const Message = require("../config/database/messages");
const { getMysqlPool, closeMysqlPool } = require("./mysqlPool");
const { toMysqlId } = require("./helpers");

const toMessage = (message) => ({
  _id: message._id,
  sender: message.sender,
  toChatroom: message.toChatroom,
  recipient: message.recipient,
  text: message.text ?? "",
  media: [...message.media],
  createdAt: message.createdAt,
});

const mongoInsert = async (channelId, { senderId, text, media = [] }) => {
  const message = await Message.create({
    sender: String(senderId),
    toChatroom: true,
    recipient: String(channelId),
    text: text,
    media: media,
  });

  return toMessage(message);
};

const mongoFindByChannelId = async (channelId) => {
  const messages = await Message.find({
    recipient: String(channelId),
    toChatroom: true,
  }).sort({ createdAt: 1, _id: 1 });

  return messages.map(toMessage);
};

const mongoFindPageByChannelId = async (channelId, { page, limit }) => {
  const messages = await Message.find({
    recipient: String(channelId),
    toChatroom: true,
  })
    .sort({ createdAt: -1, _id: -1 })
    .skip((page - 1) * limit)
    .limit(limit);

  return messages.map(toMessage);
};

const mongoCountByChannelId = async (channelId) => {
  return await Message.countDocuments({
    recipient: String(channelId),
    toChatroom: true,
  });
};

const mongoFindById = async (messageId) => {
  if (!mongoose.isValidObjectId(messageId)) {
    return null;
  }

  const message = await Message.findById(messageId);

  return message ? toMessage(message) : null;
};

const mongoRemove = async (messageId) => {
  if (!mongoose.isValidObjectId(messageId)) {
    return false;
  }

  const result = await Message.deleteOne({ _id: messageId });

  return result.deletedCount === 1;
};

const mongoRepository = {
  findById: mongoFindById,
  remove: mongoRemove,
  isValidId: (messageId) => mongoose.isValidObjectId(messageId),
  insert: mongoInsert,
  findByChannelId: mongoFindByChannelId,
  findPageByChannelId: mongoFindPageByChannelId,
  countByChannelId: mongoCountByChannelId,
  close: async () => {},
};

const mysqlToMessage = (row, media) => ({
  _id: row.id,
  sender: row.user_id,
  toChatroom: true,
  recipient: row.channel_id,
  text: row.text,
  media: media,
  createdAt: row.created_at,
});

const mysqlReadMedia = async (messageIds) => {
  const mediaByMessage = new Map();

  if (messageIds.length === 0) {
    return mediaByMessage;
  }

  const [rows] = await getMysqlPool().query(
    "SELECT message_id, url FROM message_media WHERE message_id IN (?) ORDER BY message_id, position",
    [messageIds]
  );

  for (const row of rows) {
    if (!mediaByMessage.has(row.message_id)) {
      mediaByMessage.set(row.message_id, []);
    }

    mediaByMessage.get(row.message_id).push(row.url);
  }

  return mediaByMessage;
};

const mysqlInsert = async (channelId, { senderId, text, media = [] }) => {
  const mysqlChannelId = toMysqlId(channelId);
  const mysqlSenderId = toMysqlId(senderId);

  if (mysqlChannelId === null || mysqlSenderId === null) {
    throw new Error("Invalid channel or sender id");
  }

  const connection = await getMysqlPool().getConnection();
  let messageId;

  try {
    await connection.beginTransaction();

    const [result] = await connection.execute(
      "INSERT INTO messages (user_id, channel_id, text, created_at) VALUES (?, ?, ?, NOW())",
      [mysqlSenderId, mysqlChannelId, text ?? ""]
    );

    messageId = result.insertId;

    for (let position = 0; position < media.length; position++) {
      await connection.execute(
        "INSERT INTO message_media (message_id, position, url) VALUES (?, ?, ?)",
        [messageId, position, media[position]]
      );
    }

    await connection.commit();
  } catch (err) {
    await connection.rollback();

    throw err;
  } finally {
    connection.release();
  }

  const [rows] = await getMysqlPool().execute(
    "SELECT id, user_id, channel_id, text, created_at FROM messages WHERE id = ?",
    [messageId]
  );

  return mysqlToMessage(rows[0], [...media]);
};

const mysqlFindByChannelId = async (channelId) => {
  const mysqlChannelId = toMysqlId(channelId);

  if (mysqlChannelId === null) {
    return [];
  }

  const [rows] = await getMysqlPool().execute(
    "SELECT id, user_id, channel_id, text, created_at FROM messages WHERE channel_id = ? ORDER BY created_at, id",
    [mysqlChannelId]
  );

  const mediaByMessage = await mysqlReadMedia(rows.map((row) => row.id));

  return rows.map((row) => mysqlToMessage(row, mediaByMessage.get(row.id) ?? []));
};

const mysqlCountByChannelId = async (channelId) => {
  const mysqlChannelId = toMysqlId(channelId);

  if (mysqlChannelId === null) {
    return 0;
  }

  const [rows] = await getMysqlPool().execute(
    "SELECT COUNT(*) AS total FROM messages WHERE channel_id = ?",
    [mysqlChannelId]
  );

  return rows[0].total;
};

const mysqlFindPageByChannelId = async (channelId, {page, limit}) => {
  const mysqlChannelId = toMysqlId(channelId);

  if (mysqlChannelId === null) {
    return [];
  }

  let offset = (page - 1) * limit;

  const [rows] = await getMysqlPool().execute(
    "SELECT id, user_id, channel_id, text, created_at FROM messages WHERE channel_id = ? ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?",
    [mysqlChannelId, limit, offset]
  );

  const mediaByMessage = await mysqlReadMedia(rows.map((row) => row.id));

  return rows.map((row) => mysqlToMessage(row, mediaByMessage.get(row.id) ?? []));
};

const mysqlFindById = async (messageId) => {
  const mysqlMessageId = toMysqlId(messageId);

  if (mysqlMessageId === null) {
    return null;
  }

  const [rows] = await getMysqlPool().execute(
    "SELECT id, user_id, channel_id, text, created_at FROM messages WHERE id = ?",
    [mysqlMessageId]
  );

  if (rows.length === 0) {
    return null;
  }

  const mediaByMessage = await mysqlReadMedia([rows[0].id]);

  return mysqlToMessage(rows[0], mediaByMessage.get(rows[0].id) ?? []);
};

const mysqlRemove = async(messageId) => {
  const mysqlMessageId = toMysqlId(messageId);

  if (mysqlMessageId === null) {
    return false;
  }

  const [result] = await getMysqlPool().execute(
    "DELETE FROM messages WHERE id = ?",
    [mysqlMessageId]
  );

  return result.affectedRows === 1;
}

const mysqlRepository = {
  findById: mysqlFindById,
  isValidId: (messageId) => toMysqlId(messageId) !== null,
  insert: mysqlInsert,
  findByChannelId: mysqlFindByChannelId,
  findPageByChannelId: mysqlFindPageByChannelId,
  countByChannelId: mysqlCountByChannelId,
  close: closeMysqlPool,
  remove: mysqlRemove,
};

const { readDataStore } = require("./dataStore");

module.exports = readDataStore() === "mysql" ? mysqlRepository : mongoRepository;
