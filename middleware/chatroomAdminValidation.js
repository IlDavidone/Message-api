import { createRequire } from "module";
const require = createRequire(import.meta.url);
const chatroomRepository = require("../repositories/chatroomRepository");

export const chatroomAdminValidation = async (req, res, next) => {
  try {
    req.isAdmin = false;

    const chatroomId = req.params.id;

    if (!chatroomId) {
      return res.status(400).json({ message: "Invalid chatroom id provided" });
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

    if (!isAdmin) {
      return res.status(403).json({
        message:
          "You are not authorized to begin this operation - Not a chatroom admin",
      });
    }

    req.isAdmin = true;

    next();
  } catch (err) {
    console.log(
      "An error occurred while checking whether a user is admin or not: ",
      err.message
    );
    res.status(500).json({ message: "Internal server error" });
  }
};
