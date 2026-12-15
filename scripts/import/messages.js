// importedChannelIds: Set con gli _id (testo) dei canali che si importano.
// allChannelIds: Set con gli _id (testo) di tutti i canali che esistono su Mongo (anche quelli che non si importano).
// message è un messaggio di Mongo: { _id, sender, toChatroom, recipient, text, media, createdAt }.
// Il mittente NON è un motivo di scarto: se non è importato, user_id sarà NULL.
const getMessageDiscardReason = (message, importedChannelIds, allChannelIds) => {
  // 1. il messaggio non è per la chatroom: toChatroom vale false (solo false: se manca o è true va bene) -> "non_per_la_chatroom"
  if(message.toChatroom === false) return "non_per_la_chatroom";

  // 2. recipient (l'_id del canale) manca, oppure non è un canale che esiste su Mongo -> "canale_inesistente"
  if(!message.recipient || !allChannelIds.has(message.recipient)) return "canale_inesistente";

  // 3. il canale esiste ma non è tra quelli che si importano -> "canale_non_importato"
  if(!importedChannelIds.has(message.recipient)) return "canale_non_importato";

  // 4. data di creazione (createdAt) mancante o non valida (non è un Date, oppure è un Date "Invalid") -> "data_creazione_mancante"
  if (!(message.createdAt instanceof Date && !Number.isNaN(message.createdAt.getTime()))) return "data_creazione_mancante";

  // 5. testo più lungo di 65535 byte (si contano i byte: Buffer.byteLength(testo)), oppure un indirizzo in media
  //    più lungo di 500 caratteri -> "valore_troppo_lungo"
  if(typeof message.text === "string" && Buffer.byteLength(message.text) > 65535) return "valore_troppo_lungo";

  if (Array.isArray(message.media)) {
    for (const url of message.media) {
      if(typeof url === "string" && url.length > 500) return "valore_troppo_lungo";
    }
  }

  return null; // nessun problema: il messaggio si importa
};

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Decide quali messaggi di Mongo si importano e quali no. Non legge e non scrive nessun database:
// riceve l'elenco dei messaggi e gli insiemi degli _id (testo) di utenti importati, canali importati e di tutti i canali,
// e restituisce { toImport, discarded } (scarti contati per motivo).
// Il mittente non importato o mancante non scarta il messaggio: userMongoId diventa null.
// Il testo mancante diventa "" (text è NOT NULL); da media si tengono solo gli indirizzi (testo non vuoto), nell'ordine.
const planMessages = (mongoMessages, importedUserIds, importedChannelIds, allChannelIds) => {
  const discarded = {};
  const discard = (reason) => {
    discarded[reason] = (discarded[reason] || 0) + 1;
  };

  const valid = [];
  for (const message of mongoMessages) {
    const reason = getMessageDiscardReason(message, importedChannelIds, allChannelIds);

    if (reason) {
      discard(reason);
    } else {
      valid.push(message);
    }
  }

  const sorted = [...valid].sort(
    (a, b) => a.createdAt - b.createdAt || compareText(String(a._id), String(b._id))
  );

  const toImport = sorted.map((message) => ({
    mongoId: String(message._id),
    channelMongoId: message.recipient,
    userMongoId: importedUserIds.has(message.sender) ? message.sender : null,
    text: typeof message.text === "string" ? message.text : "",
    media: Array.isArray(message.media) ? message.media.filter((url) => typeof url === "string" && url !== "") : [],
    createdAt: message.createdAt,
  }));

  return { toImport, discarded };
};

module.exports = { getMessageDiscardReason, planMessages };
