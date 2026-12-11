const mongoose = require("mongoose");
const User = require("../config/database/users");
const { toMysqlId, escapeRegex } = require("./helpers");

const findByEmail = async (email) => {
  return await User.findOne({ email: email });
};

const findByUsername = async (username) => {
  return await User.findOne({
    username: { $regex: `^${escapeRegex(username)}$`, $options: "i" },
  });
};

const findById = async (id) => {
  if (!mongoose.isValidObjectId(id)) {
    return null;
  }

  return await User.findById(id);
};

const findPublicById = async (id) => {
  if (!mongoose.isValidObjectId(id)) {
    return null;
  }

  return await User.findById(id).select("-passwordHash -passwordSalt");
};

const existsByUsername = async (username) => {
  return await User.exists({
    username: { $regex: `^${username}$`, $options: "i" },
  })
};

const insertUser = async ({ username, email, passwordSalt, passwordHash }) => {
  const user = new User({
    username,
    email,
    passwordSalt,
    passwordHash,
    admin: false,
    partecipates: [],
    verification: false,
    creationDate: new Date(),
  });

  return await user.save();
};

const mongoRepository = {
  findByEmail,
  findById,
  findPublicById,
  findByUsername,
  existsByUsername,
  insertUser,
  close: async () => {},
};

const notImplemented = (name) => async () => {
  throw new Error(`MySQL user repository: ${name} not implemented yet`);
};

const { getMysqlPool, closeMysqlPool } = require("./mysqlPool");

// Converte una riga MySQL nei nomi dei campi che il controller usa con Mongo.
const toUser = (row) => ({
  _id: row.id,
  username: row.username,
  email: row.email,
  passwordSalt: row.password_salt,
  passwordHash: row.password_hash,
  admin: Boolean(row.is_admin),
  verification: Boolean(row.is_verified),
  creationDate: row.created_at,
});

const mysqlFindByEmail = async (email) => {
  const [rows] = await getMysqlPool().execute(
    "SELECT id, username, email, password_salt, password_hash, is_admin, is_verified, created_at FROM users WHERE email = ?",
    [email]
  );

  return rows.length === 0 ? null : toUser(rows[0]);
};

const mysqlFindByUsername = async (username) => {
  const [rows] = await getMysqlPool().execute(
    "SELECT id, username, email, password_salt, password_hash, is_admin, is_verified, created_at FROM users WHERE username = ?",
    [username]
  );

  return rows.length === 0 ? null : toUser(rows[0]);
};

const mysqlFindPublicById = async (id) => {
  const mysqlId = toMysqlId(id);

  if (mysqlId === null) {
    return null;
  }

  const [rows] = await getMysqlPool().execute(
    "SELECT id, username, email, profile_picture, is_admin, is_verified, created_at FROM users WHERE id = ?",
    [mysqlId]
  );

  if (rows.length === 0) {
    return null;
  }

  const [chatrooms] = await getMysqlPool().execute(
    "SELECT c.id, c.name FROM participations p JOIN chatrooms c ON c.id = p.chatroom_id WHERE p.user_id = ? ORDER BY c.id",
    [mysqlId]
  );

  return {
    _id: rows[0].id,
    username: rows[0].username,
    email: rows[0].email,
    profilePicture: rows[0].profile_picture,
    admin: Boolean(rows[0].is_admin),
    partecipates: chatrooms.map((chatroom) => ({ chatroomId: chatroom.id, chatroomName: chatroom.name })),
    verification: Boolean(rows[0].is_verified),
    creationDate: rows[0].created_at,
  };
};

const mysqlFindById = async (id) => {
  const mysqlId = toMysqlId(id);

  if (mysqlId === null) {
    return null;
  }

  const [rows] = await getMysqlPool().execute(
    "SELECT id, username, email, password_salt, password_hash, is_admin, is_verified, created_at FROM users WHERE id = ?",
    [mysqlId]
  );

  return rows.length === 0 ? null : toUser(rows[0]);
};

const mysqlExistsByUsername = async (username) => {
  const [rows] = await getMysqlPool().execute(
    "SELECT id FROM users WHERE username = ?",
    [username]
  );

  return rows.length === 0 ? null : rows[0].id;
};

const mysqlInsertUser = async ({username, email, passwordSalt, passwordHash}) => {
  const newDate = new Date();
  
  let result;

  try {
    [result] = await getMysqlPool().execute(
      "INSERT INTO users (username, email, password_salt, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
      [username, email, passwordSalt, passwordHash, newDate]
    );
  } catch (err) {
    if (err.errno === 1062) {
      const duplicateUserError = new Error(err.message);
      duplicateUserError.code = "DUPLICATE_USER";
      throw duplicateUserError;
    }

    throw err;
  }

  return {
    _id: result.insertId,
    username,
    email,
    passwordSalt,
    passwordHash,
    admin: false,
    verification: false,
    creationDate: newDate,
  };
};

const mysqlClose = async () => {
  await closeMysqlPool();
};

const mysqlRepository = {
  findByEmail: mysqlFindByEmail,
  findById: mysqlFindById,
  findPublicById: mysqlFindPublicById,
  findByUsername: mysqlFindByUsername,
  existsByUsername: mysqlExistsByUsername,
  insertUser: mysqlInsertUser,
  close: mysqlClose,
};

const { readDataStore } = require("./dataStore");

module.exports = readDataStore() === "mysql" ? mysqlRepository : mongoRepository;
