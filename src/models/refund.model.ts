import { model, Schema } from "mongoose"
import { PaymentMethod } from "../types/payment.interface.js"
import { Remark } from "./shared.model.js"
import type { IRefund } from "../types/refund.interface.js"

const Refund = new Schema<IRefund>(
  {
    payerName: { type: String, required: true },
    referenceNumber: { type: String, required: true },
    amount: { type: Number, required: true },
    entryList: [{ type: Schema.Types.ObjectId, ref: "User", required: true }],
    method: {
      type: String,
      enum: Object.values(PaymentMethod),
      required: true,
    },
    proofOfRefundURL: { type: String, required: true },
    refundDate: { type: Date, required: true },
    remarks: [Remark],
    uploadedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true }
)

export default model<IRefund>("Refund", Refund)
