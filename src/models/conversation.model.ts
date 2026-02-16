import { model, Schema } from "mongoose"
import type { IConversation } from "../types/conversation.interface.js"

const Conversation = new Schema<IConversation>(
  {
    customer: {
      name: {
        type: String,
      },
      email: {
        type: String,
      },
    },
    assignedAgent: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: false,
    },
    otps: [
      {
        code: {
          type: String,
        },
        expiresAt: {
          type: Date,
        },
      },
    ],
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
