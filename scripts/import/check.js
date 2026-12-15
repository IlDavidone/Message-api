const tableNames = ["users", "chatrooms", "participations", "channels", "invitations", "messages", "message_media"];

// expected e actual sono due oggetti con i conteggi per tabella, per esempio { users: 10, chatrooms: 5, ... }.
// expected = quante righe ci aspettiamo (dai piani), actual = quante ne ha contate MySQL dopo la scrittura.
// Restituisce l'elenco dei NOMI delle tabelle dove i due conteggi non sono uguali, nell'ordine di tableNames.
// Se tutte le tabelle sono uguali restituisce una lista vuota [].
const findCountMismatches = (expected, actual) => {
  const mismatches = [];

  for (const table of tableNames) {
    // 1. se il conteggio di questa tabella in actual è diverso da quello in expected, aggiungi il nome della tabella
    //    a mismatches (mismatches.push(table)). Attenzione: un conteggio mancante (undefined) o scritto come testo
    //    ("10") conta come differenza.
    if(actual[table] !== expected[table]) mismatches.push(table)
  }

  return mismatches;
};

module.exports = { findCountMismatches };
