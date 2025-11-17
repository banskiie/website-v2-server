import { model, Schema } from "mongoose"
import { type ITicket } from "../types/ticket.interface.js"

const OTP = new Schema(
  {
    code: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    isVerified: { type: Boolean, required: true, default: false },
  },
  { _id: false }
)

const Attachment = new Schema(
  {
    type: { type: String, required: false },
    url: { type: String, required: false },
    name: { type: String, required: false },
    size: { type: Number, required: false },
  },
  {
    _id: false,
  }
)

const Conversation = new Schema(
  {
    sender: { type: String, enum: ["SUPPORT", "USER"], required: false },
    agent: { type: Schema.Types.ObjectId, ref: "User", required: false },
    attachment: Attachment,
    message: { type: String, required: false },
    timestamp: { type: Date, required: false, default: Date.now },
    readBy: [{ type: String, enum: ["SUPPORT", "USER"], required: false }],
  },
  { _id: false }
)

const Ticket = new Schema<ITicket>(
  {
    email: { type: String, required: true, unique: true },
    name: { type: String, required: false },
    otps: [OTP],
    assignedTo: { type: Schema.Types.ObjectId, ref: "User", required: false },
    conversation: [Conversation],
    lastSentAt: { type: Date, required: false },
  },
  { timestamps: true }
)

export default model<ITicket>("Ticket", Ticket)
