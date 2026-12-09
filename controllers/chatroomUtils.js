import { createRequire } from "module";
const require = createRequire(import.meta.url);
const mongoose = require("mongoose");
const cloudinary = require("../config/images/cloudinary");
const User = require("../config/database/users");
const Chatroom = require("../config/database/chatrooms");
const { isValidUploadSource } = require("./uploadValidation");
const chatroomRepository = require("../repositories/chatroomRepository");
const userRepository = require("../repositories/userRepository");
const invitationRepository = require("../repositories/invitationRepository");

export const getUserChatrooms = async (req, res) => {
  try {
    const chatroomsArray = await chatroomRepository.findByUserId(req.user._id);

    res.status(200).json(chatroomsArray);
  } catch (err) {
    console.log(
      "An error occurred while getting a chatroom informations: ",
      err.message
    );
    res.status(500).json({ message: "Internal server error" });
  }
};

export const getChatroomInformations = async (req, res) => {
  try {
    const chatroomName = req.params.name;

    if (!chatroomName) {
      return res.status(400).json({ message: "Provide a valid chatroom name" });
    }

    const existingChatroom = await chatroomRepository.findByName(chatroomName);

    if (!existingChatroom) {
      return res
        .status(404)
        .json({ message: `Chatroom with the name ${chatroomName} not found` });
    }

    const isPartecipant = existingChatroom.partecipants.some(
      (partecipant) => partecipant.id == req.user._id
    );

    if (!existingChatroom.isPublic && !isPartecipant) {
      return res.status(403).json({
        message: "You are not authorized to view this chatroom - Not a partecipant",
      });
    }

    res.status(200).json({
      _id: existingChatroom._id,
      name: existingChatroom.name,
      isPublic: existingChatroom.isPublic,
      partecipants: existingChatroom.partecipants,
      creator: existingChatroom.creator,
      owner: existingChatroom.owner,
      admins: existingChatroom.admins,
      creationDate: existingChatroom.creationDate,
      updateDate: existingChatroom.updateDate,
    });
  } catch (err) {
    console.log(
      "An error occurred while getting a chatroom informations: ",
      err.message
    );
    res.status(500).json({ message: "Internal server error" });
  }
};

export const createChatroom = async (req, res) => {
  try {
    const chatroomName = req.params.name;

    if (!chatroomName) {
      return res.status(400).json({ message: "Provide a valid chatroom name" });
    }

    const user = await userRepository.findById(req.user._id);

    if (!user) {
      return res
        .status(404)
        .json({ message: "Invalid token credentials, please log in again" });
    }

    const chatroom = await chatroomRepository.create(user, chatroomName);

    res.status(201).json({
      name: chatroom.name,
      isPublic: chatroom.isPublic,
      partecipants: chatroom.partecipants,
      creator: chatroom.creator,
      owner: chatroom.owner,
      admins: chatroom.admins,
      creationDate: chatroom.creationDate,
      updateDate: chatroom.updateDate,
    });
  } catch (err) {
    if (err.code === "DUPLICATE_CHATROOM") {
      return res.status(409).json({ message: "Chatroom name already taken" });
    }

    console.log("An error occurred while creating a chatroom: ", err.message);
    res.status(500).json({ message: "Internal server error" });
  }
};

export const deleteChatroom = async (req, res) => {
  try {
    const chatroomName = req.params.name;

    if (!chatroomName) {
      return res
        .status(400)
        .json({ message: "The provided chatroom name is invalid" });
    }

    const existingChatroom = await Chatroom.findOne({
      name: { $regex: `^${chatroomName}$`, $options: "i" },
    });

    if (!existingChatroom) {
      return res.status(404).json({ message: "Chatroom not found" });
    }

    const user = await User.findById(req.user._id);

    if (existingChatroom.owner != user._id) {
      return res.status(403).json({
        message: "You are not authorized to delete this chatroom",
      });
    }

    Chatroom.deleteOne({ name: { $regex: `^${chatroomName}$`, $options: "i" } })
      .then(console.log(`${chatroomName} deleted`))
      .catch((err) => {
        console.log(
          `An error occurred during ${chatroomName} chatroom deletion: `,
          err.message
        );
      });

    res.status(200).json({ message: `${chatroomName} has been deleted` });
  } catch (err) {
    console.log(
      "An error occurred during chatroom deletion process: ",
      err.message
    );
    res.status(500).json({ message: "Internal server error" });
  }
};

