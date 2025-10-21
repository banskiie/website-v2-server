import type { ObjectId } from "mongoose"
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
  PENDING = "PENDING",
  PARTIALLY_PAID = "PARTIALLY_PAID",
  PAID = "PAID",
  VERIFIED = "VERIFIED",
  DUPLICATE = "DUPLICATE",
  REJECTED = "REJECTED",
  REFUNDED = "REFUNDED",
}

export interface IPaymentStatusLog {
  status: PaymentStatus
  date: Date
  by?: IUser
}

export interface IEntryList {
  entry: IEntry
  isFullyPaid: boolean
}

export interface IPayment extends Document {
  _id: ObjectId
  payerName: string
  referenceNumber?: string
  amount: number
  // entry: IEntry
  method: PaymentMethod
  statuses: IPaymentStatusLog[]
  proofOfPaymentURL: string
  paymentDate: Date
  remarks: IRemark[]
  entryList: IEntryList[]
}

export interface IPaymentStatusLogInput {
  status: PaymentStatus
  date: Date
  by?: ObjectId
}

export interface IEntryListInput {
  entry: ObjectId[]
  isFullyPaid: boolean
}

export interface IPaymentInput extends Request {
  _id: ObjectId
  payerName: string
  referenceNumber?: string
  amount: number
  // entry: IEntry
  method: PaymentMethod
  statuses: IPaymentStatusLogInput[]
  proofOfPaymentURL: string
  paymentDate: Date
  remarks: IRemarkInput[]
  entryList: IEntryListInput[]
}
