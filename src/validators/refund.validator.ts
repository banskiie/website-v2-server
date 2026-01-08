import { z } from "zod"
import { PaymentMethodEnum } from "./payment.validator.js"

export const CreateRefundSchema = z.object({
  payerName: z.string().min(1, "Payer name is required"),
  referenceNumber: z.string().optional(),
  method: PaymentMethodEnum,
  amount: z.number().min(1, "Amount must be greater than 0"),
  proofOfRefundURL: z.string().min(1, "Proof of payment is required"),
  refundDate: z.coerce.date("Invalid payment date"),
  entryList: z.array(z.string()).optional(),
})

export const UpdateRefundSchema = z.object({
  _id: z.string().min(1, "_id is required"),
  payerName: z.string().min(1, "Payer name is required"),
  referenceNumber: z.string().min(1, "Reference number is required"),
  amount: z.number().min(1, "Amount must be greater than 0"),
  method: PaymentMethodEnum,
  proofOfRefundURL: z.string().min(1, "Proof of payment is required"),
  refundDate: z.coerce.date("Invalid payment date"),
  entryList: z.array(z.string()).optional(),
})
