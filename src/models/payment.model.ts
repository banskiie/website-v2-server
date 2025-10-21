import { model, Schema } from "mongoose"
import {
  PaymentMethod,
  PaymentStatus,
  type IEntryList,
  type IPayment,
  type IPaymentStatusLog,
} from "../types/payment.interface.js"
import { Remark } from "./shared.model.js"

const PaymentStatusLog = new Schema<IPaymentStatusLog>(
  {
    status: {
      type: String,
      enum: Object.values(PaymentStatus),
      required: true,
    },
    date: { type: Date, required: true },
    by: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { _id: false }
)

const EntryList = new Schema<IEntryList>({
  entry: { type: Schema.Types.ObjectId, ref: "Entry", required: true },
  isFullyPaid: { type: Boolean, default: false, required: true },
})

const Payment = new Schema<IPayment>(
  {
    payerName: { type: String, required: true },
    referenceNumber: { type: String, unique: true },
    amount: { type: Number, required: true },
    // entry: { type: Schema.Types.ObjectId, ref: "Entry", required: true },
    method: {
      type: String,
      enum: Object.values(PaymentMethod),
    },
    statuses: [PaymentStatusLog],
    proofOfPaymentURL: { type: String, required: true },
    paymentDate: { type: Date, required: true },
    remarks: [Remark],
    entryList: [EntryList],
  },
  { timestamps: true }
)

export default model<IPayment>("Payment", Payment)
