const getUserDiscardReason = (user) => {
  const columns = [user.username, user.email, user.passwordSalt, user.passwordHash, user.profilePicture]; 

  if (typeof user.username !== "string" || user.username === "") return "username_mancante";

  if (typeof user.email !== "string" || user.email === "") return "email_mancante";

  if (typeof user.passwordSalt !== "string" || user.passwordSalt === "") return "password_salt_mancante";

  if (typeof user.passwordHash !== "string" || user.passwordHash === "") return "password_hash_mancante";

  if (!(user.creationDate instanceof Date && !Number.isNaN(user.creationDate.getTime()))) return "data_creazione_mancante";

  for (let i = 0; i < columns.length; i++) {
    if(typeof columns[i] === "string" && columns[i].length > 255) return "valore_troppo_lungo";
  };

  return null; // nessun problema: l'utente si importa
};

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Decide quali utenti di Mongo si importano e quali no. Non legge e non scrive nessun database:
// riceve l'elenco degli utenti e restituisce { toImport, discarded } (scarti contati per motivo).
const planUsers = (mongoUsers) => {
  const discarded = {};
  const discard = (reason) => {
    discarded[reason] = (discarded[reason] || 0) + 1;
  };

  const valid = [];
  for (const user of mongoUsers) {
    const reason = getUserDiscardReason(user);

    if (reason) {
      discard(reason);
    } else {
      valid.push(user);
    }
  }

  // Tra i duplicati (username o email, senza distinguere le maiuscole) si tiene il primo per data, a parità per _id.
  const sorted = [...valid].sort(
    (a, b) => a.creationDate - b.creationDate || compareText(String(a._id), String(b._id))
  );

  const usernames = new Set();
  const emails = new Set();
  const toImport = [];

  for (const user of sorted) {
    const usernameKey = user.username.toLowerCase();
    const emailKey = user.email.toLowerCase();

    if (usernames.has(usernameKey)) {
      discard("username_duplicato");
      continue;
    }

    if (emails.has(emailKey)) {
      discard("email_duplicata");
      continue;
    }

    usernames.add(usernameKey);
    emails.add(emailKey);

    toImport.push({
      mongoId: String(user._id),
      username: user.username,
      email: user.email,
      passwordSalt: user.passwordSalt,
      passwordHash: user.passwordHash,
      profilePicture: typeof user.profilePicture === "string" ? user.profilePicture : null,
      isAdmin: user.admin === true,
      isVerified: user.verification === true,
      createdAt: user.creationDate,
    });
  }

  return { toImport, discarded };
};

module.exports = { getUserDiscardReason, planUsers };
