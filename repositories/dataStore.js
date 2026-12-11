const validStores = ["mongo", "mysql"];

// Legge DATA_STORE ogni volta che un repository viene caricato (i test cambiano store nello stesso file).
const readDataStore = () => {
  const store = process.env.DATA_STORE === undefined ? "mongo" : process.env.DATA_STORE;

  if (!validStores.includes(store)) {
    throw new Error(
      `DATA_STORE non valido: "${store}". Valori ammessi: ${validStores.join(", ")} (se non è impostato vale "mongo").`
    );
  }

  return store;
};

module.exports = { readDataStore };
