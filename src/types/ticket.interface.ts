import type { ObjectId } from "mongoose"
import { Document } from "mongoose"
import type { IUser } from "./user.interface.js"

export enum TicketSender {
  SUPPORT = "SUPPORT",
  USER = "USER",
}

export interface IAttachment {
  type: string
  url: string
  name: string
  size: number
}

export interface ITicketConversation {
  sender: TicketSender
  agent?: IUser | ObjectId
  message: string
  attachment?: IAttachment
  attachmentUrl?: string
  timestamp: Date
  readBy: TicketSender[]
}

export interface OTP {
  code: string
  expiresAt: Date
  isVerified: boolean
}

export interface ITicket extends Document {
  _id: Types.ObjectId
  email: string
  name?: string
  otps: OTP[]
  assignedTo?: IUser
  conversation: ITicketConversation[]
  lastSentAt?: Date
}

export interface ITicketInput extends Request {
  _id?: Types.ObjectId
  email: string
  name?: string
  otps: OTP[]
  assignedTo?: Types.ObjectId
  conversation: ITicketConversation[]
}
