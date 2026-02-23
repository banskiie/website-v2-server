import { model, Schema } from "mongoose"
import type { IConversation } from "../types/conversation.interface.js"

const OTP = new Schema(
  {
    code: {
      type: String,
    },
    expiresAt: {
      type: Date,
    },
  },
  { _id: false },
)

const Conversation = new Schema<IConversation>(
  {
    customer: {
      name: {
        type: String,
      },
      email: {
        type: String,
        unique: true,
      },
    },
    assignedAgent: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: false,
    },
    otps: {
      type: [OTP],
      default: [],
    },
    lastMessage: {
      type: Schema.Types.ObjectId,
      ref: "Message",
      required: false,
    },
  },
  {
    timestamps: true,
  },
)

export default model<IConversation>("Conversation", Conversation)
