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

const Conversation = new Schema(
  {
    sender: { type: String, enum: ["SUPPORT", "USER"], required: true },
    agent: { type: Schema.Types.ObjectId, ref: "User", required: false },
    message: { type: String, required: true },
    timestamp: { type: Date, required: true, default: Date.now },
    readBy: [{ type: String, enum: ["SUPPORT", "USER"], required: true }],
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