const changeChatroomOwner = async (req, res) => {
  const chatroomId = req.params.id;
  const ownerUsername = req.body.owner;

  if (!chatroomRepository.isValidId(chatroomId)) {
    return res
      .status(400)
      .json({ message: "The provided chatroom id is invalid" });
  }

  const chatroom = await chatroomRepository.findById(chatroomId);

  if (!chatroom) {
    return res
      .status(404)
      .json({ message: `No chatroom with the provided id found` });
  }

  if (String(chatroom.owner) !== String(req.user._id)) {
    return res.status(403).json({
      message: "You are not authorized to change the chatroom owner",
    });
  }

  const newOwner = await userRepository.findByUsername(ownerUsername);

  if (!newOwner) {
    return res
      .status(404)
      .json({ message: "No user found with the provided username" });
  }

  const isParticipant = chatroom.partecipants.some(
    (partecipant) => String(partecipant.id) === String(newOwner._id)
  );

  if (!isParticipant) {
    return res.status(400).json({
      message: "The new owner must be a partecipant of the chatroom",
    });
  }

  const updatedChatroom = await chatroomRepository.changeOwner(
    chatroom._id,
    newOwner._id
  );

  res.status(200).json(updatedChatroom);
};

const changeChatroomProperties = async (req, res) => {
  const chatroomId = req.params.id;
  const { name, isPublic, image } = req.body;

  if (!chatroomRepository.isValidId(chatroomId)) {
    return res
      .status(400)
      .json({ message: "The provided chatroom id is invalid" });
  }

  const chatroom = await chatroomRepository.findById(chatroomId);

  if (!chatroom) {
    return res
      .status(404)
      .json({ message: `No chatroom with the provided id found` });
  }

  if (String(chatroom.owner) !== String(req.user._id)) {
    return res.status(403).json({
      message: "You are not authorized to update this chatroom - Only the owner can",
    });
  }

  const fields = {};

  if (name !== undefined) {
    if (typeof name !== "string" || name.trim() === "") {
      return res
        .status(400)
        .json({ message: "The provided chatroom name is invalid" });
    }

    const sameName = await chatroomRepository.findByName(name);

    if (sameName && String(sameName._id) !== String(chatroom._id)) {
      return res.status(409).json({
        message: "A chatroom with the provided name already exists",
      });
    }

    fields.name = name;
  }

  if (isPublic !== undefined) {
    if (typeof isPublic !== "boolean") {
      return res
        .status(400)
        .json({ message: "The provided isPublic value is invalid" });
    }

    fields.isPublic = isPublic;
  }

  if (image) {
    if (!isValidUploadSource(image)) {
      return res.status(400).json({ message: "Invalid image source provided" });
    }

    const upload = await cloudinary.uploader.upload(image);
    fields.image = upload.secure_url;
  }

  try {
    const updatedChatroom = await chatroomRepository.update(
      chatroom._id,
      fields
    );

    res.status(200).json(updatedChatroom);
  } catch (err) {
    if (err.code === "DUPLICATE_CHATROOM") {
      return res.status(409).json({
        message: "A chatroom with the provided name already exists",
      });
    }

    throw err;
  }
};

