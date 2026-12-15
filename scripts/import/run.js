// Importazione da Mongo a MySQL (database message_api_import).
//
//   node scripts/import/run.js            -> PROVA: scrive dentro una transazione e poi fa ROLLBACK (non salva niente)
//   node scripts/import/run.js --commit   -> scrive e salva (COMMIT), ma solo se i conteggi tornano
//
// Ordine: 1) guardia (database giusto e tabelle vuote), prima di tutto; 2) lettura di Mongo (SOLO lettura);
// 3) i piani (funzioni pure che decidono cosa si importa e cosa si scarta); 4) una sola transazione che scrive
// tutte le tabelle; 5) conteggio delle righe in MySQL e confronto con quelle previste; 6) COMMIT o ROLLBACK.
// Se qualcosa va storto, ROLLBACK: il database resta vuoto e si può rilanciare subito.
// Stampa solo numeri e nomi di tabella: mai dati degli utenti.

const { assertImportTarget } = require("./guard");
const { findCountMismatches } = require("./check");
const { planUsers } = require("./users");
const { planChatrooms } = require("./chatrooms");
const { planParticipations } = require("./participations");
const { planChannels } = require("./channels");
const { planInvitations } = require("./invitations");
const { planMessages } = require("./messages");
const { writeImport } = require("./writer");

const TABLES = ["users", "chatrooms", "participations", "channels", "invitations", "messages", "message_media"];

const countTables = async (connection) => {
  const counts = {};
  for (const table of TABLES) {
    const [[row]] = await connection.query("SELECT COUNT(*) AS n FROM " + table);
    counts[table] = row.n;
  }
  return counts;
};

const sum = (object) => Object.values(object).reduce((total, n) => total + n, 0);

// readData: una funzione async che restituisce { users, chatrooms, channels, invitations, messages } (liste di
// documenti di Mongo). Si legge DOPO la guardia. options.commit: true = COMMIT, altrimenti ROLLBACK.
const runImport = async (connection, readData, options = {}) => {
  // 1. La guardia, per prima: il database deve essere message_api_import e le 7 tabelle vuote.
  const [[db]] = await connection.query("SELECT DATABASE() AS name");
  assertImportTarget(db.name, await countTables(connection));

  // 2. Lettura di Mongo (solo lettura).
  const data = await readData();

  // 3. I piani, nell'ordine delle dipendenze.
  const users = planUsers(data.users);
  const userIds = new Set(users.toImport.map((u) => u.mongoId));
  const chatrooms = planChatrooms(data.chatrooms, userIds);
  const chatroomIds = new Set(chatrooms.toImport.map((c) => c.mongoId));
  const participations = planParticipations(data.chatrooms, userIds, chatroomIds);
  const channels = planChannels(data.channels, chatroomIds);
  const channelIds = new Set(channels.toImport.map((c) => c.mongoId));
  const allChannelIds = new Set(data.channels.map((c) => String(c._id)));
  const invitations = planInvitations(data.invitations, userIds, chatroomIds);
  const messages = planMessages(data.messages, userIds, channelIds, allChannelIds);

  const plans = {
    users: users.toImport,
    chatrooms: chatrooms.toImport,
    participations: participations.toImport,
    channels: channels.toImport,
    invitations: invitations.toImport,
    messages: messages.toImport,
  };

  const expected = {
    users: plans.users.length,
    chatrooms: plans.chatrooms.length,
    participations: plans.participations.length,
    channels: plans.channels.length,
    invitations: plans.invitations.length,
    messages: plans.messages.length,
    message_media: plans.messages.reduce((total, m) => total + m.media.length, 0),
  };

  const discarded = {
    users: users.discarded,
    chatrooms: chatrooms.discarded,
    participations: participations.discarded,
    channels: channels.discarded,
    invitations: invitations.discarded,
    messages: messages.discarded,
  };

  // 4-6. Una sola transazione: se qualcosa fallisce, tutto torna com'era.
  await connection.beginTransaction();
  try {
    await writeImport(connection, plans);

    const actual = await countTables(connection);
    const mismatches = findCountMismatches(expected, actual);

    if (mismatches.length > 0) {
      throw new Error("I conteggi non tornano per queste tabelle: " + mismatches.join(", "));
    }

    if (options.commit) {
      await connection.commit();
    } else {
      await connection.rollback();
    }

    return { committed: options.commit === true, expected, actual, discarded };
  } catch (err) {
    await connection.rollback();
    throw err;
  }
};

// Legge Mongo (solo find e countDocuments). Restituisce i documenti e i totali.
const readMongo = async () => {
  const model = (name) => require("../../config/database/" + name);
  const data = {
    users: await model("users").find({}).lean(),
    chatrooms: await model("chatrooms").find({}).lean(),
    channels: await model("channels").find({}).lean(),
    invitations: await model("invitations").find({}).lean(),
    messages: await model("messages").find({}).lean(),
  };
  return data;
};

const mongoTotals = async () => {
  const model = (name) => require("../../config/database/" + name);
  return {
    users: await model("users").countDocuments({}),
    chatrooms: await model("chatrooms").countDocuments({}),
    channels: await model("channels").countDocuments({}),
    invitations: await model("invitations").countDocuments({}),
    messages: await model("messages").countDocuments({}),
  };
};

const main = async () => {
  const path = require("node:path");
  process.loadEnvFile(path.join(__dirname, "..", "..", ".env"));
  const mongoose = require("mongoose");
  const mysql = require("mysql2/promise");

  const commit = process.argv.includes("--commit");
  // timezone: 'Z' solo qui, nella connessione dello script (non nel pool di Message-api): le date di Mongo sono istanti
  // in UTC e nel DATETIME devono finire come UTC.
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: process.env.DB_PORT,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.IMPORT_DATABASE || "message_api_import",
    timezone: "Z",
  });

  let before;
  try {
    const result = await runImport(
      connection,
      async () => {
        await mongoose.connect(process.env.DB_ACCESS_STRING);
        before = await mongoTotals();
        return readMongo();
      },
      { commit }
    );

    const after = await mongoTotals();
    console.log(commit ? "MODALITA: COMMIT (salvato)" : "MODALITA: PROVA (ROLLBACK, non salvato)");
    console.log("Tabella          previsto  contato in MySQL");
    for (const table of TABLES) console.log(" ", table.padEnd(15), String(result.expected[table]).padStart(8), String(result.actual[table]).padStart(10));
    console.log("Scarti per motivo:", JSON.stringify(result.discarded));
    console.log("Mongo prima:", JSON.stringify(before));
    console.log("Mongo dopo: ", JSON.stringify(after), JSON.stringify(before) === JSON.stringify(after) ? "(uguale)" : "(CAMBIATO durante l'importazione: ricontare)");
  } catch (err) {
    // Si stampa solo il codice o il nostro messaggio, non il testo di MySQL (può contenere i valori delle righe).
    console.log("ERRORE:", err.code ? "codice " + err.code : err.message);
    process.exitCode = 1;
  } finally {
    await connection.end();
    await mongoose.disconnect();
  }
};

if (require.main === module) {
  main();
}

module.exports = { runImport, readMongo, countTables };
