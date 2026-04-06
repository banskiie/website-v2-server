import type { ObjectId, Types } from "mongoose"
import { Document } from "mongoose"
import type { IEntry } from "./entry.interface.js"
import type { IRemark, IRemarkInput } from "./shared.interface.js"
import type { IUser } from "./user.interface.js"

export enum PaymentMethod {
  GCASH = "GCASH",
  BANK_TRANSFER = "BANK_TRANSFER",
  OVER_THE_COUNTER = "OVER_THE_COUNTER",
}

export enum PaymentStatus {
  SENT = "SENT",
  VERIFIED = "VERIFIED",
  DUPLICATE = "DUPLICATE",
  REJECTED = "REJECTED",
  REFUNDED = "REFUNDED",
  CANCELLED = "CANCELLED"
}

export enum TransferEntryStatus {
  PAYMENT_PENDING = "PAYMENT_PENDING",
  PAYMENT_PARTIALLY_PAID = "PAYMENT_PARTIALLY_PAID",
  VERIFIED = "VERIFIED",
  REJECTED = "REJECTED",
  CANCELLED = "CANCELLED",
}

export interface IPaymentStatusLog {
  status: PaymentStatus
  date: Date
  by?: IUser
  reason?: string
}

export interface IEntryList {
  entry: IEntry
  isFullyPaid: boolean
}

export interface IPayment extends Document {
  _id: Types.ObjectId
  payerName: string
  referenceNumber?: string
  amount: number
  method: PaymentMethod
  statuses: IPaymentStatusLog[]
  proofOfPaymentURL: string
  paymentDate: Date
  remarks: IRemark[]
  entryList: IEntryList[]
}

export interface IEnrichedPayment extends IPayment {
  appliedAmount?: number
  hasExcess?: boolean
  excessAmount?: number
  refundAmountForThisPayment?: number
  hasRefundsForThisPayment?: boolean
  netAmountForThisPayment?: number
}

export interface IPaymentStatusLogInput {
  status: PaymentStatus
  date: Date
  by?: Types.ObjectId
}

export interface IEntryListInput {
  entry: string[]
  isFullyPaid: boolean
}

export interface ITransferPaymentInput {
  _id: Types.ObjectId
  entryList: IEntryListInput[]
  remarks: IRemarkInput[]
  oldEntriesStatus?: TransferEntryStatus
}

export interface IPaymentInput extends Request {
  _id: Types.ObjectId
  payerName: string
  referenceNumber?: string
  amount: number
  method: PaymentMethod
  statuses: IPaymentStatusLogInput[]
  proofOfPaymentURL: string
  paymentDate: Date
  remarks: IRemarkInput[]
  entryList: IEntryListInput[]
}
