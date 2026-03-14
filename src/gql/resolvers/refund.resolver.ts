import { type IRefundInput } from "../../types/refund.interface.js"
import Refund from "../../models/refund.model.js"
import { Role } from "../../types/user.interface.js"
import { compose, validateAuth, validateInput } from "../../helpers/validate.js"
import { GraphQLError } from "graphql"
import type { IContext, IDataTableInput } from "../../types/shared.interface.js"
import { endOfDay, startOfDay } from "date-fns"
import { fromCursor, toCursor } from "../../helpers/cursor.js"
import { Types, type PipelineStage } from "mongoose"
import Entry from "../../models/entry.model.js"
import { pubsub } from "../../conf/pubsub.js"
import { transporter } from "../../lib/mailer.js"
import { render } from "@react-email/components"
import { createElement } from "react"
import type { ITournament } from "../../types/tournament.interface.js"
import RefundEmail from "../../../emails/refund-email.js"
import {
  CreateRefundSchema,
  UpdateRefundSchema,
} from "../../validators/refund.validator.js"
import logsModel from "../../models/logs.model.js"
import { EntryStatus, TransactionType } from "../../types/entry.interface.js"
import paymentModel from "../../models/payment.model.js"
import { PaymentStatus } from "../../types/payment.interface.js"

const SUB_TRIGGER = "REFUND_CHANGED"

