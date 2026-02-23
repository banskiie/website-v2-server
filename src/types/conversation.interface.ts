import type { Types } from "mongoose"
import type { IMessage } from "./message.interface.js"
import type { IUser } from "./user.interface.js"

export interface IOTP {
  code: string
  expiresAt: Date // 30mins
}

export interface ICustomer {
  email: string
  name: string
}

export interface IConversation extends Document {
  _id: Types.ObjectId
  customer: ICustomer
  assignedAgent?: IUser
  otps: IOTP[]
  lastMessage: IMessage
}

export interface IConversationInput {
  customer: ICustomer
  assignedAgent: Types.ObjectId
}
