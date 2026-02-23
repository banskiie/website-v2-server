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
    //     // Find the entry to refund
    //     const entry = await Entry.findOne({
    //       entryNumber: args.input.entryList?.[0] // Assuming single entry per refund
    //     }).populate([
    //       {
    //         path: "event",
    //         populate: { path: "tournament" },
    //       },
    //       {
    //         path: "player1Entry player2Entry",
    //       },
    //     ])

    //     if (!entry) {
    //       throw new GraphQLError("Entry not found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })
    //     }

    //     // Check if entry has any payments that can be refunded
    //     const lastTransaction = entry.transactions?.[entry.transactions.length - 1]
    //     const currentPendingAmount = lastTransaction?.pendingAmount || 0
    //     const totalPaid = entry.transactions
    //       ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT)
    //       .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0

    //     // Calculate refundable amount (total paid - what's left pending)
    //     const refundableAmount = totalPaid - currentPendingAmount

    //     if (refundableAmount <= 0) {
    //       throw new GraphQLError("No refundable amount available for this entry", {
    //         extensions: { code: "INVALID_OPERATION" },
    //       })
    //     }

    //     // Validate refund amount doesn't exceed refundable amount
    //     if (args.input.amount > refundableAmount) {
    //       throw new GraphQLError(
    //         `Refund amount (${args.input.amount}) exceeds refundable amount (${refundableAmount})`,
    //         {
    //           extensions: { code: "INVALID_OPERATION" },
    //         }
    //       )
    //     }

    //     // Create the refund record
    //     const refund = await Refund.create({
    //       ...args.input,
    //       entryList: [entry._id],
    //       uploadedBy: ctx.user?._id,
    //     })

    //     // Calculate new pending amount after refund
    //     const newPendingAmount = currentPendingAmount + args.input.amount

    //     const refundTransaction = {
    //       transactionId: refund._id.toString(),
    //       transactionType: TransactionType.REFUND_PAYMENT,
    //       pendingAmount: newPendingAmount,
    //       amountChanged: -args.input.amount,
    //       transactionDate: new Date(),
    //     }

    //     // Determine new status based on new pending amount
    //     const eventPrice = entry.event.type === "DOUBLES"
    //       ? (entry.isEarlyBird
    //         ? (entry.event.earlyBirdPricePerPlayer || 0) * 2
    //         : (entry.event.pricePerPlayer || 0) * 2)
    //       : (entry.isEarlyBird
    //         ? (entry.event.earlyBirdPricePerPlayer || 0)
    //         : (entry.event.pricePerPlayer || 0))

    //     const newStatus = newPendingAmount >= eventPrice
    //       ? EntryStatus.PAYMENT_PENDING
    //       : newPendingAmount > 0
    //         ? EntryStatus.PAYMENT_PARTIALLY_PAID
    //         : EntryStatus.PAYMENT_PAID

    //     // Update entry with refund transaction and new status
    //     const updatedEntry = await Entry.findByIdAndUpdate(
    //       entry._id,
    //       {
    //         $push: {
    //           transactions: refundTransaction,
    //           statuses: {
    //             status: newStatus,
    //             date: new Date(),
    //             by: ctx.user?._id,
    //             reason: `Refund of ₱${args.input.amount.toFixed(2)} - Refund Ref: ${refund.referenceNumber}. Reason: ${args.input.remarks || 'No reason provided'}`,
    //           },
    //         },
    //       },
    //       { new: true }
    //     ).populate([
    //       {
    //         path: "event",
    //         populate: { path: "tournament" },
    //       },
    //       {
    //         path: "player1Entry player2Entry",
    //       },
    //     ])

    //     if (!updatedEntry) {
    //       throw new GraphQLError("Failed to update entry after refund", {
    //         extensions: { code: "INTERNAL_ERROR" },
    //       })
    //     }

    //     // Create log entry
    //     try {
    //       await logsModel.create({
    //         user: ctx.user?._id,
    //         action: `Processed refund of ₱${args.input.amount.toFixed(2)} for entry ${entry.entryNumber}`,
    //         metadata: {
    //           entryNumber: entry.entryNumber,
    //           refundId: refund._id,
    //           refundReference: refund.referenceNumber,
    //           refundAmount: args.input.amount,
    //           previousPendingAmount: currentPendingAmount,
    //           newPendingAmount: newPendingAmount,
    //           previousStatus: entry.statuses[entry.statuses.length - 1]?.status,
    //           newStatus: newStatus,
    //           reason: args.input.remarks || 'No reason provided',
    //           player1Name: `${entry.player1Entry.firstName} ${entry.player1Entry.lastName}`,
    //           player2Name: entry.player2Entry ? `${entry.player2Entry.firstName} ${entry.player2Entry.lastName}` : null,
    //           eventName: entry.event.name,
    //           tournamentName: entry.event.tournament.name,
    //           processedBy: {
    //             userId: ctx.user?._id,
    //             email: ctx.user?.email,
    //             name: ctx.user?.name,
    //           },
    //         },
    //       })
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
    //           entries: entry.entryNumber,
    //         },
    //       },
    //     })

    //     // Publish entry changed event - now safe because we've checked updatedEntry is not null
    //     pubsub.publish("ENTRY_CHANGED", {
    //       entryChanged: {
    //         type: "UPDATE",
    //         entry: {
    //           _id: updatedEntry._id,
    //           dateUpdated: new Date(),
    //           entryNumber: updatedEntry.entryNumber,
    //           entryKey: updatedEntry.entryKey,
    //           playerList: {
    //             player1Name: `${updatedEntry.player1Entry.firstName} ${updatedEntry.player1Entry.lastName}`,
    //             player2Name: updatedEntry.player2Entry
    //               ? `${updatedEntry.player2Entry.firstName} ${updatedEntry.player2Entry.lastName}`
    //               : null,
    //           },
    //           eventName: updatedEntry.event.name,
    //           tournamentName: updatedEntry.event.tournament.name,
    //           club: updatedEntry.club,
    //           isInSoftware: updatedEntry.isInSoftware,
    //           isEarlyBird: updatedEntry.isEarlyBird,
    //           currentStatus: newStatus,
    //         },
    //       },
    //     })

    //     const tournament = entry.event.tournament as ITournament
    //     const playerEmails = [
    //       entry.player1Entry.email,
    //       entry.player2Entry?.email,
    //     ].filter(Boolean)

    //     if (playerEmails.length > 0) {
    //       await transporter.sendMail({
    //         from: `"${tournament?.name}" <${process.env.SMTP_USER}>`,
    //         to: playerEmails.join(", "),
    //         cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
    //         subject: `${tournament?.name} | Refund Processed`,
    //         html: await render(
    //           createElement(RefundEmail, {
    //             refund,
    //             entries: [entry],
    //             tournament: tournament,
    //           })
    //         ),
    //       })
    //     }

    //     return {
    //       ok: true,
    //       message: `Refund of ₱${args.input.amount.toFixed(2)} successfully processed for entry ${entry.entryNumber}. New pending amount: ₱${newPendingAmount.toFixed(2)}`,
    //     }
    //   } catch (error) {
    //     try {
    //       await logsModel.create({
    //         user: ctx.user?._id || null,
    //         action: `Refund failed for entry ${args.input.entryList?.[0] || 'unknown'}`,
    //         metadata: {
    //           error: error instanceof Error ? error.message : String(error),
    //           refundAmount: args.input.amount,
    //           entryNumber: args.input.entryList?.[0],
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

    createRefund: compose(
      validateAuth({
        allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
      }),
      validateInput(CreateRefundSchema)
    )(async (_: any, args: { input: IRefundInput }, ctx: IContext) => {
      try {
        // Find ALL entries to refund - use $in operator to get all entries in the array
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

        // Define interface for entry data
        interface EntryData {
          entry: typeof entries[0];
          currentPendingAmount: number;
          totalPaid: number;
          refundableAmount: number;
          eventPrice: number;
        }

        // Calculate total refundable amount across all entries
        let totalRefundableAmount = 0
        const entriesData: EntryData[] = []

        for (const entry of entries) {
          const lastTransaction = entry.transactions?.[entry.transactions.length - 1]
          const currentPendingAmount = lastTransaction?.pendingAmount || 0
          const totalPaid = entry.transactions
            ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT)
            .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0

          const refundableAmount = totalPaid - currentPendingAmount

          // Calculate event price for status determination
          const eventPrice = entry.event.type === "DOUBLES"
            ? (entry.isEarlyBird
              ? (entry.event.earlyBirdPricePerPlayer || 0) * 2
              : (entry.event.pricePerPlayer || 0) * 2)
            : (entry.isEarlyBird
              ? (entry.event.earlyBirdPricePerPlayer || 0)
              : (entry.event.pricePerPlayer || 0))

          if (refundableAmount > 0) {
            totalRefundableAmount += refundableAmount
            entriesData.push({
              entry,
              currentPendingAmount,
              totalPaid,
              refundableAmount,
              eventPrice,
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
          const { entry, currentPendingAmount, refundableAmount, eventPrice }: any = entriesData[i]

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

          const newPendingAmount = Number((currentPendingAmount + entryRefundAmount).toFixed(2))

          const refundTransaction = {
            transactionId: refund._id.toString(),
            transactionType: TransactionType.REFUND_PAYMENT,
            pendingAmount: newPendingAmount,
            amountChanged: -entryRefundAmount,
            transactionDate: new Date(),
          }

          // Determine new status
          // let newStatus: EntryStatus
          // if (newPendingAmount >= eventPrice) {
          //   newStatus = EntryStatus.PAYMENT_PENDING
          // } else if (newPendingAmount > 0) {
          //   newStatus = EntryStatus.PAYMENT_PARTIALLY_PAID
          // } else {
          //   newStatus = EntryStatus.PAYMENT_PAID
          // }

          // Update entry
          // const updatedEntry = await Entry.findByIdAndUpdate(
          //   entry._id,
          //   {
          //     $push: {
          //       transactions: refundTransaction,
          //       statuses: {
          //         status: newStatus,
          //         date: new Date(),
          //         by: ctx.user?._id,
          //         reason: `Refund of ₱${entryRefundAmount.toFixed(2)} - Refund Ref: ${refund.referenceNumber}. Reason: ${args.input.remarks || 'No reason provided'}`,
          //       },
          //     },
          //   },
          //   { new: true }
          // ).populate([
          //   {
          //     path: "event",
          //     populate: { path: "tournament" },
          //   },
          //   {
          //     path: "player1Entry player2Entry",
          //   },
          // ])

          let newStatus: EntryStatus = EntryStatus.CANCELLED

          // Update entry
          const updatedEntry = await Entry.findByIdAndUpdate(
            entry._id,
            {
              $push: {
                transactions: refundTransaction,
                statuses: {
                  status: newStatus,
                  date: new Date(),
                  by: ctx.user?._id,
                  reason: `Refund of ₱${entryRefundAmount.toFixed(2)} - Refund Ref: ${refund.referenceNumber}. Entry returned to CANCELLED status.`,
                },
              },
            },
            { new: true }
          ).populate([
            {
              path: "event",
              populate: { path: "tournament" },
            },
            {
              path: "player1Entry player2Entry",
            },
          ])

          if (updatedEntry) {
            updatedEntries.push(updatedEntry)
          }

          remainingAmount = Number((remainingAmount - entryRefundAmount).toFixed(2))
        }

        // Create log entry for the bulk refund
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

        // Publish refund changed event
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

        // Publish entry changed events for each updated entry
        for (const updatedEntry of updatedEntries) {
          const currentStatus = updatedEntry.statuses?.[updatedEntry.statuses.length - 1]?.status

          pubsub.publish("ENTRY_CHANGED", {
            entryChanged: {
              type: "UPDATE",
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
              },
            },
          })
        }

        // Send email to all players
        const tournament = entries[0]?.event?.tournament as ITournament | undefined
        const allEmails = entries.flatMap(entry => [
          entry.player1Entry.email,
          entry.player2Entry?.email
        ]).filter((email): email is string => !!email)

        const uniqueEmails = [...new Set(allEmails)]

        if (uniqueEmails.length > 0 && tournament) {
          try {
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
            })
          } catch (emailError) {
            console.error("Failed to send refund email:", emailError)
          }
        }

        return {
          ok: true,
          message: `Refund of ₱${args.input.amount.toFixed(2)} successfully processed for ${entries.length} entr${entries.length > 1 ? 'ies' : 'y'}.`,
        }
      } catch (error) {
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