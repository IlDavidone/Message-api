const Channel = require("../config/database/channels");
const { getMysqlPool, closeMysqlPool } = require("./mysqlPool");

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

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const mongoFindByName = async (chatroomId, name) => {
  const channel = await Channel.findOne({
    chatroomId: String(chatroomId),
    name: { $regex: `^${escapeRegex(name)}$`, $options: "i" },
  });

  return channel ? toChannel(channel) : null;
};

const mongoRepository = {
  findByChatroomId: mongoFindByChatroomId,
  findPublicByChatroomId: mongoFindPublicByChatroomId,
  findByName: mongoFindByName,
  close: async () => {},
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

const mysqlRepository = {
  findByChatroomId: mysqlFindByChatroomId,
  findPublicByChatroomId: mysqlFindPublicByChatroomId,
  findByName: mysqlFindByName,
  close: closeMysqlPool,
};

module.exports = process.env.CHANNEL_STORE === "mysql" ? mysqlRepository : mongoRepository;
