import { createRequire } from "module";
const require = createRequire(import.meta.url);
const channelRepository = require("../repositories/channelRepository");
const chatroomRepository = require("../repositories/chatroomRepository");

export const getAllChatroomChannels = async (req, res) => {
  try {
    const chatroomId = req.params.id;

    if (!chatroomId) {
      return res.status(400).json({ message: "Invalid chatroom id provided" });
    }

    const existingChannels = await channelRepository.findByChatroomId(chatroomId);

    res.status(200).json({ existingChannels });
  } catch (err) {
    console.log("An error occurred while fetching a channel: ", err.message);
    res.status(500).json({ message: "Internal server error" });
  }
};

export const getAllPublicChatroomChannels = async (req, res) => {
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
        .json({ message: "No chatroom with provided id found" });
    }

    if (!isParticipant) {
      return res.status(403).json({
        message: "You are not authorized to fetch channels - Not a partecipant",
      });
    }

    const existingPublicChannels = await channelRepository.findPublicByChatroomId(chatroomId);

    res.status(200).json({ existingPublicChannels });
  } catch (err) {
    console.log(
      "An error occurred while fetching a public channel: ",
      err.message
    );
    res.status(500).json({ message: "Internal server error" });
  }
};

export const createChannel = async (req, res) => {
  try {
    const chatroomId = req.params.id;
    const channelName = req.params.name;

    if (!chatroomId) {
      return res.status(400).json({ message: "Invalid chatroom id provided" });
    }

    if (!channelName) {
      return res.status(400).json({ message: "Invalid channel name provided" });
    }

    let channelInsertion;

    try {
      channelInsertion = await channelRepository.insert(chatroomId, {
        name: channelName,
        forAdmin: false, //temporary hardcoded value
      });
    } catch (err) {
      if (err.code === "DUPLICATE_CHANNEL") {
        return res.status(409).json({
          message: "A channel with the provided name already exists in this chatroom",
        });
      }

      throw err;
    }

    res.status(201).json({ channelInsertion });
  } catch (err) {
    console.log("An error occurred while creating a channel: ", err.message);
    res.status(500).json({ message: "Internal server error" });
  }
};

export const deleteChannel = async (req, res) => {
  try {
    const chatroomId = req.params.id;
    const channelName = req.params.name;

    if (!chatroomId || !chatroomRepository.isValidId(chatroomId)) {
      return res
        .status(400)
        .json({ message: "The provided chatroom id is not valid" });
    }

    if (!channelName) {
      return res
        .status(400)
        .json({ message: "The provided channel name is not valid" });
    }

    const existingChatroom = await chatroomRepository.findById(chatroomId);

    if (!existingChatroom) {
      return res
        .status(404)
        .json({ message: "No chatroom found with provided id" });
    }

    const existingChannel = await channelRepository.findByName(
      chatroomId,
      channelName
    );

    if (!existingChannel) {
      return res
        .status(404)
        .json({ message: "No channel found with provided id" });
    }

    const deleted = await channelRepository.remove(existingChannel._id);

    if (!deleted) {
      return res
        .status(404)
        .json({ message: "No channel found with provided id" });
    }

    res.status(200).json({
      message: "The channel has been deleted successfully!",
      existingChannel,
    });
  } catch (err) {
    console.log("An error occurred while deleting a channel: ", err.message);
    res.status(500).json({ message: "Internal server error" });
  }
};

export const editChannel = async (req, res) => {
  try {
    const { channelName, forAdmin } = req.body;
    const chatroomId = req.params.id;
    const channel = req.params.name;

    const fields = {};

    if (channelName !== undefined) {
      if (typeof channelName !== "string" || channelName.trim() === "") {
        return res
          .status(400)
          .json({ message: "The provided channel name is not valid" });
      }

      fields.name = channelName;
    }

    if (typeof forAdmin === "boolean") {
      fields.forAdmin = forAdmin;
    }

    if (Object.keys(fields).length === 0) {
      return res
        .status(400)
        .json({ message: "Please choose one or more parameters to update" });
    }

    if (!chatroomId || !chatroomRepository.isValidId(chatroomId)) {
      return res
        .status(400)
        .json({ message: "The provided chatroom id is not valid" });
    }

    if (!channel) {
      return res
        .status(400)
        .json({ message: "The provided channel name is not valid" });
    }

    const existingChatroom = await chatroomRepository.findById(chatroomId);

    if (!existingChatroom) {
      return res
        .status(404)
        .json({ message: "No chatroom found with provided id" });
    }

    const existingChannel = await channelRepository.findByName(
      chatroomId,
      channel
    );

    if (!existingChannel) {
      return res
        .status(404)
        .json({ message: "No channel found with provided id" });
    }

    let updatedChannel;

    try {
      updatedChannel = await channelRepository.update(
        existingChannel._id,
        fields
      );
    } catch (err) {
      if (err.code === "DUPLICATE_CHANNEL") {
        return res.status(409).json({
          message: "A channel with the provided name already exists in this chatroom",
        });
      }

      throw err;
    }

    if (!updatedChannel) {
      return res
        .status(404)
        .json({ message: "No channel found with provided id" });
    }

    res.status(200).json({ updatedChannel });
  } catch (err) {
    console.log("An error occurred while editing a channel: ", err.message);
    res.status(500).json({ message: "Internal server error" });
  }
};
