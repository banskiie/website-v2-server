import type { ObjectId } from "mongoose"
import { Document } from "mongoose"
import type { IUser } from "./user.interface.js"

export enum TicketSender {
  SUPPORT = "SUPPORT",
  USER = "USER",
}

export enum AttachmentType {
  IMAGE = "IMAGE",
  VIDEO = "VIDEO",
  FILE = "FILE",
}

export interface ITicketConversation {
  sender: TicketSender
  agent?: IUser | ObjectId
  message: string
  attachment?: {
    type: AttachmentType
    url: string
  }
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
  _id: ObjectId
  email: string
  name?: string
  otps: OTP[]
  assignedTo?: IUser
  conversation: ITicketConversation[]
  lastSentAt?: Date
}

export interface ITicketInput extends Request {
  _id?: ObjectId
  email: string
  name?: string
  otps: OTP[]
  assignedTo?: ObjectId
  conversation: ITicketConversation[]
}
