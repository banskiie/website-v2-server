import { model, Schema } from "mongoose"
import {
  ISender,
  type IMessage,
  type IMessageAttachment,
} from "../types/message.interface.js"

const MessageAttachment = new Schema<IMessageAttachment>(
  {
    url: {
      type: String,
    },
    type: {
      type: String,
    },
    size: {
      type: Number,
    },
  },
  {
    _id: false,
    timestamps: false,
  },
)

const Message = new Schema<IMessage>(
  {
    conversation: {
      type: Schema.Types.ObjectId,
      ref: "Conversation",
    },
    text: {
      type: String,
    },
    sender: {
      type: String,
      enum: Object.values(ISender),
    },
    agent: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: false,
    },
    attachment: MessageAttachment,
    sentAt: {
      type: Date,
      default: Date.now,
    },
    receivedAt: {
      type: Date,
      required: false,
    },
  },
  {
    timestamps: false,
  },
)

export default model<IMessage>("Message", Message)
