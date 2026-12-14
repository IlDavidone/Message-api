// importedUserIds e importedChatroomIds sono dei Set con gli _id (testo) di utenti e chatroom che si importano.
// userId e chatroomId sono testi (o valori mancanti, come undefined o null).
const getParticipationDiscardReason = (userId, chatroomId, importedUserIds, importedChatroomIds) => {
  // 1. la chatroom non è tra quelle importate (si controlla per prima)
  if (!importedChatroomIds.has(chatroomId)) return "chatroom_non_importata";

  // 2. l'utente non è tra quelli importati (se manca, .has(undefined) dà false)
  if (!importedUserIds.has(userId)) return "utente_non_importato";

  return null; // nessun problema: la partecipazione si importa
};

// Un id mancante (undefined, null o testo vuoto) diventa undefined; il resto diventa testo.
const toId = (value) => (value === undefined || value === null || value === "" ? undefined : String(value));

// Costruisce le partecipazioni a partire dalle chatroom di Mongo (partecipants e admins stanno dentro la chatroom).
// Non legge e non scrive nessun database: restituisce { toImport, discarded } (scarti contati per motivo).
// Un admin che non è tra i partecipanti non crea nessuna riga: si scarta il suo ruolo e si conta
// (solo per le chatroom importate: quelle scartate spariscono con tutto il loro contenuto).
const planParticipations = (mongoChatrooms, importedUserIds, importedChatroomIds) => {
  const discarded = {};
  const discard = (reason) => {
    discarded[reason] = (discarded[reason] || 0) + 1;
  };

  const toImport = [];

  for (const chatroom of mongoChatrooms) {
    const chatroomId = String(chatroom._id);
    const partecipants = Array.isArray(chatroom.partecipants) ? chatroom.partecipants : [];
    const admins = Array.isArray(chatroom.admins) ? chatroom.admins : [];

    const adminIds = new Set(admins.map((admin) => toId(admin && admin.id)).filter((id) => id !== undefined));
    const listedIds = new Set();
    const seen = new Set();

    for (const partecipant of partecipants) {
      const userId = toId(partecipant && partecipant.id);

      if (userId !== undefined) {
        listedIds.add(userId);
      }

      const reason = getParticipationDiscardReason(userId, chatroomId, importedUserIds, importedChatroomIds);

      if (reason) {
        discard(reason);
        continue;
      }

      if (seen.has(userId)) {
        discard("partecipazione_duplicata");
        continue;
      }

      seen.add(userId);
      toImport.push({ chatroomMongoId: chatroomId, userMongoId: userId, isAdmin: adminIds.has(userId) });
    }

    if (importedChatroomIds.has(chatroomId)) {
      for (const adminId of adminIds) {
        if (!listedIds.has(adminId)) {
          discard("admin_senza_partecipazione");
        }
      }
    }
  }

  return { toImport, discarded };
};

module.exports = { getParticipationDiscardReason, planParticipations };
