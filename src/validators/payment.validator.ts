import { z } from "zod"

export const PaymentMethodEnum = z.enum([
  "GCASH",
  "BANK_TRANSFER",
  "OVER_THE_COUNTER",
])
export const PaymentStatusEnum = z.enum([
  "PENDING",
  "PARTIALLY_PAID",
  "PAID",
  "VERIFIED",
  "DUPLICATE",
  "REJECTED",
  "REFUNDED",
])

export const RemarkInputSchema = z.object({
  remark: z.string().min(1, "Remark cannot be empty"),
  date: z.coerce.date("Invalid remark date"),
  by: z.string().min(1),
})

export const PaymentStatusLogInputSchema = z.object({
  status: PaymentStatusEnum,
  date: z.coerce.date("Invalid payment status date"),
  by: z.string().min(1),
})

export const EntryListInputSchema = z.object({
  entry: z.array(z.string().min(1)).nonempty("Entry list cannot be empty"),
  isFullyPaid: z.boolean(),
})

export const CreatePaymentSchema = z.object({
  payerName: z.string().min(1, "Payer name is required"),
  referenceNumber: z.string().optional(),
  amount: z.number().min(1, "Amount must be greater than 0"),
  proofOfPaymentURL: z.string().min(1, "Proof of payment is required"),
  paymentDate: z.coerce.date("Invalid payment date"),
  entryList: z.array(EntryListInputSchema).optional(),
})

export const UpdatePaymentSchema = z.object({
  _id: z.string().min(1, "_id is required"),
  payerName: z.string().min(1, "Payer name is required"),
  referenceNumber: z.string().min(1, "Reference number is required"),
  amount: z.number().min(1, "Amount must be greater than 0"),
  method: PaymentMethodEnum,
  statuses: z.array(PaymentStatusLogInputSchema),
  proofOfPaymentURL: z.string().min(1, "Proof of payment is required"),
  paymentDate: z.coerce.date("Invalid payment date"),
  remarks: z.array(RemarkInputSchema).optional(),
  entryList: z.array(EntryListInputSchema).optional(),
})

export const TransferPaymentToOtherEntrySchema = z.object({
  _id: z.string().min(1, "_id is required"),
  entryList: z.array(EntryListInputSchema).optional(),
  remarks: z.array(RemarkInputSchema).optional(),
  statuses: z.array(PaymentStatusLogInputSchema).optional(),
})
