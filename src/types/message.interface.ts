import type { IUser } from "./user.interface.js"
import type { IConversation } from "./conversation.interface.js"
import type { Types } from "mongoose"

export enum ISender {
  CUSTOMER = "CUSTOMER",
  AGENT = "AGENT",
}

export interface IMessageAttachment {
  url: string
  type: string
  size: number
}

export interface IMessage extends Document {
  conversation: IConversation
  text: string
  sender: ISender
  agent?: IUser
  attachment: IMessageAttachment
  sentAt: Date
  receivedAt: Date
}

export interface IMessageAttachmentInput {
  url: string
  type: string
  size: number
}

export interface IMessageInput {
  conversation: Types.ObjectId
  text: string
  sender: ISender
  agent?: Types.ObjectId
  attachment?: IMessageAttachmentInput
}
