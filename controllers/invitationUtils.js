import { createRequire } from "module";
const require = createRequire(import.meta.url);
const User = require("../config/database/users");
const Chatroom = require("../config/database/chatrooms");
const Invitation = require("../config/database/invitations");
const invitationRepository = require("../repositories/invitationRepository");
const chatroomRepository = require("../repositories/chatroomRepository");
const userRepository = require("../repositories/userRepository");

export const fetchInvitations = async (req, res) => {
  try {
    const invitations = await Invitation.find({ recipient: req.user._id });

    if (!invitations) {
      return res
        .status(404)
        .json({ message: "No invitations found for provided user" });
    }

    if (invitations.length < 1) {
      return res
        .status(404)
        .json({ message: "No invitations found for provided user" });
    }

    res.status(200).json({ invitations });
  } catch (err) {
    console.log(
      "An error occurred while getting user invitations: ",
      err.message
    );
    res.status(500).json({ message: "Internal server error" });
  }
};

export const acceptInvitation = async (req, res) => {
  try {
    const invitationId = req.params.id;

    const existingInvitation = await invitationRepository.findById(invitationId);

    if (!existingInvitation) {
      return res
        .status(404)
        .json({ message: "No invitation with provided id found" });
    }

    if (String(existingInvitation.recipient) !== String(req.user._id)) {
      return res
        .status(403)
        .json({ message: "You are not authorized to accept this invitation" });
    }

    if (existingInvitation.accepted === true) {
      return res.status(409).json({ message: "Invitation already accepted" });
    }

    const isParticipant = await chatroomRepository.isParticipant(
      existingInvitation.chatroomId,
      req.user._id
    );

    if (isParticipant === null) {
      return res.status(404).json({ message: "Chatroom not found" });
    }

    if (isParticipant) {
      return res
        .status(409)
        .json({ message: "You are already a partecipant of this chatroom" });
    }

    const user = await userRepository.findById(req.user._id);

    if (!user) {
      return res
        .status(400)
        .json({ message: "Invalid token provided - Sign-in again" });
    }

    const updatedInvitation = await invitationRepository.accept(invitationId, user);

    if (!updatedInvitation) {
      return res
        .status(400)
        .json({ message: "Failed to update invitation acceptation" });
    }

    res.status(200).json({ updatedInvitation });
  } catch (err) {
    if (err.code === "ALREADY_ACCEPTED") {
      return res.status(409).json({ message: "Invitation already accepted" });
    }

    if (err.code === "ALREADY_PARTICIPANT") {
      return res
        .status(409)
        .json({ message: "You are already a partecipant of this chatroom" });
    }

    console.log(
      "An error occurred while accepting an invitation: ",
      err.message
    );
    res.status(500).json({ message: "Internal server error" });
  }
};

export const rejectInvitation = async (req, res) => {
  try {
    const invitationId = req.params.id;

    if (!invitationId || !invitationRepository.isValidId(invitationId)) {
      return res.status(400).json({ message: "Provide a valid invitation id" });
    }

    const existingInvitation = await invitationRepository.findById(invitationId);

    if (!existingInvitation) {
      return res
        .status(404)
        .json({ message: "No invitation with provided id found" });
    }

    if (String(existingInvitation.recipient) !== String(req.user._id)) {
      return res
        .status(403)
        .json({ message: "you are not authorized to reject this invitations" });
    }

    if (existingInvitation.accepted === true) {
      return res.status(409).json({ message: "Invitation already accepted" });
    }

    const deleted = await invitationRepository.rejectIfPending(invitationId);

    if (deleted) {
      return res.status(200).json({ updatedInvitation: existingInvitation });
    }

    const invitationAfter = await invitationRepository.findById(invitationId);

    if (!invitationAfter) {
      return res
        .status(404)
        .json({ message: "No invitation with provided id found" });
    }

    return res.status(409).json({ message: "Invitation already accepted" });
  } catch (err) {
    console.log(
      "An error occurred while accepting an invitation: ",
      err.message
    );
    res.status(500).json({ message: "Internal server error" });
  }
};
