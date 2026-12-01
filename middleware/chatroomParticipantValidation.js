const chatroomRepository = require("../repositories/chatroomRepository");

const chatroomParticipantValidation = async (req, res, next) => {
  try {
    const chatroomId = req.params.id;

    if (!chatroomId) {
      return res.status(400).json({ message: "Invalid chatroom id provided" });
    }

    if (!chatroomRepository.isValidId(chatroomId)) {
      return res.status(400).json({ message: "Invalid chatroom id provided" });
    }

    const isParticipant = await chatroomRepository.isParticipant(chatroomId, req.user._id);

    if (isParticipant === null) {
      return res
        .status(404)
        .json({ message: "No chatroom found with provided id" });
    }

    if (!isParticipant) {
      return res.status(403).json({
        message:
          "You are not authorized to perform this operation - Not a partecipant",
      });
    }

    next();
  } catch (err) {
    console.log(
      "An error occurred while checking chatroom partecipation: ",
      err.message
    );
    res.status(500).json({ message: "Internal server error" });
  }
};

module.exports = { chatroomParticipantValidation };
