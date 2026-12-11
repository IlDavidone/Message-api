const toMysqlId = (id) => {
  if (typeof id === "number" && Number.isInteger(id) && id > 0) {
    return id;
  }

  if (typeof id === "string" && /^\d+$/.test(id)) {
    let numId = Number(id);
    
    if(numId > 0) {
      return numId;
    } else {
      return null;
    }
  }

  return null;
};

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

module.exports = { toMysqlId, escapeRegex };
