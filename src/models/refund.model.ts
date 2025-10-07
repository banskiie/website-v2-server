import { model, Schema } from "mongoose"
import { PaymentMethod, type IPayment } from "../types/payment.interface.js"
import { Remark } from "./shared.model.js"
import type { IRefund } from "../types/refund.interface.js"

const Refund = new Schema<IRefund>(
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
    proofOfPaymentURL: { type: String, required: true },
    paymentDate: { type: Date, required: true },
    remarks: [Remark],
    uploadedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true }
)

export default model<IRefund>("Refund", Refund)