const refundResolvers = {
  Query: {
    refund: compose(
      validateAuth({
        allowedRoles: [
          Role.ADMIN,
          Role.ORGANIZER,
          Role.SUPPORT,
          Role.ACCOUNTING,
        ],
      })
    )(async (_: any, args: { _id: string }) => {
      try {
        const refund = await Refund.findById(args._id)
          .populate({
            path: "entryList",
            model: "Entry",
            populate: {
              path: "player1Entry player2Entry",
            },
          })
          .populate([
            {
              path: "uploadedBy",
              model: "User",
            },
            {
              path: "remarks.by",
              model: "User",
            },
          ])

        if (!refund)
          throw new GraphQLError("Refund not found", {
            extensions: { code: "NOT_FOUND" },
          })

        return refund
      } catch (error) {
        throw error
      }
    }),

    refunds: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
      })
    )(
      async (
        _: any,
        { first = 10, after, search, filter, sort }: IDataTableInput
      ) => {
        try {
          const matchStage: Record<string, any> = {}

          // Handle global search
          if (search)
            matchStage.$or = [
              { payerName: { $regex: search, $options: "i" } },
              { referenceNumber: { $regex: search, $options: "i" } },
              { method: { $regex: search, $options: "i" } },
              {
                "entryList.entry.entryNumber": {
                  $regex: search,
                  $options: "i",
                },
              },
            ]

          // Handle filters
          if (filter && filter.length)
            matchStage.$and = filter.map(({ key, value, type }) => {
              switch (type) {
                case "TEXT":
                  return { [key]: { $regex: value, $options: "i" } }
                case "NUMBER":
                  return { [key]: Number(value) }
                case "NUMBER_RANGE":
                  const [min, max] = value.split(",").map(Number)
                  return { [key]: { $gte: min, $lte: max } }
                case "DATE":
                  const date = new Date(value)
                  const startDate = startOfDay(date)
                  const endDate = endOfDay(date)
                  return { [key]: { $gte: startDate, $lte: endDate } }
                case "DATE_RANGE":
                  const [start, end] = value
                    .split(",")
                    .map((date) => new Date(date))
                  if (!start || !end) return
                  return {
                    [key]: {
                      $gte: startOfDay(start),
                      $lte: endOfDay(end),
                    },
                  }
                case "BOOLEAN":
                  return { [key]: value === "true" }
                default:
                  return
              }
            })

          // Handle Cursor Pagination (using _id as cursor)
          if (after) {
            // Decode the cursor
            const { type, id } = fromCursor(after)
            if (type !== "refund") throw new Error("Invalid cursor")
            matchStage._id = {
              // If sort is provided, use it to determine the direction of pagination
              ...(sort && sort?.order === "ASC"
                ? { $gt: new Types.ObjectId(id) }
                : { $lt: new Types.ObjectId(id) }),
            }
          }

          const pipeline: PipelineStage[] = [
            {
              $lookup: {
                from: "entries",
                localField: "entryList",
                foreignField: "_id",
                as: "entryDocs",
              },
            },
            {
              $addFields: {
                entries: {
                  $reduce: {
                    input: "$entryDocs.entryNumber",
                    initialValue: "",
                    in: {
                      $cond: [
                        { $eq: ["$$value", ""] },
                        "$$this",
                        { $concat: ["$$value", ", ", "$$this"] },
                      ],
                    },
                  },
                },
              },
            },
            { $match: matchStage },
            {
              $sort: {
                ...(sort
                  ? { [sort.key]: sort.order === "ASC" ? 1 : -1 }
                  : { _id: -1 }), // Default to sorting by latest _id if no sort is provided
              },
            },
            { $limit: first + 1 },
            {
              $project: {
                _id: 1,
                payerName: 1,
                referenceNumber: 1,
                amount: 1,
                method: 1,
                refundDate: 1,
                entries: 1,
              },
            },
          ]

          // Fetch from DB
          let data = await Refund.aggregate(pipeline)

          const edges = data.slice(0, first).map((edge) => ({
            node: edge,
            // Encode the cursor
            cursor: toCursor("refund", edge._id.toString()),
          }))

          // Get total count (remove id and count all documents that match other criteria)
          const total = await Refund.aggregate([
            {
              $match: (() => {
                const { _id, ...rest } = matchStage
                return rest
              })(),
            },
            { $count: "total" },
          ]).then((res) => (res[0] ? res[0].total : 0))

          return {
            total,
            pages: Math.ceil(total / first),
            edges,
            pageInfo: {
              endCursor: edges.length
                ? (edges[edges.length - 1]?.cursor ?? null)
                : null,
              hasNextPage: data.length > first,
            },
          }
        } catch (error) {
          throw error
        }
      }
    ),

    checkDuplicateReferenceRefund: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT, Role.ACCOUNTING],
      })
    )(async (_: any, args: { referenceNumber: string }) => {
      try {
        const refunds = await Refund.find({
          referenceNumber: args.referenceNumber
        })
          .populate({
            path: "entryList",
            model: "Entry",
            select: "entryNumber"
          })
          .limit(5) // Limit to 5 results max

        return refunds
      } catch (error) {
        throw error
      }
    }),
  },

  Mutation: {
    // createRefund: compose(
    //   validateAuth({
    //     allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
    //   }),
    //   validateInput(CreateRefundSchema)
    // )(async (_: any, args: { input: IRefundInput }, ctx: IContext) => {
    //   try {
    //     const entries = await Entry.find({
    //       entryNumber: { $in: args.input.entryList }
    //     }).populate([
    //       {
    //         path: "event",
    //         populate: { path: "tournament" },
    //       },
    //       {
    //         path: "player1Entry player2Entry",
    //       },
    //     ])

    //     if (!entries.length) {
    //       throw new GraphQLError("No entries found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })
    //     }

    //     console.log('=== Processing refund for entries ===');
    //     console.log('Entry numbers:', args.input.entryList);
    //     console.log('Found entries:', entries.map(e => ({
    //       entryNumber: e.entryNumber,
    //       id: e._id
    //     })));

    //     interface EntryData {
    //       entry: typeof entries[0];
    //       currentPendingAmount: number;
    //       totalPaid: number;
    //       refundableAmount: number;
    //       eventPrice: number;
    //       hasExcess: boolean;
    //       excessAmount: number;
    //       paidAmount: number;
    //       latestBalanceTx: {
    //         index: number;
    //         transactionId: string;
    //         amountChanged: number;
    //         pendingAmount: number;
    //       } | null;
    //     }

    //     let totalRefundableAmount = 0
    //     const entriesData: EntryData[] = []

    //     for (const entry of entries) {
    //       console.log(`\n--- Processing entry: ${entry.entryNumber} ---`);

    //       console.log('All transactions for this entry:');
    //       if (entry.transactions && entry.transactions.length > 0) {
    //         entry.transactions.forEach((t, idx) => {
    //           console.log(`  Transaction ${idx}:`, {
    //             transactionId: t.transactionId,
    //             transactionType: t.transactionType,
    //             amountChanged: t.amountChanged,
    //             pendingAmount: t.pendingAmount,
    //             transactionDate: t.transactionDate
    //           });
    //         });
    //       }

    //       // Get the latest BALANCE_PAYMENT transaction
    //       const balanceTransactions = entry.transactions
    //         ?.map((t, index) => ({
    //           index,
    //           transactionId: t.transactionId || '',
    //           amountChanged: t.amountChanged || 0,
    //           pendingAmount: t.pendingAmount || 0,
    //           transactionType: t.transactionType
    //         }))
    //         .filter(t => String(t.transactionType).toUpperCase() === 'BALANCE_PAYMENT') || [];

    //       const latestBalanceTx: EntryData["latestBalanceTx"] =
    //         balanceTransactions.sort((a, b) => b.index - a.index)[0] ?? null

    //       const lastTransaction = entry.transactions?.[entry.transactions.length - 1]
    //       const currentPendingAmount = lastTransaction?.pendingAmount || 0

    //       // Calculate total paid from all BALANCE_PAYMENT transactions
    //       const totalPaid = balanceTransactions
    //         .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0

    //       // Calculate refundable amount (total paid - what's left pending)
    //       const refundableAmount = totalPaid - currentPendingAmount

    //       // Check if there's excess (negative pending amount)
    //       const hasExcess = currentPendingAmount < 0
    //       const excessAmount = hasExcess ? Math.abs(currentPendingAmount) : 0

    //       // Calculate event price for status determination
    //       const eventPrice = entry.event.type === "DOUBLES"
    //         ? (entry.isEarlyBird
    //           ? (entry.event.earlyBirdPricePerPlayer || 0) * 2
    //           : (entry.event.pricePerPlayer || 0) * 2)
    //         : (entry.isEarlyBird
    //           ? (entry.event.earlyBirdPricePerPlayer || 0)
    //           : (entry.event.pricePerPlayer || 0))

    //       console.log('Entry summary:', {
    //         currentPendingAmount,
    //         totalPaid,
    //         refundableAmount,
    //         hasExcess,
    //         excessAmount,
    //         eventPrice,
    //         hasBalanceTx: !!latestBalanceTx
    //       });

    //       if (refundableAmount > 0) {
    //         totalRefundableAmount += refundableAmount
    //         entriesData.push({
    //           entry,
    //           currentPendingAmount,
    //           totalPaid,
    //           refundableAmount,
    //           eventPrice,
    //           hasExcess,
    //           excessAmount,
    //           paidAmount: totalPaid - excessAmount,
    //           latestBalanceTx: latestBalanceTx,
    //         })
    //       }
    //     }

    //     if (entriesData.length === 0) {
    //       throw new GraphQLError("No refundable amount available for selected entries", {
    //         extensions: { code: "INVALID_OPERATION" },
    //       })
    //     }

    //     console.log('\n=== Creating refund record ===');
    //     const refund = await Refund.create({
    //       ...args.input,
    //       entryList: entries.map(e => e._id),
    //       uploadedBy: ctx.user?._id,
    //     })
    //     console.log('Refund created:', {
    //       id: refund._id,
    //       referenceNumber: refund.referenceNumber,
    //       amount: refund.amount
    //     });

    //     let remainingAmount = args.input.amount
    //     const updatedEntries: typeof entries = []

    //     for (let i = 0; i < entriesData.length; i++) {
    //       const { entry, currentPendingAmount, refundableAmount, eventPrice, hasExcess, excessAmount, latestBalanceTx }: any = entriesData[i]

    //       let entryRefundAmount = 0

    //       if (i === entriesData.length - 1) {
    //         entryRefundAmount = Number(remainingAmount.toFixed(2))
    //       } else {
    //         entryRefundAmount = Number(Math.min(
    //           (refundableAmount / totalRefundableAmount) * args.input.amount,
    //           refundableAmount,
    //           remainingAmount
    //         ).toFixed(2))
    //       }

    //       if (entryRefundAmount <= 0) continue

    //       console.log(`entryRefundAmount: ${entryRefundAmount}`);

    //       // Calculate new pending amount and new balance amount after refund
    //       let newPendingAmount: number
    //       let refundAppliedToExcess = 0
    //       let refundAppliedToBalance = 0
    //       let newBalanceAmount: number

    //       if (hasExcess) {
    //         // First, use refund to eliminate the excess (negative pending amount)
    //         refundAppliedToExcess = Math.min(entryRefundAmount, excessAmount)

    //         // New pending amount after excess is reduced
    //         newPendingAmount = Number((currentPendingAmount + refundAppliedToExcess).toFixed(2))

    //         // The remaining refund goes to reducing the balance
    //         refundAppliedToBalance = entryRefundAmount - refundAppliedToExcess

    //         // Calculate new balance amount (original amount minus refund applied to balance)
    //         newBalanceAmount = latestBalanceTx
    //           ? Math.max(0, latestBalanceTx.amountChanged - refundAppliedToBalance)
    //           : 0

    //         console.log(`Has excess: refundAppliedToExcess=${refundAppliedToExcess}, refundAppliedToBalance=${refundAppliedToBalance}`);
    //       } else {
    //         // No excess, all refund reduces the balance
    //         refundAppliedToBalance = entryRefundAmount
    //         newPendingAmount = Number((currentPendingAmount + entryRefundAmount).toFixed(2))
    //         newBalanceAmount = latestBalanceTx
    //           ? Math.max(0, latestBalanceTx.amountChanged - entryRefundAmount)
    //           : 0

    //         console.log(`No excess: refundAppliedToBalance=${refundAppliedToBalance}`);
    //       }

    //       console.log(`Debug - newPendingAmount: ${newPendingAmount}, newBalanceAmount: ${newBalanceAmount}`);

    //       // Create reason message
    //       let reasonMessage = `Refund of ₱${entryRefundAmount.toFixed(2)} - Refund Ref: ${refund.referenceNumber}.`
    //       if (hasExcess && refundAppliedToExcess > 0) {
    //         reasonMessage += ` ₱${refundAppliedToExcess.toFixed(2)} applied to excess.`
    //       }
    //       if (refundAppliedToBalance > 0) {
    //         reasonMessage += ` ₱${refundAppliedToBalance.toFixed(2)} deducted from payment.`
    //       }
    //       reasonMessage += ` Reason: ${args.input.remarks || 'No reason provided'}`

    //       // First, update the existing BALANCE_PAYMENT transaction (BOTH amountChanged AND pendingAmount)
    //       if (latestBalanceTx) {
    //         console.log(`Updating balance tx at index ${latestBalanceTx.index}:`);
    //         console.log(`  amountChanged: ${latestBalanceTx.amountChanged} -> ${newBalanceAmount}`);
    //         console.log(`  pendingAmount: ${latestBalanceTx.pendingAmount} -> ${newPendingAmount}`);

    //         // Create update operation for the specific transaction
    //         const updateQuery: any = {};
    //         updateQuery[`transactions.${latestBalanceTx.index}.amountChanged`] = newBalanceAmount;
    //         updateQuery[`transactions.${latestBalanceTx.index}.pendingAmount`] = newPendingAmount;

    //         await Entry.findByIdAndUpdate(
    //           entry._id,
    //           { $set: updateQuery }
    //         );
    //       }

    //       // Then, add the new REFUND_PAYMENT transaction and status update
    //       const updatedEntry = await Entry.findByIdAndUpdate(
    //         entry._id,
    //         {
    //           $push: {
    //             transactions: {
    //               transactionId: refund._id.toString(),
    //               transactionType: TransactionType.REFUND_PAYMENT,
    //               pendingAmount: newPendingAmount,
    //               amountChanged: -entryRefundAmount,
    //               transactionDate: new Date(),
    //             },
    //           },
    //         },
    //         { new: true }
    //       ).populate([
    //         {
    //           path: "event",
    //           populate: { path: "tournament" },
    //         },
    //         {
    //           path: "player1Entry player2Entry",
    //         },
    //       ])

    //       if (updatedEntry) {
    //         console.log(`Entry ${entry.entryNumber} updated successfully`);
    //         updatedEntries.push(updatedEntry)
    //       }

    //       remainingAmount = Number((remainingAmount - entryRefundAmount).toFixed(2))
    //     }

    //     // Create log entry
    //     try {
    //       const entryNumbers = entries.map(e => e.entryNumber).join(', ')
    //       await logsModel.create({
    //         user: ctx.user?._id,
    //         action: `Processed refund of ₱${args.input.amount.toFixed(2)} for entries: ${entryNumbers}`,
    //         metadata: {
    //           refundId: refund._id,
    //           refundReference: refund.referenceNumber,
    //           refundAmount: args.input.amount,
    //           entryNumbers: entries.map(e => e.entryNumber),
    //           reason: args.input.remarks || 'No reason provided',
    //           processedBy: {
    //             userId: ctx.user?._id,
    //             email: ctx.user?.email,
    //             name: ctx.user?.name,
    //           },
    //         },
    //       })
    //       console.log('Refund log created');
    //     } catch (logError) {
    //       console.error("Failed to create refund log:", logError)
    //     }

    //     // Publish refund changed event
    //     pubsub.publish(SUB_TRIGGER, {
    //       refundChanged: {
    //         type: "CREATE",
    //         refund: {
    //           _id: refund._id,
    //           payerName: refund.payerName,
    //           referenceNumber: refund.referenceNumber,
    //           amount: refund.amount,
    //           method: refund.method,
    //           refundDate: refund.refundDate,
    //           entries: entries.map(e => e.entryNumber).join(', '),
    //         },
    //       },
    //     })

    //     // Publish entry changed events with updated overpayment status
    //     for (const updatedEntry of updatedEntries) {
    //       // Calculate the new overpayment status from the updated entry
    //       const latestTransaction = updatedEntry.transactions?.[updatedEntry.transactions.length - 1]
    //       const pendingAmount = latestTransaction?.pendingAmount ?? 0
    //       const hasOverpayment = pendingAmount < 0
    //       const totalExcess = hasOverpayment ? Math.abs(pendingAmount) : 0
    //       const currentStatus = updatedEntry.statuses?.[updatedEntry.statuses.length - 1]?.status

    //       console.log(`Publishing ENTRY_CHANGED for ${updatedEntry.entryNumber}:`, {
    //         hasOverpayment,
    //         totalExcess,
    //         pendingAmount,
    //         currentStatus
    //       });

    //       pubsub.publish("ENTRY_CHANGED", {
    //         entryChanged: {
    //           type: "UPDATE",
    //           entry: {
    //             _id: updatedEntry._id,
    //             dateUpdated: new Date(),
    //             entryNumber: updatedEntry.entryNumber,
    //             entryKey: updatedEntry.entryKey,
    //             playerList: {
    //               player1Name: `${updatedEntry.player1Entry.firstName} ${updatedEntry.player1Entry.lastName}`,
    //               player2Name: updatedEntry.player2Entry
    //                 ? `${updatedEntry.player2Entry.firstName} ${updatedEntry.player2Entry.lastName}`
    //                 : null,
    //             },
    //             eventName: updatedEntry.event.name,
    //             tournamentName: updatedEntry.event.tournament.name,
    //             club: updatedEntry.club,
    //             isInSoftware: updatedEntry.isInSoftware,
    //             isEarlyBird: updatedEntry.isEarlyBird,
    //             currentStatus: currentStatus || EntryStatus.PENDING,
    //             hasOverpayment: hasOverpayment,
    //             totalExcess: totalExcess,
    //           },
    //         },
    //       })
    //     }

    //     // Send email
    //     const tournament = entries[0]?.event?.tournament as ITournament | undefined
    //     const allEmails = entries.flatMap(entry => [
    //       entry.player1Entry.email,
    //       entry.player2Entry?.email
    //     ]).filter((email): email is string => !!email)

    //     const uniqueEmails = [...new Set(allEmails)]

    //     if (uniqueEmails.length > 0 && tournament) {
    //       try {
    //         await transporter.sendMail({
    //           from: `"${tournament.name}" <${process.env.SMTP_USER}>`,
    //           to: uniqueEmails.join(", "),
    //           cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
    //           subject: `${tournament.name} | Refund Processed`,
    //           html: await render(
    //             createElement(RefundEmail, {
    //               refund,
    //               entries,
    //               tournament,
    //             })
    //           ),
    //         })
    //         console.log('Refund email sent');
    //       } catch (emailError) {
    //         console.error("Failed to send refund email:", emailError)
    //       }
    //     }

    //     console.log('=== Refund process completed ===\n');

    //     return {
    //       ok: true,
    //       message: `Refund of ₱${args.input.amount.toFixed(2)} successfully processed for ${entries.length} entr${entries.length > 1 ? 'ies' : 'y'}.`,
    //     }
    //   } catch (error) {
    //     console.error('=== Refund failed ===');
    //     console.error('Error:', error);

    //     try {
    //       await logsModel.create({
    //         user: ctx.user?._id || null,
    //         action: `Refund failed for entries: ${args.input.entryList?.join(', ') || 'unknown'}`,
    //         metadata: {
    //           error: error instanceof Error ? error.message : String(error),
    //           refundAmount: args.input.amount,
    //           entryNumbers: args.input.entryList,
    //           attemptedBy: ctx.user ? {
    //             userId: ctx.user._id,
    //             email: ctx.user.email,
    //             name: ctx.user.name,
    //           } : null,
    //         },
    //       })
    //     } catch (logError) {
    //       console.error("Failed to create error log:", logError)
    //     }

    //     throw error
    //   }
    // }),

    // createRefund: compose(
    //   validateAuth({
    //     allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
    //   }),
    //   validateInput(CreateRefundSchema)
    // )(async (_: any, args: { input: IRefundInput }, ctx: IContext) => {
    //   try {
    //     const entries = await Entry.find({
    //       entryNumber: { $in: args.input.entryList }
    //     }).populate([
    //       {
    //         path: "event",
    //         populate: { path: "tournament" },
    //       },
    //       {
    //         path: "player1Entry player2Entry",
    //       },
    //     ])

    //     if (!entries.length) {
    //       throw new GraphQLError("No entries found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })
    //     }

    //     console.log('=== Processing refund for entries ===');
    //     console.log('Entry numbers:', args.input.entryList);
    //     console.log('Found entries:', entries.map(e => ({
    //       entryNumber: e.entryNumber,
    //       id: e._id
    //     })));

    //     interface EntryData {
    //       entry: typeof entries[0];
    //       currentPendingAmount: number;
    //       totalPaid: number;
    //       refundableAmount: number;
    //       eventPrice: number;
    //       hasExcess: boolean;
    //       excessAmount: number;
    //       paidAmount: number;
    //     }

    //     let totalRefundableAmount = 0
    //     const entriesData: EntryData[] = []

    //     for (const entry of entries) {
    //       console.log(`\n--- Processing entry: ${entry.entryNumber} ---`);

    //       console.log('All transactions for this entry:');
    //       if (entry.transactions && entry.transactions.length > 0) {
    //         entry.transactions.forEach((t, idx) => {
    //           console.log(`  Transaction ${idx}:`, {
    //             transactionId: t.transactionId,
    //             transactionType: t.transactionType,
    //             amountChanged: t.amountChanged,
    //             pendingAmount: t.pendingAmount,
    //             transactionDate: t.transactionDate
    //           });
    //         });
    //       }

    //       const lastTransaction = entry.transactions?.[entry.transactions.length - 1]
    //       const currentPendingAmount = lastTransaction?.pendingAmount || 0

    //       // Calculate total paid from all BALANCE_PAYMENT transactions (positive amounts only)
    //       const totalPaid = entry.transactions
    //         ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT && t.amountChanged > 0)
    //         .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0

    //       // Calculate refundable amount (total paid - what's left pending)
    //       const refundableAmount = totalPaid - currentPendingAmount

    //       // Check if there's excess (negative pending amount - overpayment)
    //       const hasExcess = currentPendingAmount < 0
    //       const excessAmount = hasExcess ? Math.abs(currentPendingAmount) : 0

    //       // Calculate event price for status determination
    //       const eventPrice = entry.event.type === "DOUBLES"
    //         ? (entry.isEarlyBird
    //           ? (entry.event.earlyBirdPricePerPlayer || 0) * 2
    //           : (entry.event.pricePerPlayer || 0) * 2)
    //         : (entry.isEarlyBird
    //           ? (entry.event.earlyBirdPricePerPlayer || 0)
    //           : (entry.event.pricePerPlayer || 0))

    //       console.log('Entry summary:', {
    //         currentPendingAmount,
    //         totalPaid,
    //         refundableAmount,
    //         hasExcess,
    //         excessAmount,
    //         eventPrice
    //       });

    //       if (refundableAmount > 0) {
    //         totalRefundableAmount += refundableAmount
    //         entriesData.push({
    //           entry,
    //           currentPendingAmount,
    //           totalPaid,
    //           refundableAmount,
    //           eventPrice,
    //           hasExcess,
    //           excessAmount,
    //           paidAmount: totalPaid - excessAmount,
    //         })
    //       }
    //     }

    //     if (entriesData.length === 0) {
    //       throw new GraphQLError("No refundable amount available for selected entries", {
    //         extensions: { code: "INVALID_OPERATION" },
    //       })
    //     }

    //     console.log('\n=== Creating refund record ===');
    //     const refund = await Refund.create({
    //       ...args.input,
    //       entryList: entries.map(e => e._id),
    //       uploadedBy: ctx.user?._id,
    //     })
    //     console.log('Refund created:', {
    //       id: refund._id,
    //       referenceNumber: refund.referenceNumber,
    //       amount: refund.amount
    //     });

    //     let remainingAmount = args.input.amount
    //     const updatedEntries: typeof entries = []

    //     for (let i = 0; i < entriesData.length; i++) {
    //       const { entry, currentPendingAmount, refundableAmount, totalPaid, eventPrice, hasExcess, excessAmount }: any = entriesData[i]

    //       let entryRefundAmount = 0

    //       if (i === entriesData.length - 1) {
    //         entryRefundAmount = Number(remainingAmount.toFixed(2))
    //       } else {
    //         entryRefundAmount = Number(Math.min(
    //           (refundableAmount / totalRefundableAmount) * args.input.amount,
    //           refundableAmount,
    //           remainingAmount
    //         ).toFixed(2))
    //       }

    //       if (entryRefundAmount <= 0) continue

    //       console.log(`entryRefundAmount: ${entryRefundAmount}`);

    //       // Calculate new pending amount after refund
    //       let newPendingAmount: number
    //       let refundAppliedToExcess = 0
    //       let excessAfterRefund = 0
    //       let overRefundAmount = 0

    //       if (hasExcess) {
    //         // First, use refund to eliminate the excess (negative pending amount)
    //         refundAppliedToExcess = Math.min(entryRefundAmount, excessAmount)

    //         // Calculate remaining refund after excess is eliminated
    //         const refundAfterExcess = entryRefundAmount - refundAppliedToExcess

    //         // New pending amount: if refundAfterExcess > 0, it becomes positive (over-refund)
    //         // If refundAfterExcess === 0, pending amount becomes 0 (exact refund)
    //         newPendingAmount = Number((currentPendingAmount + refundAppliedToExcess + refundAfterExcess).toFixed(2))

    //         // Calculate over-refund amount (if we refunded more than the excess)
    //         overRefundAmount = refundAfterExcess

    //         // Calculate if there's still excess after refund
    //         excessAfterRefund = Math.max(0, excessAmount - refundAppliedToExcess)

    //         console.log(`Has excess: refundAppliedToExcess=${refundAppliedToExcess}, refundAfterExcess=${refundAfterExcess}`);
    //       } else {
    //         // No excess, so all refund goes to over-refund
    //         newPendingAmount = Number((currentPendingAmount + entryRefundAmount).toFixed(2))
    //         overRefundAmount = entryRefundAmount
    //         console.log(`No excess, creating over-refund: ${newPendingAmount}`);
    //       }

    //       const isOverRefund = newPendingAmount > 0;

    //       console.log(`Debug - newPendingAmount: ${newPendingAmount}, isOverRefund: ${isOverRefund}, overRefundAmount: ${overRefundAmount}`);

    //       let reasonMessage = `Refund of ₱${entryRefundAmount.toFixed(2)} - Refund Ref: ${refund.referenceNumber}.`
    //       if (hasExcess && refundAppliedToExcess > 0) {
    //         reasonMessage += ` ₱${refundAppliedToExcess.toFixed(2)} applied to excess.`
    //       }
    //       if (isOverRefund) {
    //         reasonMessage += ` This creates an over-refund of ₱${overRefundAmount.toFixed(2)}.`
    //       }
    //       reasonMessage += ` Reason: ${args.input.remarks || 'No reason provided'}`

    //       // Create timestamps with slight delay to ensure order
    //       const refundTimestamp = new Date()
    //       const balanceTimestamp = new Date(refundTimestamp.getTime() + 1000) // Add 1 second later

    //       // First, add the REFUND_PAYMENT transaction
    //       await Entry.findByIdAndUpdate(
    //         entry._id,
    //         {
    //           $push: {
    //             transactions: {
    //               transactionId: refund._id.toString(),
    //               transactionType: TransactionType.REFUND_PAYMENT,
    //               pendingAmount: newPendingAmount,
    //               amountChanged: -entryRefundAmount,
    //               transactionDate: refundTimestamp,
    //             },
    //           },
    //         }
    //       )

    //       // if (isOverRefund && overRefundAmount > 0) {
    //       //   console.log(`Adding BALANCE_PAYMENT transaction for over-refund of ₱${overRefundAmount}`);

    //       //   const balanceAmount = overRefundAmount;

    //       //   await Entry.findByIdAndUpdate(
    //       //     entry._id,
    //       //     {
    //       //       $push: {
    //       //         transactions: {
    //       //           transactionId: refund._id.toString(),
    //       //           transactionType: TransactionType.BALANCE_PAYMENT,
    //       //           pendingAmount: newPendingAmount,
    //       //           amountChanged: balanceAmount,
    //       //           transactionDate: balanceTimestamp,
    //       //         },
    //       //       },
    //       //     }
    //       //   )
    //       // } else {
    //       //   // Get the latest BALANCE_PAYMENT transaction from this entry
    //       //   const entryWithTransactions = await Entry.findById(entry._id).select('transactions');

    //       //   let latestBalanceTxId = refund._id.toString()
    //       //   let originalAmountChanged = 0

    //       //   if (entryWithTransactions && entryWithTransactions.transactions) {
    //       //     const balanceTransactions = entryWithTransactions.transactions
    //       //       .filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT)
    //       //       .sort((a, b) => new Date(b.transactionDate).getTime() - new Date(a.transactionDate).getTime());

    //       //     if (balanceTransactions.length > 0) {
    //       //       const latestTransaction = balanceTransactions[0];
    //       //       if (latestTransaction) {
    //       //         latestBalanceTxId = latestTransaction.transactionId;
    //       //         originalAmountChanged = latestTransaction.amountChanged;
    //       //         console.log(`Using latest BALANCE_PAYMENT transaction ID: ${latestBalanceTxId} with amountChanged: ${originalAmountChanged}`);
    //       //       }
    //       //     }
    //       //   }

    //       //   const netAmountPaid = totalPaid - entryRefundAmount;

    //       //   let pendAmount = newPendingAmount;

    //       //   let balanceAmounts = netAmountPaid;

    //       //   console.log(`Creating BALANCE_PAYMENT with:`);
    //       //   console.log(`  - pendingAmount: ${pendAmount} (remaining balance)`);
    //       //   console.log(`  - amountChanged: ${balanceAmounts} (net amount paid after refund of ₱${entryRefundAmount})`);
    //       //   console.log(`  - transactionId: ${latestBalanceTxId} (linking to original payment)`);

    //       //   await Entry.findByIdAndUpdate(
    //       //     entry._id,
    //       //     {
    //       //       $push: {
    //       //         transactions: {
    //       //           transactionId: latestBalanceTxId,
    //       //           transactionType: TransactionType.BALANCE_PAYMENT,
    //       //           pendingAmount: pendAmount,
    //       //           amountChanged: balanceAmounts,
    //       //           transactionDate: balanceTimestamp,
    //       //         },
    //       //       },
    //       //     }
    //       //   )
    //       // }

    //       if (isOverRefund && overRefundAmount > 0) {
    //         // ✅ OVER-REFUND CASE - amountChanged should be 0, pendingAmount shows what they owe
    //         console.log(`Adding BALANCE_PAYMENT transaction for over-refund of ₱${overRefundAmount}`);

    //         // Get the entry's current status first
    //         const currentEntry = await Entry.findById(entry._id).select('statuses');
    //         const lastStatus = currentEntry?.statuses?.[currentEntry.statuses.length - 1]?.status;
    //         const isCancelled = lastStatus === EntryStatus.CANCELLED;

    //         // Get the latest BALANCE_PAYMENT transaction from this entry
    //         const entryWithTransactions = await Entry.findById(entry._id).select('transactions');

    //         let latestBalanceTxId = refund._id.toString()
    //         let originalAmountChanged = 0

    //         if (entryWithTransactions && entryWithTransactions.transactions) {
    //           const balanceTransactions = entryWithTransactions.transactions
    //             .filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT)
    //             .sort((a, b) => new Date(b.transactionDate).getTime() - new Date(a.transactionDate).getTime());

    //           if (balanceTransactions.length > 0) {
    //             const latestTransaction = balanceTransactions[0];
    //             if (latestTransaction) {
    //               latestBalanceTxId = latestTransaction.transactionId;
    //               originalAmountChanged = latestTransaction.amountChanged;
    //               console.log(`Using latest BALANCE_PAYMENT transaction ID: ${latestBalanceTxId} with amountChanged: ${originalAmountChanged}`);
    //             }
    //           }
    //         }

    //         let pendAmount = newPendingAmount
    //         let balanceAmounts = 0

    //         const updateObject: any = {
    //           $push: {
    //             transactions: {
    //               transactionId: latestBalanceTxId,
    //               transactionType: TransactionType.BALANCE_PAYMENT,
    //               pendingAmount: pendAmount,
    //               amountChanged: balanceAmounts,
    //               transactionDate: balanceTimestamp,
    //             },
    //           },
    //         };

    //         if (!isCancelled) {
    //           if (!updateObject.$push.statuses) {
    //             updateObject.$push.statuses = [];
    //           }
    //           updateObject.$push.statuses.push({
    //             status: EntryStatus.PAYMENT_PARTIALLY_PAID,
    //             date: new Date(),
    //             by: ctx.user?._id,
    //             reason: `Over-refund of ₱${overRefundAmount.toFixed(2)} created. New balance due: ₱${pendAmount.toFixed(2)}. Refund Ref: ${refund.referenceNumber}`,
    //           });
    //           console.log(`Entry is not cancelled, updating status to PAYMENT_PARTIALLY_PAID`);
    //         } else {
    //           console.log(`Entry is CANCELLED, keeping status as CANCELLED`);
    //         }

    //         await Entry.findByIdAndUpdate(
    //           entry._id,
    //           updateObject
    //         )
    //       }

    //       const fullyUpdatedEntry = await Entry.findById(entry._id)
    //         .populate([
    //           {
    //             path: "event",
    //             populate: { path: "tournament" },
    //           },
    //           {
    //             path: "player1Entry player2Entry",
    //           },
    //         ])

    //       if (fullyUpdatedEntry) {
    //         // Sort transactions by date to ensure they're in the correct order
    //         if (fullyUpdatedEntry.transactions) {
    //           fullyUpdatedEntry.transactions.sort((a, b) =>
    //             new Date(a.transactionDate).getTime() - new Date(b.transactionDate).getTime()
    //           );
    //         }
    //         console.log(`Entry ${entry.entryNumber} updated successfully with ${isOverRefund ? '2' : '1'} new transaction(s)`);
    //         updatedEntries.push(fullyUpdatedEntry)
    //       }

    //       remainingAmount = Number((remainingAmount - entryRefundAmount).toFixed(2))
    //     }

    //     try {
    //       const entryNumbers = entries.map(e => e.entryNumber).join(', ')
    //       await logsModel.create({
    //         user: ctx.user?._id,
    //         action: `Processed refund of ₱${args.input.amount.toFixed(2)} for entries: ${entryNumbers}`,
    //         metadata: {
    //           refundId: refund._id,
    //           refundReference: refund.referenceNumber,
    //           refundAmount: args.input.amount,
    //           entryNumbers: entries.map(e => e.entryNumber),
    //           reason: args.input.remarks || 'No reason provided',
    //           processedBy: {
    //             userId: ctx.user?._id,
    //             email: ctx.user?.email,
    //             name: ctx.user?.name,
    //           },
    //         },
    //       })
    //       console.log('Refund log created');
    //     } catch (logError) {
    //       console.error("Failed to create refund log:", logError)
    //     }

    //     pubsub.publish(SUB_TRIGGER, {
    //       refundChanged: {
    //         type: "CREATE",
    //         refund: {
    //           _id: refund._id,
    //           payerName: refund.payerName,
    //           referenceNumber: refund.referenceNumber,
    //           amount: refund.amount,
    //           method: refund.method,
    //           refundDate: refund.refundDate,
    //           entries: entries.map(e => e.entryNumber).join(', '),
    //         },
    //       },
    //     })

    //     // Publish entry changed events
    //     for (const updatedEntry of updatedEntries) {
    //       const latestTransaction = updatedEntry.transactions?.[updatedEntry.transactions.length - 1]
    //       const pendingAmount = latestTransaction?.pendingAmount ?? 0
    //       const hasOverpayment = pendingAmount < 0
    //       const hasOverRefund = pendingAmount > 0 // New state!
    //       const totalExcess = hasOverpayment ? Math.abs(pendingAmount) : 0
    //       const totalOverRefund = hasOverRefund ? pendingAmount : 0
    //       const currentStatus = updatedEntry.statuses?.[updatedEntry.statuses.length - 1]?.status

    //       console.log(`Publishing ENTRY_CHANGED for ${updatedEntry.entryNumber}:`, {
    //         hasOverpayment,
    //         hasOverRefund,
    //         pendingAmount,
    //         totalExcess,
    //         totalOverRefund,
    //         currentStatus
    //       });

    //       pubsub.publish("ENTRY_CHANGED", {
    //         entryChanged: {
    //           type: "UPDATE",
    //           entry: {
    //             _id: updatedEntry._id,
    //             dateUpdated: new Date(),
    //             entryNumber: updatedEntry.entryNumber,
    //             entryKey: updatedEntry.entryKey,
    //             playerList: {
    //               player1Name: `${updatedEntry.player1Entry.firstName} ${updatedEntry.player1Entry.lastName}`,
    //               player2Name: updatedEntry.player2Entry
    //                 ? `${updatedEntry.player2Entry.firstName} ${updatedEntry.player2Entry.lastName}`
    //                 : null,
    //             },
    //             eventName: updatedEntry.event.name,
    //             tournamentName: updatedEntry.event.tournament.name,
    //             club: updatedEntry.club,
    //             isInSoftware: updatedEntry.isInSoftware,
    //             isEarlyBird: updatedEntry.isEarlyBird,
    //             currentStatus: currentStatus || EntryStatus.PENDING,
    //             hasOverpayment: hasOverpayment,
    //             totalExcess: totalExcess,
    //           },
    //         },
    //       })
    //     }

    //     // Send email
    //     const tournament = entries[0]?.event?.tournament as ITournament | undefined
    //     const allEmails = entries.flatMap(entry => [
    //       entry.player1Entry.email,
    //       entry.player2Entry?.email
    //     ]).filter((email): email is string => !!email)

    //     const uniqueEmails = [...new Set(allEmails)]

    //     if (uniqueEmails.length > 0 && tournament) {
    //       try {
    //         await transporter.sendMail({
    //           from: `"${tournament.name}" <${process.env.SMTP_USER}>`,
    //           to: uniqueEmails.join(", "),
    //           cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
    //           subject: `${tournament.name} | Refund Processed`,
    //           html: await render(
    //             createElement(RefundEmail, {
    //               refund,
    //               entries,
    //               tournament,
    //             })
    //           ),
    //         })
    //         console.log('Refund email sent');
    //       } catch (emailError) {
    //         console.error("Failed to send refund email:", emailError)
    //       }
    //     }

    //     console.log('=== Refund process completed ===\n');

    //     return {
    //       ok: true,
    //       message: `Refund of ₱${args.input.amount.toFixed(2)} successfully processed for ${entries.length} entr${entries.length > 1 ? 'ies' : 'y'}.`,
    //     }
    //   } catch (error) {
    //     console.error('=== Refund failed ===');
    //     console.error('Error:', error);

    //     try {
    //       await logsModel.create({
    //         user: ctx.user?._id || null,
    //         action: `Refund failed for entries: ${args.input.entryList?.join(', ') || 'unknown'}`,
    //         metadata: {
    //           error: error instanceof Error ? error.message : String(error),
    //           refundAmount: args.input.amount,
    //           entryNumbers: args.input.entryList,
    //           attemptedBy: ctx.user ? {
    //             userId: ctx.user._id,
    //             email: ctx.user.email,
    //             name: ctx.user.name,
    //           } : null,
    //         },
    //       })
    //     } catch (logError) {
    //       console.error("Failed to create error log:", logError)
    //     }

    //     throw error
    //   }
    // }),

    // createRefund: compose(
    //   validateAuth({
    //     allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
    //   }),
    //   validateInput(CreateRefundSchema)
    // )(async (_: any, args: { input: IRefundInput }, ctx: IContext) => {
    //   try {
    //     const entries = await Entry.find({
    //       entryNumber: { $in: args.input.entryList }
    //     }).populate([
    //       {
    //         path: "event",
    //         populate: { path: "tournament" },
    //       },
    //       {
    //         path: "player1Entry player2Entry",
    //       },
    //     ])

    //     if (!entries.length) {
    //       throw new GraphQLError("No entries found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })
    //     }

    //     console.log('=== Processing refund for entries ===');
    //     console.log('Entry numbers:', args.input.entryList);
    //     console.log('Found entries:', entries.map(e => ({
    //       entryNumber: e.entryNumber,
    //       id: e._id
    //     })));

    //     interface EntryData {
    //       entry: typeof entries[0];
    //       currentPendingAmount: number;
    //       totalPaid: number;
    //       refundableAmount: number;
    //       eventPrice: number;
    //       hasExcess: boolean;
    //       excessAmount: number;
    //       paidAmount: number;
    //     }

    //     let totalRefundableAmount = 0
    //     const entriesData: EntryData[] = []

    //     for (const entry of entries) {
    //       console.log(`\n--- Processing entry: ${entry.entryNumber} ---`);

    //       console.log('All transactions for this entry:');
    //       if (entry.transactions && entry.transactions.length > 0) {
    //         entry.transactions.forEach((t, idx) => {
    //           console.log(`  Transaction ${idx}:`, {
    //             transactionId: t.transactionId,
    //             transactionType: t.transactionType,
    //             amountChanged: t.amountChanged,
    //             pendingAmount: t.pendingAmount,
    //             transactionDate: t.transactionDate
    //           });
    //         });
    //       }

    //       const lastTransaction = entry.transactions?.[entry.transactions.length - 1]
    //       const currentPendingAmount = lastTransaction?.pendingAmount || 0

    //       // Calculate total paid from all BALANCE_PAYMENT transactions (positive amounts only)
    //       const totalPaid = entry.transactions
    //         ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT && t.amountChanged > 0)
    //         .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0

    //       // Calculate refundable amount (total paid - what's left pending)
    //       const refundableAmount = totalPaid - currentPendingAmount

    //       // Check if there's excess (negative pending amount - overpayment)
    //       const hasExcess = currentPendingAmount < 0
    //       const excessAmount = hasExcess ? Math.abs(currentPendingAmount) : 0

    //       // Calculate event price for status determination
    //       const eventPrice = entry.event.type === "DOUBLES"
    //         ? (entry.isEarlyBird
    //           ? (entry.event.earlyBirdPricePerPlayer || 0) * 2
    //           : (entry.event.pricePerPlayer || 0) * 2)
    //         : (entry.isEarlyBird
    //           ? (entry.event.earlyBirdPricePerPlayer || 0)
    //           : (entry.event.pricePerPlayer || 0))

    //       console.log('Entry summary:', {
    //         currentPendingAmount,
    //         totalPaid,
    //         refundableAmount,
    //         hasExcess,
    //         excessAmount,
    //         eventPrice
    //       });

    //       if (refundableAmount > 0) {
    //         totalRefundableAmount += refundableAmount
    //         entriesData.push({
    //           entry,
    //           currentPendingAmount,
    //           totalPaid,
    //           refundableAmount,
    //           eventPrice,
    //           hasExcess,
    //           excessAmount,
    //           paidAmount: totalPaid - excessAmount,
    //         })
    //       }
    //     }

    //     if (entriesData.length === 0) {
    //       throw new GraphQLError("No refundable amount available for selected entries", {
    //         extensions: { code: "INVALID_OPERATION" },
    //       })
    //     }

    //     console.log('\n=== Creating refund record ===');
    //     const refund = await Refund.create({
    //       ...args.input,
    //       entryList: entries.map(e => e._id),
    //       uploadedBy: ctx.user?._id,
    //     })
    //     console.log('Refund created:', {
    //       id: refund._id,
    //       referenceNumber: refund.referenceNumber,
    //       amount: refund.amount
    //     });

    //     let remainingAmount = args.input.amount
    //     const updatedEntries: typeof entries = []

    //     for (let i = 0; i < entriesData.length; i++) {
    //       const { entry, currentPendingAmount, refundableAmount, totalPaid, eventPrice, hasExcess, excessAmount }: any = entriesData[i]

    //       let entryRefundAmount = 0

    //       if (i === entriesData.length - 1) {
    //         entryRefundAmount = Number(remainingAmount.toFixed(2))
    //       } else {
    //         entryRefundAmount = Number(Math.min(
    //           (refundableAmount / totalRefundableAmount) * args.input.amount,
    //           refundableAmount,
    //           remainingAmount
    //         ).toFixed(2))
    //       }

    //       if (entryRefundAmount <= 0) continue

    //       console.log(`entryRefundAmount: ${entryRefundAmount}`);

    //       // Get the entry's current status first
    //       const currentEntry = await Entry.findById(entry._id).select('statuses');
    //       const lastStatus = currentEntry?.statuses?.[currentEntry.statuses.length - 1]?.status;
    //       const isCancelled = lastStatus === EntryStatus.CANCELLED;

    //       // Calculate new pending amount after refund based on status
    //       let newPendingAmount: number
    //       let refundAppliedToExcess = 0
    //       let excessAfterRefund = 0
    //       let overRefundAmount = 0

    //       if (isCancelled) {
    //         // 🟢 CANCELLED STATUS - Ignore excess, refund from principal only
    //         console.log(`Entry is CANCELLED - excess: ₱${excessAmount} (untouched), principal: ₱${totalPaid}`);

    //         // Refund comes entirely from principal
    //         const refundFromPrincipal = entryRefundAmount;

    //         // Calculate remaining principal
    //         const remainingPrincipal = totalPaid - refundFromPrincipal;

    //         // Excess remains unchanged
    //         // For cancelled entries, pendingAmount should still show the excess (negative)
    //         // But we also need to track how much principal is left to refund
    //         // Let's keep pendingAmount as the excess (negative)
    //         newPendingAmount = -excessAmount; // Keep excess untouched (-200)

    //         // Update the BALANCE_PAYMENT transaction - keep excess untouched
    //         await Entry.updateOne(
    //           {
    //             _id: entry._id,
    //             "transactions.transactionType": TransactionType.BALANCE_PAYMENT
    //           },
    //           {
    //             $set: {
    //               "transactions.$.pendingAmount": -excessAmount // Keep excess as negative
    //             }
    //           }
    //         );

    //         console.log(`Refunded from principal: ₱${refundFromPrincipal}`);
    //         console.log(`Remaining principal to refund: ₱${remainingPrincipal}`);
    //         console.log(`Excess remains: ₱${excessAmount} (untouched)`);

    //         overRefundAmount = 0;

    //       } else if (hasExcess) {
    //         // 🟢 NORMAL STATUS WITH EXCESS - First apply to excess, then to balance
    //         refundAppliedToExcess = Math.min(entryRefundAmount, excessAmount)

    //         const refundAfterExcess = entryRefundAmount - refundAppliedToExcess

    //         newPendingAmount = Number((currentPendingAmount + refundAppliedToExcess + refundAfterExcess).toFixed(2))
    //         overRefundAmount = refundAfterExcess

    //         excessAfterRefund = Math.max(0, excessAmount - refundAppliedToExcess)

    //         console.log(`Has excess: refundAppliedToExcess=${refundAppliedToExcess}, refundAfterExcess=${refundAfterExcess}`);

    //       } else {
    //         // 🟢 NORMAL STATUS NO EXCESS - All refund goes to over-refund
    //         newPendingAmount = Number((currentPendingAmount + entryRefundAmount).toFixed(2))
    //         overRefundAmount = entryRefundAmount
    //         console.log(`No excess, creating over-refund: ${newPendingAmount}`);
    //       }

    //       const isOverRefund = newPendingAmount > 0;

    //       console.log(`Debug - newPendingAmount: ${newPendingAmount}, isOverRefund: ${isOverRefund}, overRefundAmount: ${overRefundAmount}`);

    //       let reasonMessage = `Refund of ₱${entryRefundAmount.toFixed(2)} - Refund Ref: ${refund.referenceNumber}.`
    //       if (hasExcess && refundAppliedToExcess > 0) {
    //         reasonMessage += ` ₱${refundAppliedToExcess.toFixed(2)} applied to excess.`
    //       }
    //       if (isOverRefund) {
    //         reasonMessage += ` This creates an over-refund of ₱${overRefundAmount.toFixed(2)}.`
    //       }
    //       reasonMessage += ` Reason: ${args.input.remarks || 'No reason provided'}`

    //       // Create timestamps with slight delay to ensure order
    //       const refundTimestamp = new Date()
    //       const balanceTimestamp = new Date(refundTimestamp.getTime() + 1000) // Add 1 second later

    //       // First, add the REFUND_PAYMENT transaction
    //       await Entry.findByIdAndUpdate(
    //         entry._id,
    //         {
    //           $push: {
    //             transactions: {
    //               transactionId: refund._id.toString(),
    //               transactionType: TransactionType.REFUND_PAYMENT,
    //               pendingAmount: newPendingAmount,
    //               amountChanged: -entryRefundAmount,
    //               transactionDate: refundTimestamp,
    //             },
    //           },
    //         }
    //       )

    //       // Handle BALANCE_PAYMENT for over-refund cases (only for non-cancelled entries)
    //       if (isOverRefund && overRefundAmount > 0 && !isCancelled) {
    //         console.log(`Adding BALANCE_PAYMENT transaction for over-refund of ₱${overRefundAmount}`);

    //         // Get the latest BALANCE_PAYMENT transaction from this entry
    //         const entryWithTransactions = await Entry.findById(entry._id).select('transactions');

    //         let latestBalanceTxId = refund._id.toString()
    //         let originalAmountChanged = 0

    //         if (entryWithTransactions && entryWithTransactions.transactions) {
    //           const balanceTransactions = entryWithTransactions.transactions
    //             .filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT)
    //             .sort((a, b) => new Date(b.transactionDate).getTime() - new Date(a.transactionDate).getTime());

    //           if (balanceTransactions.length > 0) {
    //             const latestTransaction = balanceTransactions[0];
    //             if (latestTransaction) {
    //               latestBalanceTxId = latestTransaction.transactionId;
    //               originalAmountChanged = latestTransaction.amountChanged;
    //               console.log(`Using latest BALANCE_PAYMENT transaction ID: ${latestBalanceTxId} with amountChanged: ${originalAmountChanged}`);
    //             }
    //           }
    //         }

    //         let pendAmount = newPendingAmount
    //         let balanceAmounts = 0

    //         const updateObject: any = {
    //           $push: {
    //             transactions: {
    //               transactionId: latestBalanceTxId,
    //               transactionType: TransactionType.BALANCE_PAYMENT,
    //               pendingAmount: pendAmount,
    //               amountChanged: balanceAmounts,
    //               transactionDate: balanceTimestamp,
    //             },
    //           },
    //         };

    //         // Add status update for non-cancelled entries with over-refund
    //         if (!isCancelled) {
    //           if (!updateObject.$push.statuses) {
    //             updateObject.$push.statuses = [];
    //           }
    //           updateObject.$push.statuses.push({
    //             status: EntryStatus.PAYMENT_PARTIALLY_PAID,
    //             date: new Date(),
    //             by: ctx.user?._id,
    //             reason: `Over-refund of ₱${overRefundAmount.toFixed(2)} created. New balance due: ₱${pendAmount.toFixed(2)}. Refund Ref: ${refund.referenceNumber}`,
    //           });
    //           console.log(`Entry is not cancelled, updating status to PAYMENT_PARTIALLY_PAID`);
    //         }

    //         await Entry.findByIdAndUpdate(
    //           entry._id,
    //           updateObject
    //         )
    //       }

    //       // Fetch the fully updated entry with all new transactions, sorted by date
    //       const fullyUpdatedEntry = await Entry.findById(entry._id)
    //         .populate([
    //           {
    //             path: "event",
    //             populate: { path: "tournament" },
    //           },
    //           {
    //             path: "player1Entry player2Entry",
    //           },
    //         ])

    //       if (fullyUpdatedEntry) {
    //         // Sort transactions by date to ensure they're in the correct order
    //         if (fullyUpdatedEntry.transactions) {
    //           fullyUpdatedEntry.transactions.sort((a, b) =>
    //             new Date(a.transactionDate).getTime() - new Date(b.transactionDate).getTime()
    //           );
    //         }
    //         console.log(`Entry ${entry.entryNumber} updated successfully with ${(isOverRefund && !isCancelled) ? '2' : '1'} new transaction(s)`);
    //         updatedEntries.push(fullyUpdatedEntry)
    //       }

    //       remainingAmount = Number((remainingAmount - entryRefundAmount).toFixed(2))
    //     }

    //     try {
    //       const entryNumbers = entries.map(e => e.entryNumber).join(', ')
    //       await logsModel.create({
    //         user: ctx.user?._id,
    //         action: `Processed refund of ₱${args.input.amount.toFixed(2)} for entries: ${entryNumbers}`,
    //         metadata: {
    //           refundId: refund._id,
    //           refundReference: refund.referenceNumber,
    //           refundAmount: args.input.amount,
    //           entryNumbers: entries.map(e => e.entryNumber),
    //           reason: args.input.remarks || 'No reason provided',
    //           processedBy: {
    //             userId: ctx.user?._id,
    //             email: ctx.user?.email,
    //             name: ctx.user?.name,
    //           },
    //         },
    //       })
    //       console.log('Refund log created');
    //     } catch (logError) {
    //       console.error("Failed to create refund log:", logError)
    //     }

    //     pubsub.publish(SUB_TRIGGER, {
    //       refundChanged: {
    //         type: "CREATE",
    //         refund: {
    //           _id: refund._id,
    //           payerName: refund.payerName,
    //           referenceNumber: refund.referenceNumber,
    //           amount: refund.amount,
    //           method: refund.method,
    //           refundDate: refund.refundDate,
    //           entries: entries.map(e => e.entryNumber).join(', '),
    //         },
    //       },
    //     })

    //     // Publish entry changed events with ALL financial fields
    //     for (const updatedEntry of updatedEntries) {
    //       const latestTransaction = updatedEntry.transactions?.[updatedEntry.transactions.length - 1]
    //       const pendingAmount = latestTransaction?.pendingAmount ?? 0
    //       const hasOverpayment = pendingAmount < 0
    //       const hasOverRefund = pendingAmount > 0
    //       const totalExcess = hasOverpayment ? Math.abs(pendingAmount) : 0
    //       const totalOverRefund = hasOverRefund ? pendingAmount : 0
    //       const currentStatus = updatedEntry.statuses?.[updatedEntry.statuses.length - 1]?.status

    //       // ============= ADD THESE CALCULATIONS =============
    //       // Calculate total paid from all BALANCE_PAYMENT transactions
    //       const totalPaid = updatedEntry.transactions
    //         ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT && t.amountChanged > 0)
    //         .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0

    //       // Calculate total refund amount from REFUND_PAYMENT transactions
    //       const totalRefundAmount = updatedEntry.transactions
    //         ?.filter(t => t.transactionType === TransactionType.REFUND_PAYMENT)
    //         .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0

    //       // Check if there are any refunds
    //       const hasRefunds = totalRefundAmount > 0

    //       // Calculate the latest payment amount (optional, but good to have)
    //       const latestPaymentAmount = updatedEntry.transactions
    //         ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT && t.amountChanged > 0)
    //         .sort((a, b) => new Date(b.transactionDate).getTime() - new Date(a.transactionDate).getTime())[0]?.amountChanged || 0
    //       // ==================================================

    //       console.log(`Publishing ENTRY_CHANGED for ${updatedEntry.entryNumber}:`, {
    //         hasOverpayment,
    //         hasOverRefund,
    //         pendingAmount,
    //         totalExcess,
    //         totalOverRefund,
    //         currentStatus,
    //         totalPaid,
    //         totalRefundAmount,
    //         hasRefunds
    //       });

    //       pubsub.publish("ENTRY_CHANGED", {
    //         entryChanged: {
    //           type: "REFUND",
    //           entry: {
    //             _id: updatedEntry._id,
    //             dateUpdated: new Date(),
    //             entryNumber: updatedEntry.entryNumber,
    //             entryKey: updatedEntry.entryKey,
    //             playerList: {
    //               player1Name: `${updatedEntry.player1Entry.firstName} ${updatedEntry.player1Entry.lastName}`,
    //               player2Name: updatedEntry.player2Entry
    //                 ? `${updatedEntry.player2Entry.firstName} ${updatedEntry.player2Entry.lastName}`
    //                 : null,
    //             },
    //             eventName: updatedEntry.event.name,
    //             tournamentName: updatedEntry.event.tournament.name,
    //             club: updatedEntry.club,
    //             isInSoftware: updatedEntry.isInSoftware,
    //             isEarlyBird: updatedEntry.isEarlyBird,
    //             currentStatus: currentStatus || EntryStatus.PENDING,
    //             hasOverpayment: hasOverpayment,
    //             totalExcess: totalExcess,
    //             pendingAmount: pendingAmount,
    //             totalPaid: totalPaid,
    //             totalRefundAmount: totalRefundAmount,
    //             hasRefunds: hasRefunds,
    //             latestPaymentAmount: latestPaymentAmount,
    //           },
    //         },
    //       })
    //     }

    //     // ============= MOVE EMAIL SENDING TO ASYNC BACKGROUND TASK =============
    //     // Don't await - let it run in the background
    //     Promise.resolve().then(async () => {
    //       try {
    //         const tournament = entries[0]?.event?.tournament as ITournament | undefined
    //         if (!tournament) {
    //           console.error("Tournament not found for refund email notification");
    //           return;
    //         }

    //         const allEmails = entries.flatMap(entry => [
    //           entry.player1Entry.email,
    //           entry.player2Entry?.email
    //         ]).filter((email): email is string => !!email)

    //         const uniqueEmails = [...new Set(allEmails)]

    //         if (uniqueEmails.length === 0) {
    //           console.error("No valid email addresses found for refund notification");
    //           return;
    //         }

    //         await transporter.sendMail({
    //           from: `"${tournament.name}" <${process.env.SMTP_USER}>`,
    //           to: uniqueEmails.join(", "),
    //           cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
    //           subject: `${tournament.name} | Refund Processed`,
    //           html: await render(
    //             createElement(RefundEmail, {
    //               refund,
    //               entries,
    //               tournament,
    //             })
    //           ),
    //         });

    //         console.log(`✓ Refund email sent for ${refund.referenceNumber}`);
    //       } catch (emailError) {
    //         console.error("Failed to send refund email:", emailError);

    //         try {
    //           await logsModel.create({
    //             user: ctx.user?._id || null,
    //             action: `Failed to send email for refund ${refund.referenceNumber}`,
    //             metadata: {
    //               refundId: refund._id,
    //               refundReference: refund.referenceNumber,
    //               error: emailError instanceof Error ? emailError.message : String(emailError),
    //               entries: entries.map(e => e.entryNumber).join(', '),
    //             }
    //           });
    //         } catch (logError) {
    //           console.error("Failed to log email error:", logError);
    //         }
    //       }
    //     }).catch(error => {
    //       console.error("Unhandled error in refund email sending promise:", error);
    //     });

    //     console.log('=== Refund process completed ===\n');

    //     return {
    //       ok: true,
    //       message: `Refund of ₱${args.input.amount.toFixed(2)} successfully processed for ${entries.length} entr${entries.length > 1 ? 'ies' : 'y'}.`,
    //     }
    //   } catch (error) {
    //     console.error('=== Refund failed ===');
    //     console.error('Error:', error);

    //     try {
    //       await logsModel.create({
    //         user: ctx.user?._id || null,
    //         action: `Refund failed for entries: ${args.input.entryList?.join(', ') || 'unknown'}`,
    //         metadata: {
    //           error: error instanceof Error ? error.message : String(error),
    //           refundAmount: args.input.amount,
    //           entryNumbers: args.input.entryList,
    //           attemptedBy: ctx.user ? {
    //             userId: ctx.user._id,
    //             email: ctx.user.email,
    //             name: ctx.user.name,
    //           } : null,
    //         },
    //       })
    //     } catch (logError) {
    //       console.error("Failed to create error log:", logError)
    //     }

    //     throw error
    //   }
    // }),


    // March 2 Karaan
    // createRefund: compose(
    //   validateAuth({
    //     allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
    //   }),
    //   validateInput(CreateRefundSchema)
    // )(async (_: any, args: { input: IRefundInput }, ctx: IContext) => {
    //   try {
    //     const entries = await Entry.find({
    //       entryNumber: { $in: args.input.entryList }
    //     }).populate([
    //       {
    //         path: "event",
    //         populate: { path: "tournament" },
    //       },
    //       {
    //         path: "player1Entry player2Entry",
    //       },
    //     ])

    //     if (!entries.length) {
    //       throw new GraphQLError("No entries found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })
    //     }

    //     console.log('=== Processing refund for entries ===');
    //     console.log('Entry numbers:', args.input.entryList);
    //     console.log('Found entries:', entries.map(e => ({
    //       entryNumber: e.entryNumber,
    //       id: e._id
    //     })));

    //     interface EntryData {
    //       entry: typeof entries[0];
    //       currentPendingAmount: number;
    //       totalPaid: number;
    //       refundableAmount: number;
    //       eventPrice: number;
    //       hasExcess: boolean;
    //       excessAmount: number;
    //       paidAmount: number;
    //     }

    //     let totalRefundableAmount = 0
    //     const entriesData: EntryData[] = []

    //     for (const entry of entries) {
    //       console.log(`\n--- Processing entry: ${entry.entryNumber} ---`);

    //       console.log('All transactions for this entry:');
    //       if (entry.transactions && entry.transactions.length > 0) {
    //         entry.transactions.forEach((t, idx) => {
    //           console.log(`  Transaction ${idx}:`, {
    //             transactionId: t.transactionId,
    //             transactionType: t.transactionType,
    //             amountChanged: t.amountChanged,
    //             pendingAmount: t.pendingAmount,
    //             transactionDate: t.transactionDate
    //           });
    //         });
    //       }

    //       const lastTransaction = entry.transactions?.[entry.transactions.length - 1]
    //       const currentPendingAmount = lastTransaction?.pendingAmount || 0

    //       // Calculate total paid from all BALANCE_PAYMENT transactions (positive amounts only)
    //       const totalPaid = entry.transactions
    //         ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT && t.amountChanged > 0)
    //         .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0

    //       // Calculate refundable amount (total paid - what's left pending)
    //       const refundableAmount = totalPaid - currentPendingAmount

    //       // Check if there's excess (negative pending amount - overpayment)
    //       const hasExcess = currentPendingAmount < 0
    //       const excessAmount = hasExcess ? Math.abs(currentPendingAmount) : 0

    //       // Calculate event price for status determination
    //       const eventPrice = entry.event.type === "DOUBLES"
    //         ? (entry.isEarlyBird
    //           ? (entry.event.earlyBirdPricePerPlayer || 0) * 2
    //           : (entry.event.pricePerPlayer || 0) * 2)
    //         : (entry.isEarlyBird
    //           ? (entry.event.earlyBirdPricePerPlayer || 0)
    //           : (entry.event.pricePerPlayer || 0))

    //       console.log('Entry summary:', {
    //         currentPendingAmount,
    //         totalPaid,
    //         refundableAmount,
    //         hasExcess,
    //         excessAmount,
    //         eventPrice
    //       });

    //       if (refundableAmount > 0) {
    //         totalRefundableAmount += refundableAmount
    //         entriesData.push({
    //           entry,
    //           currentPendingAmount,
    //           totalPaid,
    //           refundableAmount,
    //           eventPrice,
    //           hasExcess,
    //           excessAmount,
    //           paidAmount: totalPaid - excessAmount,
    //         })
    //       }
    //     }

    //     if (entriesData.length === 0) {
    //       throw new GraphQLError("No refundable amount available for selected entries", {
    //         extensions: { code: "INVALID_OPERATION" },
    //       })
    //     }

    //     console.log('\n=== Creating refund record ===');
    //     const refund = await Refund.create({
    //       ...args.input,
    //       entryList: entries.map(e => e._id),
    //       uploadedBy: ctx.user?._id,
    //     })
    //     console.log('Refund created:', {
    //       id: refund._id,
    //       referenceNumber: refund.referenceNumber,
    //       amount: refund.amount
    //     });

    //     let remainingAmount = args.input.amount
    //     const updatedEntries: typeof entries = []

    //     for (let i = 0; i < entriesData.length; i++) {
    //       const { entry, currentPendingAmount, refundableAmount, totalPaid, eventPrice, hasExcess, excessAmount }: any = entriesData[i]

    //       let entryRefundAmount = 0

    //       if (i === entriesData.length - 1) {
    //         entryRefundAmount = Number(remainingAmount.toFixed(2))
    //       } else {
    //         entryRefundAmount = Number(Math.min(
    //           (refundableAmount / totalRefundableAmount) * args.input.amount,
    //           refundableAmount,
    //           remainingAmount
    //         ).toFixed(2))
    //       }

    //       if (entryRefundAmount <= 0) continue

    //       console.log(`entryRefundAmount: ${entryRefundAmount}`);

    //       // Get the entry's current status
    //       const currentEntry = await Entry.findById(entry._id).select('statuses');
    //       const lastStatus = currentEntry?.statuses?.[currentEntry.statuses.length - 1]?.status;
    //       const isCancelled = lastStatus === EntryStatus.CANCELLED;

    //       // ============= CALCULATE NET PAID AFTER REFUND =============
    //       const netPaidAfterRefund = totalPaid - entryRefundAmount

    //       // Check if entry remains fully paid after refund
    //       const remainsFullyPaid = netPaidAfterRefund >= eventPrice

    //       console.log(`Entry ${entry.entryNumber} payment status after refund:`, {
    //         totalPaidBeforeRefund: totalPaid,
    //         refundAmount: entryRefundAmount,
    //         netPaidAfterRefund,
    //         eventPrice,
    //         remainsFullyPaid,
    //         currentStatus: lastStatus
    //       })
    //       // ===========================================================

    //       // Calculate new pending amount after refund based on status
    //       let newPendingAmount: number
    //       let refundAppliedToExcess = 0
    //       let excessAfterRefund = 0
    //       let overRefundAmount = 0

    //       if (isCancelled) {
    //         // 🟢 CANCELLED STATUS - Ignore excess, refund from principal only
    //         console.log(`Entry is CANCELLED - excess: ₱${excessAmount} (untouched), principal: ₱${totalPaid}`);

    //         // Refund comes entirely from principal
    //         const refundFromPrincipal = entryRefundAmount;

    //         // Calculate remaining principal
    //         const remainingPrincipal = totalPaid - refundFromPrincipal;

    //         // Excess remains unchanged
    //         newPendingAmount = -excessAmount;

    //         // Update the BALANCE_PAYMENT transaction - keep excess untouched
    //         await Entry.updateOne(
    //           {
    //             _id: entry._id,
    //             "transactions.transactionType": TransactionType.BALANCE_PAYMENT
    //           },
    //           {
    //             $set: {
    //               "transactions.$.pendingAmount": -excessAmount
    //             }
    //           }
    //         );

    //         console.log(`Refunded from principal: ₱${refundFromPrincipal}`);
    //         console.log(`Remaining principal to refund: ₱${remainingPrincipal}`);
    //         console.log(`Excess remains: ₱${excessAmount} (untouched)`);

    //         overRefundAmount = 0;

    //       } else if (hasExcess) {
    //         // 🟢 NORMAL STATUS WITH EXCESS - First apply to excess, then to balance
    //         refundAppliedToExcess = Math.min(entryRefundAmount, excessAmount)

    //         const refundAfterExcess = entryRefundAmount - refundAppliedToExcess

    //         newPendingAmount = Number((currentPendingAmount + refundAppliedToExcess + refundAfterExcess).toFixed(2))
    //         overRefundAmount = refundAfterExcess

    //         excessAfterRefund = Math.max(0, excessAmount - refundAppliedToExcess)

    //         console.log(`Has excess: refundAppliedToExcess=${refundAppliedToExcess}, refundAfterExcess=${refundAfterExcess}`);

    //       } else {
    //         // 🟢 NORMAL STATUS NO EXCESS - All refund goes to over-refund
    //         newPendingAmount = Number((currentPendingAmount + entryRefundAmount).toFixed(2))
    //         overRefundAmount = entryRefundAmount
    //         console.log(`No excess, creating over-refund: ${newPendingAmount}`);
    //       }

    //       const isOverRefund = newPendingAmount > 0;

    //       // ============= DETERMINE THE NEW ENTRY STATUS =============
    //       let newEntryStatus: EntryStatus

    //       if (isCancelled) {
    //         newEntryStatus = EntryStatus.CANCELLED
    //       } else if (remainsFullyPaid) {
    //         // Entry was VERIFIED and still fully paid after refund
    //         newEntryStatus = EntryStatus.VERIFIED
    //       } else if (netPaidAfterRefund === 0) {
    //         newEntryStatus = EntryStatus.PAYMENT_PENDING
    //       } else if (netPaidAfterRefund < eventPrice && netPaidAfterRefund > 0) {
    //         newEntryStatus = EntryStatus.PAYMENT_PARTIALLY_PAID
    //       } else {
    //         newEntryStatus = EntryStatus.PAYMENT_PAID
    //       }

    //       console.log(`Entry ${entry.entryNumber} new status: ${newEntryStatus}`);
    //       // ==========================================================

    //       console.log(`Debug - newPendingAmount: ${newPendingAmount}, isOverRefund: ${isOverRefund}, overRefundAmount: ${overRefundAmount}`);

    //       let reasonMessage = `Refund of ₱${entryRefundAmount.toFixed(2)} - Refund Ref: ${refund.referenceNumber}.`
    //       if (hasExcess && refundAppliedToExcess > 0) {
    //         reasonMessage += ` ₱${refundAppliedToExcess.toFixed(2)} applied to excess.`
    //       }
    //       if (isOverRefund) {
    //         reasonMessage += ` This creates an over-refund of ₱${overRefundAmount.toFixed(2)}.`
    //       }
    //       reasonMessage += ` Reason: ${args.input.remarks || 'No reason provided'}`

    //       // Create timestamps with slight delay to ensure order
    //       const refundTimestamp = new Date()
    //       const balanceTimestamp = new Date(refundTimestamp.getTime() + 1000)

    //       // First, add the REFUND_PAYMENT transaction
    //       await Entry.findByIdAndUpdate(
    //         entry._id,
    //         {
    //           $push: {
    //             transactions: {
    //               transactionId: refund._id.toString(),
    //               transactionType: TransactionType.REFUND_PAYMENT,
    //               pendingAmount: newPendingAmount,
    //               amountChanged: -entryRefundAmount,
    //               transactionDate: refundTimestamp,
    //             },
    //           },
    //         }
    //       )

    //       // Add a status update for the refund
    //       await Entry.findByIdAndUpdate(
    //         entry._id,
    //         {
    //           $push: {
    //             statuses: {
    //               status: newEntryStatus,
    //               date: refundTimestamp,
    //               by: ctx.user?._id,
    //               reason: `Refund of ₱${entryRefundAmount.toFixed(2)} processed. ${remainsFullyPaid ? 'Entry remains fully paid.' : ''} Refund Ref: ${refund.referenceNumber}`,
    //             }
    //           }
    //         }
    //       )

    //       // Handle BALANCE_PAYMENT for over-refund cases (only for non-cancelled entries)
    //       if (isOverRefund && overRefundAmount > 0 && !isCancelled) {
    //         console.log(`Adding BALANCE_PAYMENT transaction for over-refund of ₱${overRefundAmount}`);

    //         // Get the latest BALANCE_PAYMENT transaction from this entry
    //         const entryWithTransactions = await Entry.findById(entry._id).select('transactions');

    //         let latestBalanceTxId = refund._id.toString()
    //         let originalAmountChanged = 0

    //         if (entryWithTransactions && entryWithTransactions.transactions) {
    //           const balanceTransactions = entryWithTransactions.transactions
    //             .filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT)
    //             .sort((a, b) => new Date(b.transactionDate).getTime() - new Date(a.transactionDate).getTime());

    //           if (balanceTransactions.length > 0) {
    //             const latestTransaction = balanceTransactions[0];
    //             if (latestTransaction) {
    //               latestBalanceTxId = latestTransaction.transactionId;
    //               originalAmountChanged = latestTransaction.amountChanged;
    //               console.log(`Using latest BALANCE_PAYMENT transaction ID: ${latestBalanceTxId} with amountChanged: ${originalAmountChanged}`);
    //             }
    //           }
    //         }

    //         let pendAmount = newPendingAmount
    //         let balanceAmounts = 0

    //         const updateObject: any = {
    //           $push: {
    //             transactions: {
    //               transactionId: latestBalanceTxId,
    //               transactionType: TransactionType.BALANCE_PAYMENT,
    //               pendingAmount: pendAmount,
    //               amountChanged: balanceAmounts,
    //               transactionDate: balanceTimestamp,
    //             },
    //           },
    //         };

    //         // Add status update for non-cancelled entries with over-refund
    //         if (!isCancelled) {
    //           if (!updateObject.$push.statuses) {
    //             updateObject.$push.statuses = [];
    //           }
    //           updateObject.$push.statuses.push({
    //             status: newEntryStatus,
    //             date: balanceTimestamp,
    //             by: ctx.user?._id,
    //             reason: `Refund of ₱${entryRefundAmount.toFixed(2)} processed. ${remainsFullyPaid ? 'Entry remains fully paid.' : `New balance due: ₱${Math.max(0, eventPrice - netPaidAfterRefund).toFixed(2)}`} Refund Ref: ${refund.referenceNumber}`,
    //           });
    //           console.log(`Entry is not cancelled, updating status to ${newEntryStatus}`);
    //         }

    //         await Entry.findByIdAndUpdate(
    //           entry._id,
    //           updateObject
    //         )
    //       }

    //       // Fetch the fully updated entry with all new transactions, sorted by date
    //       const fullyUpdatedEntry = await Entry.findById(entry._id)
    //         .populate([
    //           {
    //             path: "event",
    //             populate: { path: "tournament" },
    //           },
    //           {
    //             path: "player1Entry player2Entry",
    //           },
    //         ])

    //       if (fullyUpdatedEntry) {
    //         // Sort transactions by date to ensure they're in the correct order
    //         if (fullyUpdatedEntry.transactions) {
    //           fullyUpdatedEntry.transactions.sort((a, b) =>
    //             new Date(a.transactionDate).getTime() - new Date(b.transactionDate).getTime()
    //           );
    //         }
    //         console.log(`Entry ${entry.entryNumber} updated successfully with ${(isOverRefund && !isCancelled) ? '2' : '1'} new transaction(s)`);
    //         updatedEntries.push(fullyUpdatedEntry)
    //       }

    //       remainingAmount = Number((remainingAmount - entryRefundAmount).toFixed(2))
    //     }

    //     try {
    //       const entryNumbers = entries.map(e => e.entryNumber).join(', ')
    //       await logsModel.create({
    //         user: ctx.user?._id,
    //         action: `Processed refund of ₱${args.input.amount.toFixed(2)} for entries: ${entryNumbers}`,
    //         metadata: {
    //           refundId: refund._id,
    //           refundReference: refund.referenceNumber,
    //           refundAmount: args.input.amount,
    //           entryNumbers: entries.map(e => e.entryNumber),
    //           reason: args.input.remarks || 'No reason provided',
    //           processedBy: {
    //             userId: ctx.user?._id,
    //             email: ctx.user?.email,
    //             name: ctx.user?.name,
    //           },
    //         },
    //       })
    //       console.log('Refund log created');
    //     } catch (logError) {
    //       console.error("Failed to create refund log:", logError)
    //     }

    //     pubsub.publish(SUB_TRIGGER, {
    //       refundChanged: {
    //         type: "CREATE",
    //         refund: {
    //           _id: refund._id,
    //           payerName: refund.payerName,
    //           referenceNumber: refund.referenceNumber,
    //           amount: refund.amount,
    //           method: refund.method,
    //           refundDate: refund.refundDate,
    //           entries: entries.map(e => e.entryNumber).join(', '),
    //         },
    //       },
    //     })

    //     // Publish entry changed events with ALL financial fields
    //     for (const updatedEntry of updatedEntries) {
    //       const latestTransaction = updatedEntry.transactions?.[updatedEntry.transactions.length - 1]
    //       const pendingAmount = latestTransaction?.pendingAmount ?? 0
    //       const hasOverpayment = pendingAmount < 0
    //       const hasOverRefund = pendingAmount > 0
    //       const totalExcess = hasOverpayment ? Math.abs(pendingAmount) : 0
    //       const totalOverRefund = hasOverRefund ? pendingAmount : 0
    //       const currentStatus = updatedEntry.statuses?.[updatedEntry.statuses.length - 1]?.status

    //       // Calculate total paid from all BALANCE_PAYMENT transactions
    //       const totalPaid = updatedEntry.transactions
    //         ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT && t.amountChanged > 0)
    //         .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0

    //       // Calculate total refund amount from REFUND_PAYMENT transactions
    //       const totalRefundAmount = updatedEntry.transactions
    //         ?.filter(t => t.transactionType === TransactionType.REFUND_PAYMENT)
    //         .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0

    //       // Check if there are any refunds
    //       const hasRefunds = totalRefundAmount > 0

    //       // Calculate the latest payment amount
    //       const latestPaymentAmount = updatedEntry.transactions
    //         ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT && t.amountChanged > 0)
    //         .sort((a, b) => new Date(b.transactionDate).getTime() - new Date(a.transactionDate).getTime())[0]?.amountChanged || 0

    //       console.log(`Publishing ENTRY_CHANGED for ${updatedEntry.entryNumber}:`, {
    //         hasOverpayment,
    //         hasOverRefund,
    //         pendingAmount,
    //         totalExcess,
    //         totalOverRefund,
    //         currentStatus,
    //         totalPaid,
    //         totalRefundAmount,
    //         hasRefunds
    //       });

    //       pubsub.publish("ENTRY_CHANGED", {
    //         entryChanged: {
    //           type: "REFUND",
    //           entry: {
    //             _id: updatedEntry._id,
    //             dateUpdated: new Date(),
    //             entryNumber: updatedEntry.entryNumber,
    //             entryKey: updatedEntry.entryKey,
    //             playerList: {
    //               player1Name: `${updatedEntry.player1Entry.firstName} ${updatedEntry.player1Entry.lastName}`,
    //               player2Name: updatedEntry.player2Entry
    //                 ? `${updatedEntry.player2Entry.firstName} ${updatedEntry.player2Entry.lastName}`
    //                 : null,
    //             },
    //             eventName: updatedEntry.event.name,
    //             tournamentName: updatedEntry.event.tournament.name,
    //             club: updatedEntry.club,
    //             isInSoftware: updatedEntry.isInSoftware,
    //             isEarlyBird: updatedEntry.isEarlyBird,
    //             currentStatus: currentStatus || EntryStatus.PENDING,
    //             hasOverpayment: hasOverpayment,
    //             totalExcess: totalExcess,
    //             pendingAmount: pendingAmount,
    //             totalPaid: totalPaid,
    //             totalRefundAmount: totalRefundAmount,
    //             hasRefunds: hasRefunds,
    //             latestPaymentAmount: latestPaymentAmount,
    //           },
    //         },
    //       })
    //     }

    //     // Send email asynchronously
    //     Promise.resolve().then(async () => {
    //       try {
    //         const tournament = entries[0]?.event?.tournament as ITournament | undefined
    //         if (!tournament) {
    //           console.error("Tournament not found for refund email notification");
    //           return;
    //         }

    //         const allEmails = entries.flatMap(entry => [
    //           entry.player1Entry.email,
    //           entry.player2Entry?.email
    //         ]).filter((email): email is string => !!email)

    //         const uniqueEmails = [...new Set(allEmails)]

    //         if (uniqueEmails.length === 0) {
    //           console.error("No valid email addresses found for refund notification");
    //           return;
    //         }

    //         await transporter.sendMail({
    //           from: `"${tournament.name}" <${process.env.SMTP_USER}>`,
    //           to: uniqueEmails.join(", "),
    //           cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
    //           subject: `${tournament.name} | Refund Processed`,
    //           html: await render(
    //             createElement(RefundEmail, {
    //               refund,
    //               entries,
    //               tournament,
    //             })
    //           ),
    //         });

    //         console.log(`✓ Refund email sent for ${refund.referenceNumber}`);
    //       } catch (emailError) {
    //         console.error("Failed to send refund email:", emailError);

    //         try {
    //           await logsModel.create({
    //             user: ctx.user?._id || null,
    //             action: `Failed to send email for refund ${refund.referenceNumber}`,
    //             metadata: {
    //               refundId: refund._id,
    //               refundReference: refund.referenceNumber,
    //               error: emailError instanceof Error ? emailError.message : String(emailError),
    //               entries: entries.map(e => e.entryNumber).join(', '),
    //             }
    //           });
    //         } catch (logError) {
    //           console.error("Failed to log email error:", logError);
    //         }
    //       }
    //     }).catch(error => {
    //       console.error("Unhandled error in refund email sending promise:", error);
    //     });

    //     console.log('=== Refund process completed ===\n');

    //     return {
    //       ok: true,
    //       message: `Refund of ₱${args.input.amount.toFixed(2)} successfully processed for ${entries.length} entr${entries.length > 1 ? 'ies' : 'y'}.`,
    //     }
    //   } catch (error) {
    //     console.error('=== Refund failed ===');
    //     console.error('Error:', error);

    //     try {
    //       await logsModel.create({
    //         user: ctx.user?._id || null,
    //         action: `Refund failed for entries: ${args.input.entryList?.join(', ') || 'unknown'}`,
    //         metadata: {
    //           error: error instanceof Error ? error.message : String(error),
    //           refundAmount: args.input.amount,
    //           entryNumbers: args.input.entryList,
    //           attemptedBy: ctx.user ? {
    //             userId: ctx.user._id,
    //             email: ctx.user.email,
    //             name: ctx.user.name,
    //           } : null,
    //         },
    //       })
    //     } catch (logError) {
    //       console.error("Failed to create error log:", logError)
    //     }

    //     throw error
    //   }
    // }),

    // March 2 Bago
    createRefund: compose(
      // validateAuth({
      //   allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
      // }),
      validateInput(CreateRefundSchema)
    )(async (_: any, args: { input: IRefundInput }, ctx: IContext) => {
      try {
        const entries = await Entry.find({
          entryNumber: { $in: args.input.entryList }
        }).populate([
          {
            path: "event",
            populate: { path: "tournament" },
          },
          {
            path: "player1Entry player2Entry",
          },
        ])

        if (!entries.length) {
          throw new GraphQLError("No entries found", {
            extensions: { code: "NOT_FOUND" },
          })
        }

        interface EntryData {
          entry: typeof entries[0];
          currentPendingAmount: number;
          totalPaid: number;
          refundableAmount: number;
          eventPrice: number;
          hasExcess: boolean;
          excessAmount: number;
          paidAmount: number;
          verifiedPayments: Array<{
            paymentId: string;
            amount: number;
            date: Date;
          }>;
        }

        let totalRefundableAmount = 0
        const entriesData: EntryData[] = []

        for (const entry of entries) {
          const lastTransaction = entry.transactions?.[entry.transactions.length - 1]
          const currentPendingAmount = lastTransaction?.pendingAmount || 0

          const totalPaid = entry.transactions
            ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT && t.amountChanged > 0)
            .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0

          const refundableAmount = totalPaid - currentPendingAmount

          const hasExcess = currentPendingAmount < 0
          const excessAmount = hasExcess ? Math.abs(currentPendingAmount) : 0

          const eventPrice = entry.event.type === "DOUBLES"
            ? (entry.isEarlyBird
              ? (entry.event.earlyBirdPricePerPlayer || 0) * 2
              : (entry.event.pricePerPlayer || 0) * 2)
            : (entry.isEarlyBird
              ? (entry.event.earlyBirdPricePerPlayer || 0)
              : (entry.event.pricePerPlayer || 0))

          const allPayments = await paymentModel.find({
            "entryList.entry": entry._id
          });

          const verifiedPayments = allPayments
            .filter(p => {
              const latestStatus = p.statuses[p.statuses.length - 1]?.status;
              return latestStatus === PaymentStatus.VERIFIED;
            })
            .map(p => ({
              paymentId: p._id.toString(),
              amount: p.amount,
              date: p.paymentDate
            }))
            .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()); // newest first

          if (refundableAmount > 0) {
            totalRefundableAmount += refundableAmount
            entriesData.push({
              entry,
              currentPendingAmount,
              totalPaid,
              refundableAmount,
              eventPrice,
              hasExcess,
              excessAmount,
              paidAmount: totalPaid - excessAmount,
              verifiedPayments
            })
          }
        }

        if (entriesData.length === 0) {
          throw new GraphQLError("No refundable amount available for selected entries", {
            extensions: { code: "INVALID_OPERATION" },
          })
        }

        const refund = await Refund.create({
          ...args.input,
          entryList: entries.map(e => e._id),
          uploadedBy: ctx.user?._id,
        })
        let remainingAmount = args.input.amount
        const updatedEntries: typeof entries = []

        for (let i = 0; i < entriesData.length; i++) {
          const { entry, currentPendingAmount, refundableAmount, totalPaid, eventPrice, hasExcess, excessAmount, verifiedPayments }: any = entriesData[i]

          let entryRefundAmount = 0

          if (i === entriesData.length - 1) {
            entryRefundAmount = Number(remainingAmount.toFixed(2))
          } else {
            entryRefundAmount = Number(Math.min(
              (refundableAmount / totalRefundableAmount) * args.input.amount,
              refundableAmount,
              remainingAmount
            ).toFixed(2))
          }

          if (entryRefundAmount <= 0) continue

          const currentEntry = await Entry.findById(entry._id).select('statuses');
          const lastStatus = currentEntry?.statuses?.[currentEntry.statuses.length - 1]?.status;
          const isCancelled = lastStatus === EntryStatus.CANCELLED;

          let remainingRefund = entryRefundAmount;
          const refundAllocation: Array<{ paymentId: string; amount: number }> = [];

          for (const vp of verifiedPayments) {
            if (remainingRefund <= 0) break;

            const amountFromThisPayment = Math.min(remainingRefund, vp.amount);
            refundAllocation.push({
              paymentId: vp.paymentId,
              amount: amountFromThisPayment
            });

            remainingRefund -= amountFromThisPayment;
          }

          const netPaidAfterRefund = totalPaid - entryRefundAmount

          const remainsFullyPaid = netPaidAfterRefund >= eventPrice

          let newPendingAmount: number
          let refundAppliedToExcess = 0
          let excessAfterRefund = 0
          let overRefundAmount = 0

          if (isCancelled) {

            const refundFromPrincipal = entryRefundAmount;

            const remainingPrincipal = totalPaid - refundFromPrincipal;

            newPendingAmount = -excessAmount;

            await Entry.updateOne(
              {
                _id: entry._id,
                "transactions.transactionType": TransactionType.BALANCE_PAYMENT
              },
              {
                $set: {
                  "transactions.$.pendingAmount": -excessAmount
                }
              }
            );

            overRefundAmount = 0;

          } else if (hasExcess) {
            // NORMAL STATUS WITH EXCESS - First apply to excess, then to balance
            refundAppliedToExcess = Math.min(entryRefundAmount, excessAmount)

            const refundAfterExcess = entryRefundAmount - refundAppliedToExcess

            newPendingAmount = Number((currentPendingAmount + refundAppliedToExcess + refundAfterExcess).toFixed(2))
            overRefundAmount = refundAfterExcess

            excessAfterRefund = Math.max(0, excessAmount - refundAppliedToExcess)

          } else {
            newPendingAmount = Number((currentPendingAmount + entryRefundAmount).toFixed(2))
            overRefundAmount = entryRefundAmount
          }

          const isOverRefund = newPendingAmount > 0;

          let newEntryStatus: EntryStatus

          if (isCancelled) {
            newEntryStatus = EntryStatus.CANCELLED
          } else if (remainsFullyPaid) {
            // Entry was VERIFIED and still fully paid after refund
            newEntryStatus = EntryStatus.VERIFIED
          } else if (netPaidAfterRefund === 0) {
            newEntryStatus = EntryStatus.PAYMENT_PENDING
          } else if (netPaidAfterRefund < eventPrice && netPaidAfterRefund > 0) {
            newEntryStatus = EntryStatus.PAYMENT_PARTIALLY_PAID
          } else {
            newEntryStatus = EntryStatus.PAYMENT_PAID
          }

          const refundTimestamp = new Date()
          const balanceTimestamp = new Date(refundTimestamp.getTime() + 1000)

          for (const allocation of refundAllocation) {
            await Entry.findByIdAndUpdate(
              entry._id,
              {
                $push: {
                  transactions: {
                    transactionId: allocation.paymentId,
                    transactionType: TransactionType.REFUND_PAYMENT,
                    pendingAmount: newPendingAmount,
                    amountChanged: -allocation.amount,
                    transactionDate: refundTimestamp,
                  },
                },
              }
            );
          }
          await Entry.findByIdAndUpdate(
            entry._id,
            {
              $push: {
                statuses: {
                  status: newEntryStatus,
                  date: refundTimestamp,
                  by: ctx.user?._id,
                  reason: `Refund of ₱${entryRefundAmount.toFixed(2)} processed from ${refundAllocation.length} verified payment(s). ${remainsFullyPaid ? 'Entry remains fully paid.' : ''} Refund Ref: ${refund.referenceNumber}`,
                }
              }
            }
          )

          if (isOverRefund && overRefundAmount > 0 && !isCancelled) {

            const entryWithTransactions = await Entry.findById(entry._id).select('transactions');

            let latestBalanceTxId = refund._id.toString()
            let originalAmountChanged = 0

            if (entryWithTransactions && entryWithTransactions.transactions) {
              const balanceTransactions = entryWithTransactions.transactions
                .filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT)
                .sort((a, b) => new Date(b.transactionDate).getTime() - new Date(a.transactionDate).getTime());

              if (balanceTransactions.length > 0) {
                const latestTransaction = balanceTransactions[0];
                if (latestTransaction) {
                  latestBalanceTxId = latestTransaction.transactionId;
                  originalAmountChanged = latestTransaction.amountChanged;
                }
              }
            }

            let pendAmount = newPendingAmount
            let balanceAmounts = 0

            const updateObject: any = {
              $push: {
                transactions: {
                  transactionId: latestBalanceTxId,
                  transactionType: TransactionType.BALANCE_PAYMENT,
                  pendingAmount: pendAmount,
                  amountChanged: balanceAmounts,
                  transactionDate: balanceTimestamp,
                },
              },
            };

            if (!isCancelled) {
              if (!updateObject.$push.statuses) {
                updateObject.$push.statuses = [];
              }
              updateObject.$push.statuses.push({
                status: newEntryStatus,
                date: balanceTimestamp,
                by: ctx.user?._id,
                reason: `Refund of ₱${entryRefundAmount.toFixed(2)} processed. ${remainsFullyPaid ? 'Entry remains fully paid.' : `New balance due: ₱${Math.max(0, eventPrice - netPaidAfterRefund).toFixed(2)}`} Refund Ref: ${refund.referenceNumber}`,
              });
            }

            await Entry.findByIdAndUpdate(
              entry._id,
              updateObject
            )
          }

          // Fetch the fully updated entry
          const fullyUpdatedEntry = await Entry.findById(entry._id)
            .populate([
              {
                path: "event",
                populate: { path: "tournament" },
              },
              {
                path: "player1Entry player2Entry",
              },
            ])

          if (fullyUpdatedEntry) {
            // Sort transactions by date
            if (fullyUpdatedEntry.transactions) {
              fullyUpdatedEntry.transactions.sort((a, b) =>
                new Date(a.transactionDate).getTime() - new Date(b.transactionDate).getTime()
              );
            }
            updatedEntries.push(fullyUpdatedEntry)
          }

          remainingAmount = Number((remainingAmount - entryRefundAmount).toFixed(2))
        }

        // ============= NEW: UPDATE PAYMENT RECORDS AFTER REFUND =============
        // March 14, 2026
        // try {
        //   // Get all unique payment IDs affected by this refund
        //   const affectedPaymentIds = new Set<string>();

        //   for (const entry of entries) {
        //     // Find all BALANCE_PAYMENT transactions for this entry
        //     const paymentTx = entry.transactions?.filter(t =>
        //       t.transactionType === TransactionType.BALANCE_PAYMENT
        //     ) || [];

        //     paymentTx.forEach(tx => {
        //       if (tx.transactionId) {
        //         affectedPaymentIds.add(tx.transactionId);
        //       }
        //     });
        //   }

        //   console.log(`Found ${affectedPaymentIds.size} payments to update after refund`);

        //   // Update each payment
        //   for (const paymentId of affectedPaymentIds) {
        //     const payment = await paymentModel.findById(paymentId);
        //     if (!payment) continue;

        //     // Calculate total refunded from this payment across all entries
        //     let totalRefunded = 0;
        //     for (const entry of entries) {
        //       const entryRefunds = entry.transactions?.filter(t =>
        //         t.transactionId === paymentId &&
        //         t.transactionType === TransactionType.REFUND_PAYMENT
        //       ) || [];

        //       totalRefunded += entryRefunds.reduce((sum, t) => sum + Math.abs(t.amountChanged), 0);
        //     }

        //     console.log(`Payment ${payment.referenceNumber}: amount=${payment.amount}, totalRefunded=${totalRefunded}`);

        //     // If full refund, mark payment as REFUNDED
        //     if (totalRefunded >= payment.amount) {
        //       payment.statuses.push({
        //         status: PaymentStatus.REFUNDED, // You'll need to add this to your PaymentStatus enum
        //         date: new Date(),
        //         by: ctx.user,
        //         reason: `Full refund processed via refund ${refund.referenceNumber}`
        //       });
        //       await payment.save();

        //       // Publish payment update to trigger real-time dashboard updates
        //       pubsub.publish("PAYMENT_CHANGED", {
        //         paymentChanged: {
        //           type: "UPDATE",
        //           payment: {
        //             _id: payment._id,
        //             payerName: payment.payerName,
        //             referenceNumber: payment.referenceNumber,
        //             amount: payment.amount,
        //             method: payment.method,
        //             paymentDate: payment.paymentDate,
        //             currentStatus: PaymentStatus.REFUNDED,
        //             entries: entries.map(e => e.entryNumber).join(", "),
        //           },
        //         },
        //       });

        //       console.log(`✓ Payment ${payment.referenceNumber} marked as REFUNDED`);
        //     }
        //     // If partial refund, add a remark
        //     else if (totalRefunded > 0) {
        //       payment.remarks = payment.remarks || [];
        //       payment.remarks.push({
        //         remark: `Partial refund of ₱${totalRefunded.toLocaleString()} processed via refund ${refund.referenceNumber}`,
        //         date: new Date(),
        //         by: ctx.user
        //       });
        //       await payment.save();

        //       console.log(`✓ Remark added to payment ${payment.referenceNumber} for partial refund of ₱${totalRefunded}`);
        //     }
        //   }
        // } catch (paymentUpdateError) {
        //   console.error("Failed to update payment records after refund:", paymentUpdateError);
        //   // Don't throw - we don't want to fail the refund if payment update fails
        // }
        try {
          // Get all unique payment IDs affected by this refund
          const affectedPaymentIds = new Set<string>();

          for (const entry of entries) {
            const paymentTx = entry.transactions?.filter(t =>
              t.transactionType === TransactionType.BALANCE_PAYMENT
            ) || [];

            paymentTx.forEach(tx => {
              if (tx.transactionId) {
                affectedPaymentIds.add(tx.transactionId);
              }
            });
          }

          console.log(`Found ${affectedPaymentIds.size} payments to update after refund`);

          // Update each payment and publish events
          for (const paymentId of affectedPaymentIds) {
            const payment = await paymentModel.findById(paymentId);
            if (!payment) continue;

            // Calculate total refunded from this payment across all entries
            let totalRefunded = 0;
            for (const entry of entries) {
              const entryRefunds = entry.transactions?.filter(t =>
                t.transactionId === paymentId &&
                t.transactionType === TransactionType.REFUND_PAYMENT
              ) || [];

              totalRefunded += entryRefunds.reduce((sum, t) => sum + Math.abs(t.amountChanged), 0);
            }

            console.log(`Payment ${payment.referenceNumber}: amount=${payment.amount}, totalRefunded=${totalRefunded}`);

            // If full refund, mark payment as REFUNDED
            if (totalRefunded >= payment.amount) {
              payment.statuses.push({
                status: PaymentStatus.REFUNDED,
                date: new Date(),
                by: ctx.user,
                reason: `Full refund processed via refund ${refund.referenceNumber}`
              });
              await payment.save();

              // ✅ PUBLISH PAYMENT CHANGED FOR REFUNDED PAYMENT
              pubsub.publish("PAYMENT_CHANGED", {
                paymentChanged: {
                  type: "UPDATE",
                  payment: {
                    _id: payment._id,
                    payerName: payment.payerName,
                    referenceNumber: payment.referenceNumber,
                    amount: payment.amount,
                    method: payment.method,
                    paymentDate: payment.paymentDate,
                    currentStatus: PaymentStatus.REFUNDED,
                    entries: entries.map(e => e.entryNumber).join(", "),
                  },
                },
              });

              console.log(`✓ Payment ${payment.referenceNumber} marked as REFUNDED and published`);
            }
            // If partial refund, add a remark
            else if (totalRefunded > 0) {
              payment.remarks = payment.remarks || [];
              payment.remarks.push({
                remark: `Partial refund of ₱${totalRefunded.toLocaleString()} processed via refund ${refund.referenceNumber}`,
                date: new Date(),
                by: ctx.user
              });
              await payment.save();

              // ✅ PUBLISH PAYMENT CHANGED FOR PARTIAL REFUND (status unchanged but we publish to refresh)
              pubsub.publish("PAYMENT_CHANGED", {
                paymentChanged: {
                  type: "UPDATE",
                  payment: {
                    _id: payment._id,
                    payerName: payment.payerName,
                    referenceNumber: payment.referenceNumber,
                    amount: payment.amount,
                    method: payment.method,
                    paymentDate: payment.paymentDate,
                    currentStatus: payment.statuses[payment.statuses.length - 1]?.status || PaymentStatus.VERIFIED,
                    entries: entries.map(e => e.entryNumber).join(", "),
                  },
                },
              });

              console.log(`✓ Remark added to payment ${payment.referenceNumber} and published`);
            }
          }
        } catch (paymentUpdateError) {
          console.error("Failed to update payment records after refund:", paymentUpdateError);
          // Don't throw - we don't want to fail the refund if payment update fails
        }
        // ================================================================

        try {
          const entryNumbers = entries.map(e => e.entryNumber).join(', ')
          await logsModel.create({
            user: ctx.user?._id,
            action: `Processed refund of ₱${args.input.amount.toFixed(2)} for entries: ${entryNumbers}`,
            metadata: {
              refundId: refund._id,
              refundReference: refund.referenceNumber,
              refundAmount: args.input.amount,
              entryNumbers: entries.map(e => e.entryNumber),
              reason: args.input.remarks || 'No reason provided',
              processedBy: {
                userId: ctx.user?._id,
                email: ctx.user?.email,
                name: ctx.user?.name,
              },
            },
          })
        } catch (logError) {
          console.error("Failed to create refund log:", logError)
        }

        pubsub.publish(SUB_TRIGGER, {
          refundChanged: {
            type: "CREATE",
            refund: {
              _id: refund._id,
              payerName: refund.payerName,
              referenceNumber: refund.referenceNumber,
              amount: refund.amount,
              method: refund.method,
              refundDate: refund.refundDate,
              entries: entries.map(e => e.entryNumber).join(', '),
            },
          },
        })

        for (const updatedEntry of updatedEntries) {
          const latestTransaction = updatedEntry.transactions?.[updatedEntry.transactions.length - 1]
          const pendingAmount = latestTransaction?.pendingAmount ?? 0
          const hasOverpayment = pendingAmount < 0
          const hasOverRefund = pendingAmount > 0
          const totalExcess = hasOverpayment ? Math.abs(pendingAmount) : 0
          const totalOverRefund = hasOverRefund ? pendingAmount : 0
          const currentStatus = updatedEntry.statuses?.[updatedEntry.statuses.length - 1]?.status

          const totalPaid = updatedEntry.transactions
            ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT && t.amountChanged > 0)
            .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0

          const totalRefundAmount = updatedEntry.transactions
            ?.filter(t => t.transactionType === TransactionType.REFUND_PAYMENT)
            .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0

          const hasRefunds = totalRefundAmount > 0

          const latestPaymentAmount = updatedEntry.transactions
            ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT && t.amountChanged > 0)
            .sort((a, b) => new Date(b.transactionDate).getTime() - new Date(a.transactionDate).getTime())[0]?.amountChanged || 0

          pubsub.publish("ENTRY_CHANGED", {
            entryChanged: {
              type: "REFUND",
              entry: {
                _id: updatedEntry._id,
                dateUpdated: new Date(),
                entryNumber: updatedEntry.entryNumber,
                entryKey: updatedEntry.entryKey,
                playerList: {
                  player1Name: `${updatedEntry.player1Entry.firstName} ${updatedEntry.player1Entry.lastName}`,
                  player2Name: updatedEntry.player2Entry
                    ? `${updatedEntry.player2Entry.firstName} ${updatedEntry.player2Entry.lastName}`
                    : null,
                },
                eventName: updatedEntry.event.name,
                tournamentName: updatedEntry.event.tournament.name,
                club: updatedEntry.club,
                isInSoftware: updatedEntry.isInSoftware,
                isEarlyBird: updatedEntry.isEarlyBird,
                currentStatus: currentStatus || EntryStatus.PENDING,
                hasOverpayment: hasOverpayment,
                totalExcess: totalExcess,
                pendingAmount: pendingAmount,
                totalPaid: totalPaid,
                totalRefundAmount: totalRefundAmount,
                hasRefunds: hasRefunds,
                latestPaymentAmount: latestPaymentAmount,
              },
            },
          })
        }

        // Send email asynchronously
        Promise.resolve().then(async () => {
          try {
            const tournament = entries[0]?.event?.tournament as ITournament | undefined
            if (!tournament) {
              console.error("Tournament not found for refund email notification");
              return;
            }

            const allEmails = entries.flatMap(entry => [
              entry.player1Entry.email,
              entry.player2Entry?.email
            ]).filter((email): email is string => !!email)

            const uniqueEmails = [...new Set(allEmails)]

            if (uniqueEmails.length === 0) {
              console.error("No valid email addresses found for refund notification");
              return;
            }

            await transporter.sendMail({
              from: `"${tournament.name}" <${process.env.SMTP_USER}>`,
              to: uniqueEmails.join(", "),
              cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
              subject: `${tournament.name} | Refund Processed`,
              html: await render(
                createElement(RefundEmail, {
                  refund,
                  entries,
                  tournament,
                })
              ),
            });

          } catch (emailError) {
            console.error("Failed to send refund email:", emailError);

            try {
              await logsModel.create({
                user: ctx.user?._id || null,
                action: `Failed to send email for refund ${refund.referenceNumber}`,
                metadata: {
                  refundId: refund._id,
                  refundReference: refund.referenceNumber,
                  error: emailError instanceof Error ? emailError.message : String(emailError),
                  entries: entries.map(e => e.entryNumber).join(', '),
                }
              });
            } catch (logError) {
              console.error("Failed to log email error:", logError);
            }
          }
        }).catch(error => {
          console.error("Unhandled error in refund email sending promise:", error);
        });

        return {
          ok: true,
          message: `Refund of ₱${args.input.amount.toFixed(2)} successfully processed for ${entries.length} entr${entries.length > 1 ? 'ies' : 'y'}.`,
        }
      } catch (error) {
        console.error('=== Refund failed ===');
        console.error('Error:', error);

        try {
          await logsModel.create({
            user: ctx.user?._id || null,
            action: `Refund failed for entries: ${args.input.entryList?.join(', ') || 'unknown'}`,
            metadata: {
              error: error instanceof Error ? error.message : String(error),
              refundAmount: args.input.amount,
              entryNumbers: args.input.entryList,
              attemptedBy: ctx.user ? {
                userId: ctx.user._id,
                email: ctx.user.email,
                name: ctx.user.name,
              } : null,
            },
          })
        } catch (logError) {
          console.error("Failed to create error log:", logError)
        }

        throw error
      }
    }),

    updateRefund: compose(
      validateAuth({
        allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
      }),
      validateInput(UpdateRefundSchema)
    )(async (_: any, args: { input: IRefundInput }) => {
      try {
        const refundedEntries = await Entry.find({
          entryNumber: { $in: args.input.entryList },
        })
        if (!refundedEntries.length)
          throw new GraphQLError("No entries found for this refund", {
            extensions: { code: "NOT_FOUND" },
          })

        const refund = await Refund.findByIdAndUpdate(
          args.input._id,
          {
            ...args.input,
            entryList: refundedEntries.map((entry) => entry._id),
          },
          {
            new: true,
          }
        )
        if (!refund)
          throw new GraphQLError("Refund not found", {
            extensions: { code: "NOT_FOUND" },
          })

        // Notify via subscription
        pubsub.publish(SUB_TRIGGER, {
          refundChanged: {
            type: "UPDATE",
            refund: {
              _id: refund._id,
              payerName: refund.payerName,
              referenceNumber: refund.referenceNumber,
              amount: refund.amount,
              method: refund.method,
              refundDate: refund.refundDate,
              entries: refundedEntries
                .map((entry) => entry.entryNumber)
                .join(", "),
            },
          },
        })

        return {
          ok: true,
          message: "Refund updated successfully",
        }
      } catch (error) {
        throw error
      }
    }),
  },

  Subscription: {
    refundChanged: {
      subscribe: () => pubsub.asyncIterableIterator(SUB_TRIGGER),
    },
  },
}

export default refundResolvers