// importedUserIds è un Set con gli _id (testo) degli utenti che si importano: .has(valore) dice se un valore c'è.
const getChatroomDiscardReason = (chatroom, importedUserIds) => {
  const columns = [chatroom.name, chatroom.image]
  
  if (typeof chatroom.name !== "string" || chatroom.name === "") return "nome_mancante";

  if (!importedUserIds.has(chatroom.creator)) return "creator_non_importato";

  if (!importedUserIds.has(chatroom.owner)) return "owner_non_importato";

  if (!(chatroom.creationDate instanceof Date && !Number.isNaN(chatroom.creationDate.getTime()))) return "data_creazione_mancante";

  if (!(chatroom.updateDate instanceof Date && !Number.isNaN(chatroom.updateDate.getTime()))) return "data_aggiornamento_mancante";

  for (let i = 0; i < columns.length; i++) {
    if(typeof columns[i] === "string" && columns[i].length > 255) return "valore_troppo_lungo";
  };

  return null;
};

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Decide quali chatroom di Mongo si importano e quali no. Non legge e non scrive nessun database:
// riceve l'elenco delle chatroom e l'insieme degli _id degli utenti importati, e restituisce
// { toImport, discarded } (scarti contati per motivo).
const planChatrooms = (mongoChatrooms, importedUserIds) => {
  const discarded = {};
  const discard = (reason) => {
    discarded[reason] = (discarded[reason] || 0) + 1;
  };

  const valid = [];
  for (const chatroom of mongoChatrooms) {
    const reason = getChatroomDiscardReason(chatroom, importedUserIds);

    if (reason) {
      discard(reason);
    } else {
      valid.push(chatroom);
    }
  }

  // Tra i nomi uguali (senza distinguere le maiuscole) si tiene la prima per data, a parità per _id.
  const sorted = [...valid].sort(
    (a, b) => a.creationDate - b.creationDate || compareText(String(a._id), String(b._id))
  );

  const names = new Set();
  const toImport = [];

  for (const chatroom of sorted) {
    const nameKey = chatroom.name.toLowerCase();

    if (names.has(nameKey)) {
      discard("nome_duplicato");
      continue;
    }

    names.add(nameKey);

    toImport.push({
      mongoId: String(chatroom._id),
      name: chatroom.name,
      isPublic: chatroom.isPublic === true,
      creatorMongoId: chatroom.creator,
      ownerMongoId: chatroom.owner,
      image: typeof chatroom.image === "string" ? chatroom.image : null,
      createdAt: chatroom.creationDate,
      updatedAt: chatroom.updateDate,
    });
  }

  return { toImport, discarded };
};

module.exports = { getChatroomDiscardReason, planChatrooms };
