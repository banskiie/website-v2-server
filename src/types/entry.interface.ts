import type { ObjectId } from "mongoose"
import { Document } from "mongoose"
import type { IEvent } from "./event.interface.js"
import type { Gender, IRemark, IRemarkInput } from "./shared.interface.js"
import type { JerseySize } from "./jersey.interface.js"
import type { IPayment } from "./payment.interface.js"
import type { IUser } from "./user.interface.js"
import type { IPlayer } from "./player.interface.js"

export enum EntryStatus {
  PENDING = "PENDING",
  ASSIGNED = "ASSIGNED",
  LEVEL_PENDING = "LEVEL_PENDING",
  LEVEL_APPROVED = "LEVEL_APPROVED",
  LEVEL_VERIFIED = "LEVEL_VERIFIED",
  PAYMENT_PENDING = "PAYMENT_PENDING",
  PAYMENT_PARTIALLY_PAID = "PAYMENT_PARTIALLY_PAID",
  PAYMENT_PAID = "PAYMENT_PAID",
  PAYMENT_VERIFIED = "PAYMENT_VERIFIED",
  VERIFIED = "VERIFIED",
  REJECTED = "REJECTED",
  CANCELLED = "CANCELLED",
}

export interface IPlayerEntry {
  firstName: string
  middleName?: string
  lastName: string
  suffix?: string
  gender: Gender
  birthdate: Date
  email?: string
  jerseySize?: JerseySize
  address?: string
}

export interface IEntryStatusLog {
  status: EntryStatus
  date: Date
  reason?: string
  by: IUser
}

export interface IEntry extends Document {
  _id: ObjectId
  entryNumber: string
  entryKey: string
  event: IEvent
  club: string
  player1Entry: IPlayerEntry
  player2Entry?: IPlayerEntry
  connectedPlayer1?: IPlayer
  connectedPlayer2?: IPlayer
  payments: IPayment[]
  isInSoftware: boolean
  isEarlyBird: boolean
  statuses: IEntryStatusLog[]
  remarks?: IRemark[]
}

export interface IEntryStatusLogInput {
  status: EntryStatus
  date: Date
  reason?: string
  by: ObjectId
}

export interface IEntryInput extends Request {
  _id: ObjectId
  entryNumber: string
  entryKey: string
  event: IEvent
  club: string
  player1Entry: IPlayerEntry
  player2Entry?: IPlayerEntry
  connectedPlayer1?: ObjectId
  connectedPlayer2?: ObjectId
  payments: ObjectId[]
  isInSoftware: boolean
  isEarlyBird: boolean
  statuses: IEntryStatusLogInput[]
  remarks?: IRemarkInput[]
}
