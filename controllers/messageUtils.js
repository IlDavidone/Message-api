import { createRequire } from "module";
const require = createRequire(import.meta.url);
const mongoose = require("mongoose");
const Message = require("../config/database/messages");
const Chatroom = require("../config/database/chatrooms");
const Channel = require("../config/database/channels");
const chatroomRepository = require("../repositories/chatroomRepository");
const channelRepository = require("../repositories/channelRepository");
const messageRepository = require("../repositories/messageRepository");
const cloudinary = require("../config/images/cloudinary");
const { isValidUploadSource } = require("./uploadValidation");

export const sendMessages = async (req, res) => {
  try {
    let { text, media } = req.body;
    const chatroomId = req.params.id;
    const channelName = req.params.name;

    if (!text && !media) {
      return res
        .status(400)
        .json({ message: "No message parameters provided" });
    }

    if (!chatroomId) {
      return res.status(400).json({ message: "Invalid chatroom id provided" });
    }

    if (!channelName) {
      return res.status(400).json({ message: "Invalid channel name provided" });
    }

    const existingChatroom = await chatroomRepository.findById(chatroomId);

    if (!existingChatroom) {
      return res
        .status(404)
        .json({ message: "No chatroom found with provided" });
    }

    const existingChannel = await channelRepository.findByName(
      existingChatroom._id,
      channelName
    );

    if (!existingChannel) {
      return res
        .status(404)
        .json({ message: "No existing channel found within this chatroom" });
    }

    let mediaUrlArray = [];

    if (media) {
      for (let i = 0; i < media.length; i++) {
        if (!isValidUploadSource(media[i])) {
          return res
            .status(400)
            .json({ message: "Invalid media source provided" });
        }
      }

      for (let i = 0; i < media.length; i++){
        const upload = await cloudinary.uploader.upload(media[i]);
        mediaUrlArray.push(upload.secure_url);
      }
    }

    const messageInsertion = await messageRepository.insert(
      existingChannel._id,
      { senderId: req.user._id, text: text, media: mediaUrlArray }
    );

    res.status(201).json({ messageInsertion });
  } catch (err) {
    console.log("An error occurred while sending a message: ", err.message);
    res.status(500).json({ message: "Internal server error" });
  }
};

export const fetchAllMessages = async (req, res) => {
  try {
    const chatroomId = req.params.id;
    const channelName = req.params.name;

    if (!chatroomId) {
      return res.status(400).json({ message: "Invalid chatroom id provided" });
    }

    if (!channelName) {
      return res.status(400).json({ message: "Invalid channel name provided" });
    }

    const existingChatroom = await chatroomRepository.findById(chatroomId);

    if (!existingChatroom) {
      return res
        .status(404)
        .json({ message: "No chatroom found with provided" });
    }

    const existingChannel = await channelRepository.findByName(
      existingChatroom._id,
      channelName
    );

    if (!existingChannel) {
      return res
        .status(404)
        .json({ message: "No existing channel found within this chatroom" });
    }

    const messages = await messageRepository.findByChannelId(existingChannel._id);

    res.status(200).json({ messages });
  } catch (err) {
    console.log("An error occurred while fetching a message: ", err.message);
    res.status(500).json({ message: "Internal server error" });
  }
};

export const fetchPaginatedMessages = async (req, res) => {
  try {
    const { page = 1, limit = 10 } = req.query;
    const chatroomId = req.params.id;
    const channelName = req.params.name;

    const pageNumber = Number(page);
    const limitNumber = Number(limit);

    if (!chatroomId) {
      return res.status(400).json({ message: "Invalid chatroom id provided" });
    }

    if (!channelName) {
      return res.status(400).json({ message: "Invalid channel name provided" });
    }

    if (!Number.isInteger(pageNumber) || pageNumber < 1) {
      return res.status(400).json({ message: "Invalid page parameter provided" });
    }

    if (!Number.isInteger(limitNumber) || limitNumber < 1 || limitNumber > 100) {
      return res.status(400).json({ message: "Invalid limit parameter provided" });
    }

    const existingChatroom = await chatroomRepository.findById(chatroomId);

    if (!existingChatroom) {
      return res
        .status(404)
        .json({ message: "No chatroom found with provided" });
    }

    const existingChannel = await channelRepository.findByName(
      existingChatroom._id,
      channelName
    );

    if (!existingChannel) {
      return res.status(404).json({
        message: "No existing channel found within this chatroom",
      });
    }

    const messages = await messageRepository.findPageByChannelId(
      existingChannel._id,
      { page: pageNumber, limit: limitNumber }
    );

    const messagesCount = await messageRepository.countByChannelId(
      existingChannel._id
    );

    res.status(200).json({
      messages,
      totalPages: Math.ceil(messagesCount / limitNumber),
      currentPage: pageNumber,
    });
  } catch (err) {
    console.log("An error occurred while fetching a message: ", err.message);
    res.status(500).json({ message: "Internal server error" });
  }
};

export const removeMessage = async (req, res) => {
  try {
    const messageId = req.params.id;

    if (!messageId || !messageRepository.isValidId(messageId)) {
      return res.status(400).json({ message: "Invalid message id format" });
    }

    const existingMessage = await messageRepository.findById(messageId);

    if (!existingMessage) {
      return res
        .status(404)
        .json({ message: "No message found with provided id" });
    }

    if (String(existingMessage.sender) !== String(req.user._id)) {
      const existingChannel = await channelRepository.findById(existingMessage.recipient);

      let isChatroomAdmin = false;
      if (existingChannel) {
        isChatroomAdmin = await chatroomRepository.isAdmin(existingChannel.chatroomId, req.user._id);
      }

      if (!isChatroomAdmin) {
        return res.status(403).json({ message: "Can't remove the message - Not authorized" });
      }
    }

    const removed = await messageRepository.remove(messageId);

    if (!removed) {
      return res.status(500).json({ message: "Internal server error" });
    }

    res.status(200).json({
      message: "The message has been deleted successfully",
      deletedMessage: existingMessage,
    });
  } catch (err) {
    console.log("An error occurred while deleting a message: ", err.message);
    res.status(500).json({ message: "Internal server error" });
  }
};
