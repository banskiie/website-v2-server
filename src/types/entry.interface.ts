import type { ObjectId, Types } from "mongoose"
import { Document } from "mongoose"
import type { IEvent } from "./event.interface.js"
import type { Gender, IRemark, IRemarkInput } from "./shared.interface.js"
import type { JerseySize } from "./jersey.interface.js"
import type { IUser } from "./user.interface.js"
import type {
  IPlayer,
  IValidDocument,
  ValidDocumentType,
} from "./player.interface.js"

export enum EntryStatus {
  PENDING = "PENDING",
  ASSIGNED = "ASSIGNED",
  LEVEL_PENDING = "LEVEL_PENDING",
  LEVEL_APPROVED = "LEVEL_APPROVED",
  PAYMENT_PENDING = "PAYMENT_PENDING",
  PAYMENT_REJECTED = "PAYMENT_REJECTED",
  PAYMENT_PARTIALLY_PAID = "PAYMENT_PARTIALLY_PAID",
  PAYMENT_PAID = "PAYMENT_PAID",
  PAYMENT_VERIFIED = "PAYMENT_VERIFIED",
  VERIFIED = "VERIFIED",
  REJECTED = "REJECTED",
  CANCELLED = "CANCELLED",
}

export enum TransactionType {
  INITIAL_FEE = "INITIAL_FEE",
  BALANCE_PAYMENT = "BALANCE_PAYMENT",
  REVERT_TRANSACTION = "REVERT_TRANSACTION",
  REFUND_PAYMENT = "REFUND_PAYMENT",
}

export interface IPlayerEntry {
  firstName: string
  middleName?: string
  lastName: string
  suffix?: string
  gender: Gender
  birthDate: Date
  email: string
  phoneNumber: string
  jerseySize?: JerseySize
  validDocuments?: IValidDocument[]
}

export interface IEntryStatusLog {
  status: EntryStatus
  date: Date
  reason?: string
  by?: IUser
}

export interface ITransactions {
  transactionId: string
  transactionType: TransactionType
  pendingAmount: number
  amountChanged: number
  transactionDate: Date
}

export interface IEntry extends Document {
  _id: Types.ObjectId
  entryNumber: string
  entryKey: string
  event: IEvent
  club?: string
  player1Entry: IPlayerEntry
  player2Entry?: IPlayerEntry
  connectedPlayer1?: IPlayer | Types.ObjectId | null
  connectedPlayer2?: IPlayer | Types.ObjectId | null
  isInSoftware: boolean
  isEarlyBird: boolean
  earlyBirdExpiryDate: Date
  transactions?: ITransactions[]
  statuses: IEntryStatusLog[]
  remarks?: IRemark[]
}

export interface IEntryStatusLogInput {
  status: EntryStatus
  date: Date
  reason?: string
  by?: Types.ObjectId
}

export interface IEntryInput extends Request {
  _id: Types.ObjectId
  entryNumber: string
  entryKey: string
  event: IEvent
  club: string
  player1Entry: IPlayerEntry
  player2Entry?: IPlayerEntry
  isInSoftware: boolean
  isEarlyBird: boolean
  statuses: IEntryStatusLogInput[]
  remarks?: IRemarkInput[]
  connectedPlayer1?: Types.ObjectId
  connectedPlayer2?: Types.ObjectId
  isPlayer1New?: boolean
  isPlayer2New?: boolean
  migratePlayer1Data?: Partial<IMigratePlayerData>
  migratePlayer2Data?: Partial<IMigratePlayerData>
}

export interface IMigratePlayerData {
  firstName?: boolean
  middleName?: boolean
  lastName?: boolean
  suffix?: boolean
  gender?: boolean
  birthDate?: boolean
  email?: boolean
  phoneNumber?: boolean
  validDocuments?: boolean
}

export interface IAssignPlayersInput extends Request {
  entry: Types.ObjectId
  isPlayer1New: boolean
  isPlayer2New?: boolean
  connectedPlayer1?: Types.ObjectId
  connectedPlayer2?: Types.ObjectId
  migratePlayer1Data?: Partial<IMigratePlayerData>
  migratePlayer2Data?: Partial<IMigratePlayerData>
}