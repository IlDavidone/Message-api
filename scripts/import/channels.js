// importedChatroomIds è un Set con gli _id (testo) delle chatroom che si importano: .has(valore) dice se un valore c'è.
// channel è un canale di Mongo: { _id, chatroomId, name, forAdmin, creationDate }.
const getChannelDiscardReason = (channel, importedChatroomIds) => {
  if (typeof channel.name !== "string" || channel.name === "") return "nome_mancante";

  if (!importedChatroomIds.has(channel.chatroomId)) return "chatroom_non_importata";

  if (!(channel.creationDate instanceof Date && !Number.isNaN(channel.creationDate.getTime()))) return "data_creazione_mancante";

  if(typeof channel.name === "string" && channel.name.length > 255) return "valore_troppo_lungo";

  return null;
};

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Decide quali canali di Mongo si importano e quali no. Non legge e non scrive nessun database:
// riceve l'elenco dei canali e l'insieme degli _id delle chatroom importate, e restituisce
// { toImport, discarded } (scarti contati per motivo).
const planChannels = (mongoChannels, importedChatroomIds) => {
  const discarded = {};
  const discard = (reason) => {
    discarded[reason] = (discarded[reason] || 0) + 1;
  };

  const valid = [];
  for (const channel of mongoChannels) {
    const reason = getChannelDiscardReason(channel, importedChatroomIds);

    if (reason) {
      discard(reason);
    } else {
      valid.push(channel);
    }
  }

  // Nella stessa chatroom, tra i nomi uguali (senza distinguere le maiuscole) si tiene il primo per data, a parità per _id.
  const sorted = [...valid].sort(
    (a, b) => a.creationDate - b.creationDate || compareText(String(a._id), String(b._id))
  );

  const keys = new Set();
  const toImport = [];

  for (const channel of sorted) {
    const key = channel.chatroomId + "\u0000" + channel.name.toLowerCase();

    if (keys.has(key)) {
      discard("nome_duplicato");
      continue;
    }

    keys.add(key);

    toImport.push({
      mongoId: String(channel._id),
      chatroomMongoId: channel.chatroomId,
      name: channel.name,
      forAdmin: channel.forAdmin === true,
      createdAt: channel.creationDate,
    });
  }

  return { toImport, discarded };
};

module.exports = { getChannelDiscardReason, planChannels };
