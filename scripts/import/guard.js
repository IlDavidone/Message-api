const assertImportTarget = (databaseName, rowCounts) => {
  const tableNames = ["users", "chatrooms", "participations", "channels", "invitations", "messages", "message_media"];
  if(databaseName !== "message_api_import") throw new Error("Database name must be: message_api_import");
  
  for (let i = 0; i < tableNames.length; i++) {
    if(rowCounts[tableNames[i]] !== 0) {
        throw new Error("This table has an invalid row count:" + tableNames[i]);
    }
  }
};

module.exports = { assertImportTarget };