export const updateChatroom = async (req, res) => {
  try {
    const chatroomId = req.params.id;
    const { name, isPublic, owner, image } = req.body;

    if (!chatroomId) {
      return res
        .status(400)
        .json({ message: "The provided chatroom id is invalid" });
    }

    if (owner && name === undefined && isPublic === undefined && !image) {
      return await changeChatroomOwner(req, res);
    }

    if (!owner) {
      return await changeChatroomProperties(req, res);
    }

    let chatroomProperties = await Chatroom.findById(chatroomId);

    if (!chatroomProperties) {
      return res
        .status(404)
        .json({ message: `No chatroom with the provided id found` });
    }

    if (chatroomProperties.owner != req.user._id) {
      return res.status(403).json({
        message: "You are not authorized to update this chatroom - Only the owner can",
      });
    }

    let checkIfNameExists = await Chatroom.findOne({
      _id: { $ne: chatroomProperties._id },
      name: { $regex: `^${name}$`, $options: "i" },
    });

    if (checkIfNameExists) {
      return res.status(409).json({
        message: "A chatroom with the provided name already exists",
      });
    }

    chatroomProperties.name = name;

    if (isPublic !== undefined) {
      chatroomProperties.isPublic = isPublic;
    }

    if (owner) {
      if (chatroomProperties.owner != req.user._id) {
        return res.status(403).json({
          message: "You are not authorized to change the chatroom owner",
        });
      }

      const newOwner = await User.findOne({
        username: { $regex: `^${owner}$`, $options: "i" },
      });

      if (!newOwner) {
        return res
          .status(404)
          .json({ message: "No user found with the provided username" });
      }

      const isParticipant = chatroomProperties.partecipants.some(
        (partecipant) => partecipant.id == newOwner.id
      );

      if (!isParticipant) {
        return res.status(400).json({
          message: "The new owner must be a partecipant of the chatroom",
        });
      }

      chatroomProperties.owner = newOwner._id;
    }

    let chatroomImage = "";

    if (image) {
      if (!isValidUploadSource(image)) {
        return res
          .status(400)
          .json({ message: "Invalid image source provided" });
      }

      const upload = await cloudinary.uploader.upload(image);
      chatroomImage = upload.secure_url;
    }

    const updatedChatroom = await Chatroom.findByIdAndUpdate(
      chatroomProperties._id,
      {
        name: chatroomProperties.name,
        isPublic: chatroomProperties.isPublic,
        owner: chatroomProperties.owner,
        image: chatroomImage,
        updateDate: Date.now(),
      },
      { new: true }
    );

    res.status(200).json(updatedChatroom);
  } catch (err) {
    console.log("An error occurred while updating a chatroom: ", err.message);
    res.status(500).json({ message: "Internal server error" });
  }
};

export const addAdminToChatroom = async (req, res) => {
  try {
    const { name } = req.body;
    const chatroomName = req.params.name;

    if (!name) {
      return res
        .status(400)
        .json({ message: "The provided admin username is invalid" });
    }

    if (!chatroomName) {
      return res
        .status(400)
        .json({ message: "The provided chatroom name is invalid" });
    }

    const existingUser = await userRepository.findByUsername(name);

    if (!existingUser) {
      return res
        .status(404)
        .json({ message: `No entry found with ${name} name` });
    }

    const existingChatroom = await chatroomRepository.findByName(chatroomName);

    if (!existingChatroom) {
      return res
        .status(404)
        .json({ message: `No entry found with ${chatroomName} chatroom name` });
    }

    if (existingChatroom.owner != req.user._id) {
      return res.status(403).json({
        message: "You are not authorized to add an admin to this chatroom",
      });
    }

    let adminArray = existingChatroom.admins;

    const checkIfAdminExists = adminArray.find(
      (admin) => admin.username.toLowerCase() === name.toLowerCase()
    );

    if (checkIfAdminExists != undefined) {
      return res
        .status(409)
        .json({ message: "The selected admin already exists" });
    }

    let partecipantsArray = existingChatroom.partecipants;

    const checkIfPartecipantExists = partecipantsArray.find(
      (user) => user.username.toLowerCase() === name.toLowerCase()
    );

    if (checkIfPartecipantExists === undefined) {
      return res.status(400).json({
        message: "The selected user isn't a partecipant of this chatroom",
      });
    }

    const added = await chatroomRepository.addAdmin(existingChatroom._id, existingUser);

    if (!added) {
      return res.status(400).json({
        message: "The selected user isn't a partecipant of this chatroom",
      });
    }

    const updatedChatroom = await chatroomRepository.findByName(existingChatroom.name);

    res.status(200).json({ updatedChatroom });
  } catch (err) {
    console.log(
      "An error occurred while adding an admin to a chatroom: ",
      err.message
    );
    res.status(500).json({ message: "Internal server error" });
  }
};

