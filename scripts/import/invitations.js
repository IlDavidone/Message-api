// importedUserIds e importedChatroomIds sono dei Set con gli _id (testo) di utenti e chatroom che si importano.
// invitation è un invito di Mongo: { _id, chatroomId, creator, recipient, accepted, creationDate, expirationDate, originalMaxAge }.
// Il mittente (creator) NON è un motivo di scarto: in MySQL sender_id può essere NULL.
const getInvitationDiscardReason = (invitation, importedUserIds, importedChatroomIds) => {
  if (!importedChatroomIds.has(invitation.chatroomId)) return "chatroom_non_importata";

  if (!importedUserIds.has(invitation.recipient)) return "destinatario_non_importato";

  if (!(invitation.creationDate instanceof Date && !Number.isNaN(invitation.creationDate.getTime()))) return "data_creazione_mancante";

  return null;
};

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const isValidDate = (value) => value instanceof Date && !Number.isNaN(value.getTime());

// Un id mancante (undefined, null o testo vuoto) diventa null; il resto diventa testo.
const toIdOrNull = (value) => (value === undefined || value === null || value === "" ? null : String(value));

// Decide quali inviti di Mongo si importano e quali no. Non legge e non scrive nessun database:
// riceve l'elenco degli inviti e gli insiemi degli _id di utenti e chatroom importati,
// e restituisce { toImport, discarded } (scarti contati per motivo).
// Il mittente non importato o mancante non scarta l'invito: sender_id diventa null.
// Mongo non ha una data di aggiornamento: updated_at è uguale a created_at.
const planInvitations = (mongoInvitations, importedUserIds, importedChatroomIds) => {
  const discarded = {};
  const discard = (reason) => {
    discarded[reason] = (discarded[reason] || 0) + 1;
  };

  const valid = [];
  for (const invitation of mongoInvitations) {
    const reason = getInvitationDiscardReason(invitation, importedUserIds, importedChatroomIds);

    if (reason) {
      discard(reason);
    } else {
      valid.push(invitation);
    }
  }

  const sorted = [...valid].sort(
    (a, b) => a.creationDate - b.creationDate || compareText(String(a._id), String(b._id))
  );

  const toImport = sorted.map((invitation) => {
    const senderId = toIdOrNull(invitation.creator);

    return {
      mongoId: String(invitation._id),
      chatroomMongoId: invitation.chatroomId,
      senderMongoId: senderId !== null && importedUserIds.has(senderId) ? senderId : null,
      recipientMongoId: invitation.recipient,
      accepted: invitation.accepted === true,
      expirationDate: isValidDate(invitation.expirationDate) ? invitation.expirationDate : null,
      originalMaxAge: Number.isInteger(invitation.originalMaxAge) ? invitation.originalMaxAge : null,
      createdAt: invitation.creationDate,
      updatedAt: invitation.creationDate,
    };
  });

  return { toImport, discarded };
};

module.exports = { getInvitationDiscardReason, planInvitations };
