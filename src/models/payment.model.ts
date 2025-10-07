import { model, Schema } from "mongoose"
import {
  PaymentMethod,
  PaymentStatus,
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

const Payment = new Schema<IPayment>(
  {
    payerName: { type: String, required: true },
    referenceNumber: { type: String, required: true, unique: true },
    amount: { type: Number, required: true },
    entry: { type: Schema.Types.ObjectId, ref: "Entry", required: true },
    method: {
      type: String,
      enum: Object.values(PaymentMethod),
      required: true,
    },
    statuses: [PaymentStatusLog],
    proofOfPaymentURL: { type: String, required: true },
    paymentDate: { type: Date, required: true },
    remarks: [Remark],
  },
  { timestamps: true }
)

export default model<IPayment>("Payment", Payment)