export const removeAdminInChatroom = async (req, res) => {
  try {
    const { name } = req.body;
    const chatroomName = req.params.name;

    if (!name) {
      return res
        .status(400)
        .json({ message: "The provided admin username is invalid" });
    }

    if (!chatroomName) {
      return res
        .status(400)
        .json({ message: "The provided chatroom name is invalid" });
    }

    const existingUser = await userRepository.findByUsername(name);

    if (!existingUser) {
      return res
        .status(404)
        .json({ message: `No entry found with ${name} name` });
    }

    const existingChatroom = await chatroomRepository.findByName(chatroomName);

    if (!existingChatroom) {
      return res
        .status(404)
        .json({ message: `No entry found with ${chatroomName} chatroom name` });
    }

    if (existingChatroom.owner != req.user._id) {
      return res.status(403).json({
        message: "You are not authorized to remove an admin from this chatroom",
      });
    }

    if (existingChatroom.owner == existingUser._id) {
      return res
        .status(409)
        .json({ message: "The owner cannot be removed from the admins" });
    }

    let adminArray = existingChatroom.admins;

    const checkIfAdminExists = adminArray.find(
      (admin) => admin.username.toLowerCase() === name.toLowerCase()
    );

    if (checkIfAdminExists === undefined) {
      return res
        .status(400)
        .json({ message: "The selected admin doesn't exist" });
    }

    const removed = await chatroomRepository.removeAdmin(existingChatroom._id, existingUser._id);

    if (!removed) {
      return res
        .status(400)
        .json({ message: "The selected admin doesn't exist" });
    }

    const updatedChatroom = await chatroomRepository.findByName(existingChatroom.name);

    res.status(200).json({ updatedChatroom });
  } catch (err) {
    console.log(
      "An error occurred while removing an admin from a chatroom: ",
      err.message
    );
    res.status(500).json({ message: "Internal server error" });
  }
};

export const sendPartecipantInvitation = async (req, res) => {
  try {
    const chatroomName = req.params.name;
    const userId = req.params.id;

    if (!chatroomName) {
      return res
        .status(400)
        .json({ message: "The provided chatroom name is invalid" });
    }

    if (!userId || !chatroomRepository.isValidId(userId)) {
      return res
        .status(400)
        .json({ message: "The provided user id is invalid" });
    }

    const existingUser = await userRepository.findById(userId);

    if (!existingUser) {
      return res
        .status(404)
        .json({ message: `No user found with id ${userId}` });
    }

    const existingChatroom = await chatroomRepository.findByName(chatroomName);

    if (!existingChatroom) {
      return res
        .status(404)
        .json({ message: `No entry found with ${chatroomName} chatroom name` });
    }

    const requesterId = String(req.user._id);
    const isOwner = String(existingChatroom.owner) === requesterId;
    const isAdmin = existingChatroom.admins.some(
      (admin) => String(admin.id) === requesterId
    );

    if (!isOwner && !isAdmin) {
      return res.status(403).json({
        message: "You are not authorized to invite users to this chatroom",
      });
    }

    if (String(existingUser._id) === requesterId) {
      return res.status(400).json({
        message: "You cannot invite yourself to a chatroom",
      });
    }

    const isAlreadyParticipant = existingChatroom.partecipants.some(
      (partecipant) => String(partecipant.id) === String(existingUser._id)
    );

    if (isAlreadyParticipant) {
      return res.status(409).json({
        message: "The user is already a partecipant of this chatroom",
      });
    }

    const pendingInvitation = await invitationRepository.findPending(
      existingChatroom._id,
      existingUser._id
    );

    if (pendingInvitation) {
      return res.status(409).json({
        message: "The user already has a pending invitation to this chatroom",
      });
    }

    const invitation = await invitationRepository.insert({
      chatroomId: existingChatroom._id,
      creator: req.user._id,
      recipient: existingUser._id,
    });

    res.status(201).json({
      id: invitation._id,
      chatroomId: invitation.chatroomId,
      creator: invitation.creator,
      recipient: invitation.recipient,
      accepted: invitation.accepted,
      creationDate: invitation.creationDate,
    });
  } catch (err) {
    console.log("An error occurred while sending an invitation: ", err.message);
    res.status(500).json({ message: "Internal server error" });
  }
};
