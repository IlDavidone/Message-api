const chatroomRepository = require("../repositories/chatroomRepository");
const channelRepository = require("../repositories/channelRepository");

const channelForAdminValidation = async (req, res, next) => {
  try {
    const chatroomId = req.params.id;
    const channelName = req.params.name;

    if (!chatroomId) {
      return res.status(400).json({ message: "Invalid chatroom id provided" });
    }

    if (!channelName) {
      return res.status(400).json({ message: "Invalid channel name provided" });
    }

    if (!chatroomRepository.isValidId(chatroomId)) {
      return res.status(400).json({ message: "Invalid chatroom id provided" });
    }

    const isAdmin = await chatroomRepository.isAdmin(chatroomId, req.user._id);

    if (isAdmin === null) {
      return res
        .status(404)
        .json({ message: "No chatroom found with provided id" });
    }

    const existingChannel = await channelRepository.findByName(chatroomId, channelName);

    if (!existingChannel) {
      return res
        .status(404)
        .json({ message: "No existing channel found within this chatroom" });
    }

    if (!existingChannel.forAdmin) {
      return next();
    }

    if (!isAdmin) {
      return res.status(403).json({
        message:
          "You are not authorized to perform this operation - Not a chatroom admin",
      });
    }

    next();
  } catch (err) {
    console.log(
      "An error occurred while checking channel admin permission: ",
      err.message
    );
    res.status(500).json({ message: "Internal server error" });
  }
};

module.exports = { channelForAdminValidation };
