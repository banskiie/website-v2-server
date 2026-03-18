import {
  PaymentStatus,
  TransferEntryStatus,
  type IPaymentInput,
  type ITransferPaymentInput,
} from "../../types/payment.interface.js"
import Payment from "../../models/payment.model.js"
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
import PaymentSentEmail from "../../../emails/payment-sent-email.js"
import type { ITournament } from "../../types/tournament.interface.js"
import { EntryStatus, TransactionType, type IEntry } from "../../types/entry.interface.js"
import entryResolvers from "./entry.resolver.js"
import VerifiedEmail from "../../../emails/verified-email.js"
import PaymentRejectedEmail from "../../../emails/payment-rejected.js"
import jerseyModel from "../../models/jersey.model.js"
import { JerseyStatus } from "../../types/jersey.interface.js"
import logsModel from "../../models/logs.model.js"
import { CreatePaymentSchema } from "../../validators/payment.validator.js"

const SUB_TRIGGER = "PAYMENT_CHANGED"

const paymentResolvers = {
  Query: {
    payment: compose(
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
        const payment = await Payment.findById(args._id)
          .populate({
            path: "entryList.entry",
            model: "Entry",
            populate: {
              path: "player1Entry player2Entry",
            },
          })
          .populate({
            path: "statuses.by",
          })
          .populate({
            path: "remarks.by",
          })

        if (!payment)
          throw new GraphQLError("Payment not found", {
            extensions: { code: "NOT_FOUND" },
          })

        return payment
      } catch (error) {
        throw error
      }
    }),
    paymentsByEntryId: compose(
      validateAuth({
        allowedRoles: [
          Role.ADMIN,
          Role.ORGANIZER,
          Role.SUPPORT,
          Role.ACCOUNTING,
        ],
      })
    )(async (_: any, args: { entryId: string }, ctx: IContext) => {
      try {
        const entry = await Entry.findById(args.entryId);

        if (!entry) {
          throw new GraphQLError("Entry not found", {
            extensions: { code: "NOT_FOUND" },
          });
        }

        const payments = await Payment.find({
          "entryList.entry": new Types.ObjectId(args.entryId)
        })
          .populate({
            path: "entryList.entry",
            model: "Entry",
            populate: {
              path: "player1Entry player2Entry",
            },
          })
          .populate({
            path: "statuses.by",
            select: "name email"
          })
          .populate({
            path: "remarks.by",
            select: "name email"
          })
          .sort({ paymentDate: -1 })

        return payments;
      } catch (error) {
        throw error;
      }
    }),
    checkDuplicateReference: compose(
      validateAuth({
        allowedRoles: [
          Role.ADMIN,
          Role.SUPPORT,
          Role.ACCOUNTING,
        ],
      })
    )(async (_: any, args: { referenceNumber: string }) => {
      try {
        const payments = await Payment.find({
          referenceNumber: args.referenceNumber
        })
          .populate({
            path: "entryList.entry",
            model: "Entry",
            populate: {
              path: "player1Entry player2Entry",
            },
          })
          .populate({
            path: "statuses.by",
            select: "name email contactNumber username role isActive createdAt updatedAt"
          })
          .populate({
            path: "remarks.by",
            select: "name email contactNumber username role isActive createdAt updatedAt"
          })
          .sort({ createdAt: -1 })

        return payments
      } catch (error) {
        throw error
      }
    }),

    payments: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
      })
    )(
      async (
        _: any,
        { first, after, search, filter, sort }: IDataTableInput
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
            if (type !== "payment") throw new Error("Invalid cursor")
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
                localField: "entryList.entry",
                foreignField: "_id",
                as: "entryDocs",
              },
            },
            {
              $addFields: {
                currentStatus: {
                  $arrayElemAt: ["$statuses.status", -1],
                },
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
                paymentDate: 1,
                currentStatus: 1,
                entries: 1,
              },
            },
          ]

          // Fetch from DB
          let data = await Payment.aggregate(pipeline)

          const edges = data.slice(0, first).map((edge) => ({
            node: edge,
            // Encode the cursor
            cursor: toCursor("payment", edge._id.toString()),
          }))

          // Get total count (remove id and count all documents that match other criteria)
          const total = await Payment.aggregate([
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
        } catch (error) { }
      }
    ),
  },
  Mutation: {
    createPayment: compose(
      validateAuth({
        requireSignIn: false,
      })
    )(async (_: any, args: { input: IPaymentInput }, ctx: IContext) => {
      try {
        const entryNumbers = args.input.entryList.flatMap((e) => e.entry)

        const userId = ctx.user?._id;

        const existingEntries = await Entry.find({
          entryNumber: { $in: entryNumbers },
        }).populate([
          {
            path: "event",
            populate: { path: "tournament" },
          },
        ])

        const existingEntryNumbers = existingEntries.map((e) => e.entryNumber)
        const missingEntryNumbers = entryNumbers.filter(
          (num) => !existingEntryNumbers.includes(num)
        )

        if (missingEntryNumbers.length > 0) {
          throw new GraphQLError(`Entries not found: ${missingEntryNumbers.join(', ')}`, {
            extensions: { code: "NOT_FOUND" },
          })
        }

        const latestEntryStatuses = existingEntries.map(
          (entry) => entry.statuses[entry.statuses.length - 1]?.status
        )

        if (
          latestEntryStatuses.some(
            (status) =>
              ![
                EntryStatus.PAYMENT_PENDING,
                EntryStatus.PAYMENT_PARTIALLY_PAID,
                EntryStatus.PAYMENT_VERIFIED,
              ].includes(status as EntryStatus)
          )
        ) {
          throw new GraphQLError(
            `The following entries cannot be paid due to their current entry status: [${existingEntries
              .filter(
                (_, i) =>
                  latestEntryStatuses[i] !== EntryStatus.PAYMENT_PENDING &&
                  latestEntryStatuses[i] !== EntryStatus.PAYMENT_PARTIALLY_PAID &&
                  latestEntryStatuses[i] !== EntryStatus.PAYMENT_VERIFIED
              )
              .map((e) => e.entryNumber)
              .join(", ")}]`,
            {
              extensions: { code: "INVALID_OPERATION" },
            }
          )
        }

        type PaymentDistributionItem = {
          entryId: Types.ObjectId;
          entry: IEntry
          amountPaid: number;
          isFullyPaid: boolean;
          newPendingAmount: number;
        }

        const entriesWithPending = existingEntries.map(entry => {
          const lastTransaction = entry.transactions?.[entry.transactions?.length - 1]
          const pendingAmount = lastTransaction?.pendingAmount || 0

          return {
            entry,
            pendingAmount
          }
        })

        const totalPendingAmount = entriesWithPending.reduce((sum, item) => sum + item.pendingAmount, 0)
        const totalPaymentAmount = args.input.amount

        // Sort entries by pending amount (highest first)
        const sortedEntries = [...entriesWithPending].sort((a, b) => b.pendingAmount - a.pendingAmount)
        const paymentDistribution: PaymentDistributionItem[] = []
        let remainingPayment = totalPaymentAmount

        // Distribute payment to entries
        for (const entryItem of args.input.entryList) {
          const entryWithPending = entriesWithPending.find(
            item => entryItem.entry.includes(item.entry.entryNumber)
          )

          if (!entryWithPending) continue
          if (remainingPayment <= 0) break

          // Calculate amount for this entry - either full pending amount or remaining payment
          const amountForThisEntry = Math.min(remainingPayment, entryWithPending.pendingAmount)
          const isFullyPaid = amountForThisEntry >= entryWithPending.pendingAmount

          // Calculate new pending amount (can be negative if overpaid)
          const newPendingAmount = entryWithPending.pendingAmount - amountForThisEntry

          paymentDistribution.push({
            entryId: entryWithPending.entry._id,
            entry: entryWithPending.entry,
            amountPaid: amountForThisEntry,
            isFullyPaid,
            newPendingAmount: newPendingAmount
          })

          remainingPayment -= amountForThisEntry
        }

        const lastEntry = paymentDistribution[paymentDistribution.length - 1];
        if (lastEntry) {
          lastEntry.newPendingAmount -= remainingPayment;
          lastEntry.amountPaid += remainingPayment;
        }

        const totalOverpayment = remainingPayment > 0 ? remainingPayment : 0;

        const payment = await Payment.create({
          ...args.input,
          entryList: paymentDistribution.map(item => ({
            entry: [item.entryId],
            isFullyPaid: item.isFullyPaid
          })),
          statuses: [
            {
              status: PaymentStatus.SENT,
              date: new Date(),
              by: ctx.user?._id,
            },
          ],
        })

        if (userId) {
          try {
            const Log = logsModel

            const entryNumbersList = existingEntries.map(e => e.entryNumber).join(', ')
            const payerName = args.input.payerName || 'Anonymous'
            const paymentMethod = args.input.method || 'Unknown'

            await Log.create({
              user: userId,
              action: `Created payment ${payment.referenceNumber} for entries: ${entryNumbersList}`,
              metadata: {
                paymentId: payment._id,
                referenceNumber: payment.referenceNumber,
                amount: payment.amount,
                method: paymentMethod,
                payerName: payerName,
                paymentDate: payment.paymentDate,
                entries: entryNumbersList,
                entryCount: existingEntries.length,
                createdBy: {
                  userId: userId,
                  email: ctx.user?.email,
                  name: ctx.user?.name,
                },
                distribution: paymentDistribution.map(dist => ({
                  entryNumber: dist.entry.entryNumber,
                  amountPaid: dist.amountPaid,
                  isFullyPaid: dist.isFullyPaid,
                  newPendingAmount: dist.newPendingAmount
                })),
                totalPendingAmount: totalPendingAmount,
                totalPaymentAmount: totalPaymentAmount,
                overpayment: totalOverpayment
              }
            })

          } catch (logError) {
            console.error("Failed to create payment log:", logError)
          }
        } else {
          console.error(`Payment created anonymously: ${payment.referenceNumber}`)
        }

        await Promise.all(
          paymentDistribution.map(async (dist) => {
            const thisEntry = dist.entry

            // Determine new status based on pending amount
            let newStatus: EntryStatus;
            if (dist.newPendingAmount < 0) {
              // Overpayment case - still considered paid but with excess
              newStatus = EntryStatus.PAYMENT_PAID;
            } else if (dist.newPendingAmount === 0) {
              newStatus = EntryStatus.PAYMENT_PAID;
            } else {
              newStatus = EntryStatus.PAYMENT_PARTIALLY_PAID;
            }

            const newTransaction = {
              transactionId: payment._id.toString(),
              transactionType: TransactionType.BALANCE_PAYMENT,
              pendingAmount: dist.newPendingAmount,
              amountChanged: dist.amountPaid,
              transactionDate: new Date(),
            }

            const updatedEntry = await Entry.findByIdAndUpdate(
              thisEntry._id,
              {
                $push: {
                  statuses: {
                    status: newStatus,
                    date: new Date(),
                    by: ctx.user?._id || null,
                    reason: `Payment of ₱${dist.amountPaid.toFixed(2)} - Payment Ref: ${payment.referenceNumber}${dist.newPendingAmount < 0 ? ` (Excess: ₱${Math.abs(dist.newPendingAmount).toFixed(2)})` : ''}`,
                  },
                  transactions: newTransaction
                },
              },
              {
                new: true,
                populate: {
                  path: "event",
                  populate: { path: "tournament" },
                },
              }
            )

            if (!updatedEntry) return

            // Calculate all the fields needed for the frontend
            const lastTransaction = updatedEntry.transactions?.[updatedEntry.transactions.length - 1];
            const pendingAmount = lastTransaction?.pendingAmount ?? 0;
            const hasOverpayment = pendingAmount < 0;
            const totalExcess = hasOverpayment ? Math.abs(pendingAmount) : 0;

            // Calculate total paid from all BALANCE_PAYMENT transactions
            const totalPaid = updatedEntry.transactions
              ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT && t.amountChanged > 0)
              .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0;

            // Calculate total refund amount
            const totalRefundAmount = updatedEntry.transactions
              ?.filter(t => t.transactionType === TransactionType.REFUND_PAYMENT)
              .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

            const hasRefunds = totalRefundAmount > 0;

            // For individual entry logs - only create if user is authenticated
            if (userId) {
              try {
                const Log = logsModel
                const player1Name = `${thisEntry.player1Entry.firstName} ${thisEntry.player1Entry.lastName}`
                const player2Name = thisEntry.player2Entry
                  ? `${thisEntry.player2Entry.firstName} ${thisEntry.player2Entry.lastName}`
                  : null

                await Log.create({
                  user: userId,
                  action: `Updated entry ${thisEntry.entryNumber} with payment ${payment.referenceNumber}`,
                  metadata: {
                    entryNumber: thisEntry.entryNumber,
                    paymentReference: payment.referenceNumber,
                    amountPaid: dist.amountPaid,
                    newPendingAmount: dist.newPendingAmount,
                    isFullyPaid: dist.isFullyPaid,
                    hasExcess: dist.newPendingAmount < 0,
                    excessAmount: dist.newPendingAmount < 0 ? Math.abs(dist.newPendingAmount) : 0,
                    newStatus: newStatus,
                    player1: player1Name,
                    player2: player2Name,
                    eventName: (thisEntry.event as any)?.name,
                    tournamentName: (thisEntry.event as any)?.tournament?.name,
                    updatedBy: {
                      userId: userId,
                      email: ctx.user?.email,
                      name: ctx.user?.name,
                    }
                  }
                })
              } catch (entryLogError) {
                console.error(`Failed to create log for entry ${thisEntry.entryNumber}:`, entryLogError)
              }
            }

            const hasOverPayment = dist.newPendingAmount < 0;
            const totalExcessAmount = hasOverPayment ? Math.abs(dist.newPendingAmount) : 0;

            // Publish with all the fields needed for the frontend
            pubsub.publish("ENTRY_CHANGED", {
              entryChanged: {
                type: dist.isFullyPaid ? "PAID" : "PARTIALLY_PAID",
                entry: {
                  _id: updatedEntry._id,
                  dateUpdated: new Date(),
                  entryNumber: updatedEntry.entryNumber,
                  entryKey: updatedEntry.entryKey,
                  playerList: {
                    player1Name:
                      updatedEntry.player1Entry.firstName +
                      " " +
                      updatedEntry.player1Entry.lastName,
                    player2Name: updatedEntry.player2Entry
                      ? updatedEntry.player2Entry.firstName +
                      " " +
                      updatedEntry.player2Entry.lastName
                      : null,
                  },
                  eventName: (updatedEntry.event as any).name,
                  tournamentName: (updatedEntry.event as any).tournament?.name,
                  club: updatedEntry.club,
                  isInSoftware: updatedEntry.isInSoftware,
                  isEarlyBird: updatedEntry.isEarlyBird,
                  currentStatus: newStatus,
                  hasOverpayment: hasOverPayment,
                  totalExcess: totalExcessAmount,
                  pendingAmount: dist.newPendingAmount,
                  latestPaymentAmount: dist.amountPaid,
                  totalRefundAmount: totalRefundAmount,
                  hasRefunds: hasRefunds,
                  totalPaid: totalPaid,
                  transactions: updatedEntry.transactions
                },
              },
            })
          })
        )

        pubsub.publish(SUB_TRIGGER, {
          paymentChanged: {
            type: "CREATE",
            payment: {
              _id: payment._id,
              payerName: payment.payerName,
              referenceNumber: payment.referenceNumber,
              amount: payment.amount,
              method: payment.method,
              paymentDate: payment.paymentDate,
              currentStatus: PaymentStatus.SENT,
              entries: existingEntries
                .map((entry) => entry.entryNumber)
                .join(", "),
            },
          },
        })

        const tournament = existingEntries[0]?.event?.tournament
        const allPlayersEmails = existingEntries
          .flatMap((entry) => [
            entry.player1Entry.email,
            entry.player2Entry?.email,
          ])
          .filter(
            (email, index, self) => email && self.indexOf(email) === index
          )

        await transporter.sendMail({
          from: `"${tournament?.name}" <${process.env.SMTP_USER}>`,
          to: allPlayersEmails.filter(Boolean).join(", "),
          cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
          subject: `${tournament?.name} | Payment Sent Under Review`,
          html: await render(
            createElement(PaymentSentEmail, {
              payment,
              entries: existingEntries,
              tournament: tournament as ITournament,
            })
          ),
        })

        return {
          ok: true,
          message: "Payment successfully saved",
        }
      } catch (error) {
        if (ctx.user?._id) {
          try {
            const Log = logsModel
            await Log.create({
              user: ctx.user._id,
              action: `Failed to create payment`,
              metadata: {
                error: (error as any).message,
                entryNumbers: args.input.entryList.flatMap((e) => e.entry).join(', '),
                amount: args.input.amount,
                attemptedBy: {
                  userId: ctx.user._id,
                  email: ctx.user.email,
                  name: ctx.user.name,
                }
              }
            })
          } catch (logError) {
            console.error("Failed to create error log:", logError)
          }
        }

        throw error
      }
    }),
    // createPaymentByAdmin: compose(
    //   validateAuth({
    //     allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
    //   }),
    //   validateInput(CreatePaymentSchema)
    // )(async (_: any, args: { input: IPaymentInput }, ctx: IContext) => {
    //   try {
    //     const entryNumbers = args.input.entryList.flatMap((e) => e.entry)

    //     const userId = ctx.user?._id;

    //     const existingEntries = await Entry.find({
    //       entryNumber: { $in: entryNumbers },
    //     }).populate([
    //       {
    //         path: "event",
    //         populate: { path: "tournament" },
    //       },
    //     ])

    //     const existingEntryNumbers = existingEntries.map((e) => e.entryNumber)
    //     const missingEntryNumbers = entryNumbers.filter(
    //       (num) => !existingEntryNumbers.includes(num)
    //     )

    //     if (missingEntryNumbers.length > 0) {
    //       throw new GraphQLError(`Entries not found: ${missingEntryNumbers.join(', ')}`, {
    //         extensions: { code: "NOT_FOUND" },
    //       })
    //     }

    //     const latestEntryStatuses = existingEntries.map(
    //       (entry) => entry.statuses[entry.statuses.length - 1]?.status
    //     )

    //     if (
    //       latestEntryStatuses.some(
    //         (status) =>
    //           ![
    //             EntryStatus.PAYMENT_PENDING,
    //             EntryStatus.PAYMENT_PARTIALLY_PAID,
    //             EntryStatus.PAYMENT_VERIFIED,
    //           ].includes(status as EntryStatus)
    //       )
    //     ) {
    //       throw new GraphQLError(
    //         `The following entries cannot be paid due to their current entry status: [${existingEntries
    //           .filter(
    //             (_, i) =>
    //               latestEntryStatuses[i] !== EntryStatus.PAYMENT_PENDING &&
    //               latestEntryStatuses[i] !== EntryStatus.PAYMENT_PARTIALLY_PAID &&
    //               latestEntryStatuses[i] !== EntryStatus.PAYMENT_VERIFIED
    //           )
    //           .map((e) => e.entryNumber)
    //           .join(", ")}]`,
    //         {
    //           extensions: { code: "INVALID_OPERATION" },
    //         }
    //       )
    //     }

    //     type PaymentDistributionItem = {
    //       entryId: Types.ObjectId;
    //       entry: IEntry
    //       amountPaid: number;
    //       isFullyPaid: boolean;
    //       newPendingAmount: number;
    //     }

    //     const entriesWithPending = existingEntries.map(entry => {
    //       const lastTransaction = entry.transactions?.[entry.transactions?.length - 1]
    //       const pendingAmount = lastTransaction?.pendingAmount || 0

    //       return {
    //         entry,
    //         pendingAmount
    //       }
    //     })

    //     const totalPendingAmount = entriesWithPending.reduce((sum, item) => sum + item.pendingAmount, 0)
    //     const totalPaymentAmount = args.input.amount

    //     // Sort entries by pending amount (highest first)
    //     const sortedEntries = [...entriesWithPending].sort((a, b) => b.pendingAmount - a.pendingAmount)
    //     const paymentDistribution: PaymentDistributionItem[] = []
    //     let remainingPayment = totalPaymentAmount

    //     // Distribute payment to entries
    //     for (const entryItem of args.input.entryList) {
    //       const entryWithPending = entriesWithPending.find(
    //         item => entryItem.entry.includes(item.entry.entryNumber)
    //       )

    //       if (!entryWithPending) continue
    //       if (remainingPayment <= 0) break

    //       // Calculate amount for this entry - either full pending amount or remaining payment
    //       const amountForThisEntry = Math.min(remainingPayment, entryWithPending.pendingAmount)
    //       const isFullyPaid = amountForThisEntry >= entryWithPending.pendingAmount

    //       // Calculate new pending amount (can be negative if overpaid)
    //       const newPendingAmount = entryWithPending.pendingAmount - amountForThisEntry

    //       paymentDistribution.push({
    //         entryId: entryWithPending.entry._id,
    //         entry: entryWithPending.entry,
    //         amountPaid: amountForThisEntry,
    //         isFullyPaid,
    //         newPendingAmount: newPendingAmount // This will be negative for overpayments
    //       })

    //       remainingPayment -= amountForThisEntry
    //     }

    //     // Handle remaining payment (overpayment) by adding to the last entry as excess
    //     const lastEntry = paymentDistribution[paymentDistribution.length - 1];
    //     if (lastEntry) {
    //       lastEntry.newPendingAmount -= remainingPayment;
    //       lastEntry.amountPaid += remainingPayment;
    //       console.log(`Overpayment of ₱${remainingPayment} added to entry ${lastEntry.entry.entryNumber} as excess`);
    //     }
    //     // Calculate if there's any overpayment for logging
    //     const totalOverpayment = remainingPayment > 0 ? remainingPayment : 0;

    //     const payment = await Payment.create({
    //       ...args.input,
    //       entryList: paymentDistribution.map(item => ({
    //         entry: [item.entryId],
    //         isFullyPaid: item.isFullyPaid
    //       })),
    //       statuses: [
    //         {
    //           status: PaymentStatus.SENT,
    //           date: new Date(),
    //           by: ctx.user?._id,
    //         },
    //       ],
    //     })

    //     if (userId) {
    //       try {
    //         const Log = logsModel

    //         const entryNumbersList = existingEntries.map(e => e.entryNumber).join(', ')
    //         const payerName = args.input.payerName || 'Anonymous'
    //         const paymentMethod = args.input.method || 'Unknown'

    //         await Log.create({
    //           user: userId,
    //           action: `Created payment ${payment.referenceNumber} for entries: ${entryNumbersList}`,
    //           metadata: {
    //             paymentId: payment._id,
    //             referenceNumber: payment.referenceNumber,
    //             amount: payment.amount,
    //             method: paymentMethod,
    //             payerName: payerName,
    //             paymentDate: payment.paymentDate,
    //             entries: entryNumbersList,
    //             entryCount: existingEntries.length,
    //             createdBy: {
    //               userId: userId,
    //               email: ctx.user?.email,
    //               name: ctx.user?.name,
    //             },
    //             distribution: paymentDistribution.map(dist => ({
    //               entryNumber: dist.entry.entryNumber,
    //               amountPaid: dist.amountPaid,
    //               isFullyPaid: dist.isFullyPaid,
    //               newPendingAmount: dist.newPendingAmount
    //             })),
    //             totalPendingAmount: totalPendingAmount,
    //             totalPaymentAmount: totalPaymentAmount,
    //             overpayment: totalOverpayment
    //           }
    //         })

    //         console.log(`✓ Log created for payment ${payment.referenceNumber}`)
    //       } catch (logError) {
    //         console.error("Failed to create payment log:", logError)
    //       }
    //     } else {
    //       console.log(`Payment created anonymously: ${payment.referenceNumber}`)
    //     }

    //     await Promise.all(
    //       paymentDistribution.map(async (dist) => {
    //         const thisEntry = dist.entry

    //         // Determine new status based on pending amount
    //         let newStatus: EntryStatus;
    //         if (dist.newPendingAmount < 0) {
    //           // Overpayment case - still considered paid but with excess
    //           newStatus = EntryStatus.PAYMENT_PAID;
    //         } else if (dist.newPendingAmount === 0) {
    //           newStatus = EntryStatus.PAYMENT_PAID;
    //         } else {
    //           newStatus = EntryStatus.PAYMENT_PARTIALLY_PAID;
    //         }

    //         const newTransaction = {
    //           transactionId: payment._id.toString(),
    //           transactionType: TransactionType.BALANCE_PAYMENT,
    //           pendingAmount: dist.newPendingAmount,
    //           amountChanged: dist.amountPaid,
    //           transactionDate: new Date(),
    //         }

    //         const updatedEntry = await Entry.findByIdAndUpdate(
    //           thisEntry._id,
    //           {
    //             $push: {
    //               statuses: {
    //                 status: newStatus,
    //                 date: new Date(),
    //                 by: ctx.user?._id || null,
    //                 reason: `Payment of ₱${dist.amountPaid.toFixed(2)} - Payment Ref: ${payment.referenceNumber}${dist.newPendingAmount < 0 ? ` (Excess: ₱${Math.abs(dist.newPendingAmount).toFixed(2)})` : ''}`,
    //               },
    //               transactions: newTransaction
    //             },
    //           },
    //           {
    //             new: true,
    //             populate: {
    //               path: "event",
    //               populate: { path: "tournament" },
    //             },
    //           }
    //         )

    //         if (!updatedEntry) return

    //         // Calculate all the fields needed for the frontend
    //         const lastTransaction = updatedEntry.transactions?.[updatedEntry.transactions.length - 1];
    //         const pendingAmount = lastTransaction?.pendingAmount ?? 0;
    //         const hasOverpayment = pendingAmount < 0;
    //         const totalExcess = hasOverpayment ? Math.abs(pendingAmount) : 0;

    //         // Calculate total paid from all BALANCE_PAYMENT transactions
    //         const totalPaid = updatedEntry.transactions
    //           ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT && t.amountChanged > 0)
    //           .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0;

    //         // Calculate total refund amount
    //         const totalRefundAmount = updatedEntry.transactions
    //           ?.filter(t => t.transactionType === TransactionType.REFUND_PAYMENT)
    //           .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

    //         const hasRefunds = totalRefundAmount > 0;

    //         // For individual entry logs - only create if user is authenticated
    //         if (userId) {
    //           try {
    //             const Log = logsModel
    //             const player1Name = `${thisEntry.player1Entry.firstName} ${thisEntry.player1Entry.lastName}`
    //             const player2Name = thisEntry.player2Entry
    //               ? `${thisEntry.player2Entry.firstName} ${thisEntry.player2Entry.lastName}`
    //               : null

    //             await Log.create({
    //               user: userId,
    //               action: `Updated entry ${thisEntry.entryNumber} with payment ${payment.referenceNumber}`,
    //               metadata: {
    //                 entryNumber: thisEntry.entryNumber,
    //                 paymentReference: payment.referenceNumber,
    //                 amountPaid: dist.amountPaid,
    //                 newPendingAmount: dist.newPendingAmount,
    //                 isFullyPaid: dist.isFullyPaid,
    //                 hasExcess: dist.newPendingAmount < 0,
    //                 excessAmount: dist.newPendingAmount < 0 ? Math.abs(dist.newPendingAmount) : 0,
    //                 newStatus: newStatus,
    //                 player1: player1Name,
    //                 player2: player2Name,
    //                 eventName: (thisEntry.event as any)?.name,
    //                 tournamentName: (thisEntry.event as any)?.tournament?.name,
    //                 updatedBy: {
    //                   userId: userId,
    //                   email: ctx.user?.email,
    //                   name: ctx.user?.name,
    //                 }
    //               }
    //             })
    //           } catch (entryLogError) {
    //             console.error(`Failed to create log for entry ${thisEntry.entryNumber}:`, entryLogError)
    //           }
    //         }

    //         const hasOverPayment = dist.newPendingAmount < 0;
    //         const totalExcessAmount = hasOverPayment ? Math.abs(dist.newPendingAmount) : 0;

    //         // Publish with all the fields needed for the frontend
    //         pubsub.publish("ENTRY_CHANGED", {
    //           entryChanged: {
    //             type: dist.isFullyPaid ? "PAID" : "PARTIALLY_PAID",
    //             entry: {
    //               _id: updatedEntry._id,
    //               dateUpdated: new Date(),
    //               entryNumber: updatedEntry.entryNumber,
    //               entryKey: updatedEntry.entryKey,
    //               playerList: {
    //                 player1Name:
    //                   updatedEntry.player1Entry.firstName +
    //                   " " +
    //                   updatedEntry.player1Entry.lastName,
    //                 player2Name: updatedEntry.player2Entry
    //                   ? updatedEntry.player2Entry.firstName +
    //                   " " +
    //                   updatedEntry.player2Entry.lastName
    //                   : null,
    //               },
    //               eventName: (updatedEntry.event as any).name,
    //               tournamentName: (updatedEntry.event as any).tournament?.name,
    //               club: updatedEntry.club,
    //               isInSoftware: updatedEntry.isInSoftware,
    //               isEarlyBird: updatedEntry.isEarlyBird,
    //               currentStatus: newStatus,
    //               hasOverpayment: hasOverPayment,
    //               totalExcess: totalExcessAmount,
    //               pendingAmount: dist.newPendingAmount, // Important for Balance Due
    //               latestPaymentAmount: dist.amountPaid,
    //               totalRefundAmount: totalRefundAmount,
    //               hasRefunds: hasRefunds,
    //               totalPaid: totalPaid,
    //             },
    //           },
    //         })
    //       })
    //     )

    //     pubsub.publish(SUB_TRIGGER, {
    //       paymentChanged: {
    //         type: "CREATE",
    //         payment: {
    //           _id: payment._id,
    //           payerName: payment.payerName,
    //           referenceNumber: payment.referenceNumber,
    //           amount: payment.amount,
    //           method: payment.method,
    //           paymentDate: payment.paymentDate,
    //           currentStatus: PaymentStatus.SENT,
    //           entries: existingEntries
    //             .map((entry) => entry.entryNumber)
    //             .join(", "),
    //         },
    //       },
    //     })

    //     const tournament = existingEntries[0]?.event?.tournament
    //     const allPlayersEmails = existingEntries
    //       .flatMap((entry) => [
    //         entry.player1Entry.email,
    //         entry.player2Entry?.email,
    //       ])
    //       .filter(
    //         (email, index, self) => email && self.indexOf(email) === index
    //       )

    //     await transporter.sendMail({
    //       from: `"${tournament?.name}" <${process.env.SMTP_USER}>`,
    //       to: allPlayersEmails.filter(Boolean).join(", "),
    //       cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
    //       subject: `${tournament?.name} | Payment Sent Under Review`,
    //       html: await render(
    //         createElement(PaymentSentEmail, {
    //           payment,
    //           entries: existingEntries,
    //           tournament: tournament as ITournament,
    //         })
    //       ),
    //     })

    //     return {
    //       ok: true,
    //       message: "Payment successfully saved",
    //     }
    //   } catch (error) {
    //     if (ctx.user?._id) {
    //       try {
    //         const Log = logsModel
    //         await Log.create({
    //           user: ctx.user._id,
    //           action: `Failed to create payment`,
    //           metadata: {
    //             error: (error as any).message,
    //             entryNumbers: args.input.entryList.flatMap((e) => e.entry).join(', '),
    //             amount: args.input.amount,
    //             attemptedBy: {
    //               userId: ctx.user._id,
    //               email: ctx.user.email,
    //               name: ctx.user.name,
    //             }
    //           }
    //         })
    //       } catch (logError) {
    //         console.error("Failed to create error log:", logError)
    //       }
    //     }

    //     throw error
    //   }
    // }),

    // createPaymentByAdmin: compose(
    //   validateAuth({
    //     allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
    //   }),
    //   validateInput(CreatePaymentSchema)
    // )(async (_: any, args: { input: IPaymentInput }, ctx: IContext) => {
    //   try {
    //     const entryNumbers = args.input.entryList.flatMap((e) => e.entry)

    //     const userId = ctx.user?._id;

    //     const existingEntries = await Entry.find({
    //       entryNumber: { $in: entryNumbers },
    //     }).populate([
    //       {
    //         path: "event",
    //         populate: { path: "tournament" },
    //       },
    //     ])

    //     const existingEntryNumbers = existingEntries.map((e) => e.entryNumber)
    //     const missingEntryNumbers = entryNumbers.filter(
    //       (num) => !existingEntryNumbers.includes(num)
    //     )

    //     if (missingEntryNumbers.length > 0) {
    //       throw new GraphQLError(`Entries not found: ${missingEntryNumbers.join(', ')}`, {
    //         extensions: { code: "NOT_FOUND" },
    //       })
    //     }

    //     const latestEntryStatuses = existingEntries.map(
    //       (entry) => entry.statuses[entry.statuses.length - 1]?.status
    //     )

    //     if (
    //       latestEntryStatuses.some(
    //         (status) =>
    //           ![
    //             EntryStatus.PAYMENT_PENDING,
    //             EntryStatus.PAYMENT_PARTIALLY_PAID,
    //             EntryStatus.PAYMENT_VERIFIED,
    //           ].includes(status as EntryStatus)
    //       )
    //     ) {
    //       throw new GraphQLError(
    //         `The following entries cannot be paid due to their current entry status: [${existingEntries
    //           .filter(
    //             (_, i) =>
    //               latestEntryStatuses[i] !== EntryStatus.PAYMENT_PENDING &&
    //               latestEntryStatuses[i] !== EntryStatus.PAYMENT_PARTIALLY_PAID &&
    //               latestEntryStatuses[i] !== EntryStatus.PAYMENT_VERIFIED
    //           )
    //           .map((e) => e.entryNumber)
    //           .join(", ")}]`,
    //         {
    //           extensions: { code: "INVALID_OPERATION" },
    //         }
    //       )
    //     }

    //     type PaymentDistributionItem = {
    //       entryId: Types.ObjectId;
    //       entry: IEntry
    //       amountPaid: number;
    //       isFullyPaid: boolean;
    //       newPendingAmount: number;
    //     }

    //     const entriesWithPending = existingEntries.map(entry => {
    //       const lastTransaction = entry.transactions?.[entry.transactions?.length - 1]
    //       const pendingAmount = lastTransaction?.pendingAmount || 0

    //       return {
    //         entry,
    //         pendingAmount
    //       }
    //     })

    //     const totalPendingAmount = entriesWithPending.reduce((sum, item) => sum + item.pendingAmount, 0)
    //     const totalPaymentAmount = args.input.amount

    //     // Sort entries by pending amount (highest first)
    //     const sortedEntries = [...entriesWithPending].sort((a, b) => b.pendingAmount - a.pendingAmount)
    //     const paymentDistribution: PaymentDistributionItem[] = []
    //     let remainingPayment = totalPaymentAmount

    //     // Distribute payment to entries
    //     for (const entryItem of args.input.entryList) {
    //       const entryWithPending = entriesWithPending.find(
    //         item => entryItem.entry.includes(item.entry.entryNumber)
    //       )

    //       if (!entryWithPending) continue
    //       if (remainingPayment <= 0) break

    //       // Calculate amount for this entry - either full pending amount or remaining payment
    //       const amountForThisEntry = Math.min(remainingPayment, entryWithPending.pendingAmount)
    //       const isFullyPaid = amountForThisEntry >= entryWithPending.pendingAmount

    //       // Calculate new pending amount (can be negative if overpaid)
    //       const newPendingAmount = entryWithPending.pendingAmount - amountForThisEntry

    //       paymentDistribution.push({
    //         entryId: entryWithPending.entry._id,
    //         entry: entryWithPending.entry,
    //         amountPaid: amountForThisEntry,
    //         isFullyPaid,
    //         newPendingAmount: newPendingAmount // This will be negative for overpayments
    //       })

    //       remainingPayment -= amountForThisEntry
    //     }

    //     // Handle remaining payment (overpayment) by adding to the last entry as excess
    //     const lastEntry = paymentDistribution[paymentDistribution.length - 1];
    //     if (lastEntry) {
    //       lastEntry.newPendingAmount -= remainingPayment;
    //       lastEntry.amountPaid += remainingPayment;
    //       console.log(`Overpayment of ₱${remainingPayment} added to entry ${lastEntry.entry.entryNumber} as excess`);
    //     }
    //     // Calculate if there's any overpayment for logging
    //     const totalOverpayment = remainingPayment > 0 ? remainingPayment : 0;

    //     const payment = await Payment.create({
    //       ...args.input,
    //       entryList: paymentDistribution.map(item => ({
    //         entry: [item.entryId],
    //         isFullyPaid: item.isFullyPaid
    //       })),
    //       statuses: [
    //         {
    //           status: PaymentStatus.SENT,
    //           date: new Date(),
    //           by: ctx.user?._id,
    //         },
    //       ],
    //     })

    //     if (userId) {
    //       try {
    //         const Log = logsModel

    //         const entryNumbersList = existingEntries.map(e => e.entryNumber).join(', ')
    //         const payerName = args.input.payerName || 'Anonymous'
    //         const paymentMethod = args.input.method || 'Unknown'

    //         await Log.create({
    //           user: userId,
    //           action: `Created payment ${payment.referenceNumber} for entries: ${entryNumbersList}`,
    //           metadata: {
    //             paymentId: payment._id,
    //             referenceNumber: payment.referenceNumber,
    //             amount: payment.amount,
    //             method: paymentMethod,
    //             payerName: payerName,
    //             paymentDate: payment.paymentDate,
    //             entries: entryNumbersList,
    //             entryCount: existingEntries.length,
    //             createdBy: {
    //               userId: userId,
    //               email: ctx.user?.email,
    //               name: ctx.user?.name,
    //             },
    //             distribution: paymentDistribution.map(dist => ({
    //               entryNumber: dist.entry.entryNumber,
    //               amountPaid: dist.amountPaid,
    //               isFullyPaid: dist.isFullyPaid,
    //               newPendingAmount: dist.newPendingAmount
    //             })),
    //             totalPendingAmount: totalPendingAmount,
    //             totalPaymentAmount: totalPaymentAmount,
    //             overpayment: totalOverpayment
    //           }
    //         })

    //         console.log(`✓ Log created for payment ${payment.referenceNumber}`)
    //       } catch (logError) {
    //         console.error("Failed to create payment log:", logError)
    //       }
    //     } else {
    //       console.log(`Payment created anonymously: ${payment.referenceNumber}`)
    //     }

    //     await Promise.all(
    //       paymentDistribution.map(async (dist) => {
    //         const thisEntry = dist.entry

    //         // Determine new status based on pending amount
    //         let newStatus: EntryStatus;
    //         if (dist.newPendingAmount < 0) {
    //           // Overpayment case - still considered paid but with excess
    //           newStatus = EntryStatus.PAYMENT_PAID;
    //         } else if (dist.newPendingAmount === 0) {
    //           newStatus = EntryStatus.PAYMENT_PAID;
    //         } else {
    //           newStatus = EntryStatus.PAYMENT_PARTIALLY_PAID;
    //         }

    //         const newTransaction = {
    //           transactionId: payment._id.toString(),
    //           transactionType: TransactionType.BALANCE_PAYMENT,
    //           pendingAmount: dist.newPendingAmount,
    //           amountChanged: dist.amountPaid,
    //           transactionDate: new Date(),
    //         }

    //         const updatedEntry = await Entry.findByIdAndUpdate(
    //           thisEntry._id,
    //           {
    //             $push: {
    //               statuses: {
    //                 status: newStatus,
    //                 date: new Date(),
    //                 by: ctx.user?._id || null,
    //                 reason: `Payment of ₱${dist.amountPaid.toFixed(2)} - Payment Ref: ${payment.referenceNumber}${dist.newPendingAmount < 0 ? ` (Excess: ₱${Math.abs(dist.newPendingAmount).toFixed(2)})` : ''}`,
    //               },
    //               transactions: newTransaction
    //             },
    //           },
    //           {
    //             new: true,
    //             populate: {
    //               path: "event",
    //               populate: { path: "tournament" },
    //             },
    //           }
    //         )

    //         if (!updatedEntry) return

    //         // Calculate all the fields needed for the frontend
    //         const lastTransaction = updatedEntry.transactions?.[updatedEntry.transactions.length - 1];
    //         const pendingAmount = lastTransaction?.pendingAmount ?? 0;
    //         const hasOverpayment = pendingAmount < 0;
    //         const totalExcess = hasOverpayment ? Math.abs(pendingAmount) : 0;

    //         // Calculate total paid from all BALANCE_PAYMENT transactions
    //         const totalPaid = updatedEntry.transactions
    //           ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT && t.amountChanged > 0)
    //           .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0;

    //         // Calculate total refund amount
    //         const totalRefundAmount = updatedEntry.transactions
    //           ?.filter(t => t.transactionType === TransactionType.REFUND_PAYMENT)
    //           .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

    //         const hasRefunds = totalRefundAmount > 0;

    //         // For individual entry logs - only create if user is authenticated
    //         if (userId) {
    //           try {
    //             const Log = logsModel
    //             const player1Name = `${thisEntry.player1Entry.firstName} ${thisEntry.player1Entry.lastName}`
    //             const player2Name = thisEntry.player2Entry
    //               ? `${thisEntry.player2Entry.firstName} ${thisEntry.player2Entry.lastName}`
    //               : null

    //             await Log.create({
    //               user: userId,
    //               action: `Updated entry ${thisEntry.entryNumber} with payment ${payment.referenceNumber}`,
    //               metadata: {
    //                 entryNumber: thisEntry.entryNumber,
    //                 paymentReference: payment.referenceNumber,
    //                 amountPaid: dist.amountPaid,
    //                 newPendingAmount: dist.newPendingAmount,
    //                 isFullyPaid: dist.isFullyPaid,
    //                 hasExcess: dist.newPendingAmount < 0,
    //                 excessAmount: dist.newPendingAmount < 0 ? Math.abs(dist.newPendingAmount) : 0,
    //                 newStatus: newStatus,
    //                 player1: player1Name,
    //                 player2: player2Name,
    //                 eventName: (thisEntry.event as any)?.name,
    //                 tournamentName: (thisEntry.event as any)?.tournament?.name,
    //                 updatedBy: {
    //                   userId: userId,
    //                   email: ctx.user?.email,
    //                   name: ctx.user?.name,
    //                 }
    //               }
    //             })
    //           } catch (entryLogError) {
    //             console.error(`Failed to create log for entry ${thisEntry.entryNumber}:`, entryLogError)
    //           }
    //         }

    //         const hasOverPayment = dist.newPendingAmount < 0;
    //         const totalExcessAmount = hasOverPayment ? Math.abs(dist.newPendingAmount) : 0;

    //         // Publish with all the fields needed for the frontend
    //         pubsub.publish("ENTRY_CHANGED", {
    //           entryChanged: {
    //             type: dist.isFullyPaid ? "PAID" : "PARTIALLY_PAID",
    //             entry: {
    //               _id: updatedEntry._id,
    //               dateUpdated: new Date(),
    //               entryNumber: updatedEntry.entryNumber,
    //               entryKey: updatedEntry.entryKey,
    //               playerList: {
    //                 player1Name:
    //                   updatedEntry.player1Entry.firstName +
    //                   " " +
    //                   updatedEntry.player1Entry.lastName,
    //                 player2Name: updatedEntry.player2Entry
    //                   ? updatedEntry.player2Entry.firstName +
    //                   " " +
    //                   updatedEntry.player2Entry.lastName
    //                   : null,
    //               },
    //               eventName: (updatedEntry.event as any).name,
    //               tournamentName: (updatedEntry.event as any).tournament?.name,
    //               club: updatedEntry.club,
    //               isInSoftware: updatedEntry.isInSoftware,
    //               isEarlyBird: updatedEntry.isEarlyBird,
    //               currentStatus: newStatus,
    //               hasOverpayment: hasOverPayment,
    //               totalExcess: totalExcessAmount,
    //               pendingAmount: dist.newPendingAmount, // Important for Balance Due
    //               latestPaymentAmount: dist.amountPaid,
    //               totalRefundAmount: totalRefundAmount,
    //               hasRefunds: hasRefunds,
    //               totalPaid: totalPaid,
    //             },
    //           },
    //         })
    //       })
    //     )

    //     pubsub.publish(SUB_TRIGGER, {
    //       paymentChanged: {
    //         type: "CREATE",
    //         payment: {
    //           _id: payment._id,
    //           payerName: payment.payerName,
    //           referenceNumber: payment.referenceNumber,
    //           amount: payment.amount,
    //           method: payment.method,
    //           paymentDate: payment.paymentDate,
    //           currentStatus: PaymentStatus.SENT,
    //           entries: existingEntries
    //             .map((entry) => entry.entryNumber)
    //             .join(", "),
    //         },
    //       },
    //     })

    //     // ============= FIXED: Send email asynchronously without blocking =============
    //     // Don't await - let it run in the background
    //     Promise.resolve().then(async () => {
    //       try {
    //         const tournament = existingEntries[0]?.event?.tournament
    //         if (!tournament) {
    //           console.error("Tournament not found for email notification");
    //           return;
    //         }

    //         const allPlayersEmails = existingEntries
    //           .flatMap((entry) => [
    //             entry.player1Entry.email,
    //             entry.player2Entry?.email,
    //           ])
    //           .filter(
    //             (email, index, self) => email && self.indexOf(email) === index
    //           );

    //         if (allPlayersEmails.length === 0) {
    //           console.error("No valid email addresses found for payment notification");
    //           return;
    //         }

    //         await transporter.sendMail({
    //           from: `"${tournament?.name}" <${process.env.SMTP_USER}>`,
    //           to: allPlayersEmails.join(", "),
    //           cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
    //           subject: `${tournament?.name} | Payment Sent Under Review`,
    //           html: await render(
    //             createElement(PaymentSentEmail, {
    //               payment,
    //               entries: existingEntries,
    //               tournament: tournament as ITournament,
    //             })
    //           ),
    //         });

    //         console.log(`✓ Email sent for payment ${payment.referenceNumber}`);
    //       } catch (emailError) {
    //         // Log email error but don't affect the response
    //         console.error("Failed to send payment confirmation email:", emailError);

    //         // Optionally log to database
    //         try {
    //           const Log = logsModel;
    //           await Log.create({
    //             user: userId,
    //             action: `Failed to send email for payment ${payment.referenceNumber}`,
    //             metadata: {
    //               paymentId: payment._id,
    //               paymentReference: payment.referenceNumber,
    //               error: emailError instanceof Error ? emailError.message : String(emailError),
    //               entries: existingEntries.map(e => e.entryNumber).join(', '),
    //             }
    //           });
    //         } catch (logError) {
    //           console.error("Failed to log email error:", logError);
    //         }
    //       }
    //     }).catch(error => {
    //       // Catch any unhandled promise rejections
    //       console.error("Unhandled error in email sending promise:", error);
    //     });
    //     // ============================================================================

    //     return {
    //       ok: true,
    //       message: "Payment successfully saved",
    //     }
    //   } catch (error) {
    //     if (ctx.user?._id) {
    //       try {
    //         const Log = logsModel
    //         await Log.create({
    //           user: ctx.user._id,
    //           action: `Failed to create payment`,
    //           metadata: {
    //             error: (error as any).message,
    //             entryNumbers: args.input.entryList.flatMap((e) => e.entry).join(', '),
    //             amount: args.input.amount,
    //             attemptedBy: {
    //               userId: ctx.user._id,
    //               email: ctx.user.email,
    //               name: ctx.user.name,
    //             }
    //           }
    //         })
    //       } catch (logError) {
    //         console.error("Failed to create error log:", logError)
    //       }
    //     }

    //     throw error
    //   }
    // }),

    createPaymentByAdmin: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
      }),
      validateInput(CreatePaymentSchema)
    )(async (_: any, args: { input: IPaymentInput }, ctx: IContext) => {
      try {
        const entryNumbers = args.input.entryList.flatMap((e) => e.entry)

        const userId = ctx.user?._id;

        const existingEntries = await Entry.find({
          entryNumber: { $in: entryNumbers },
        }).populate([
          {
            path: "event",
            populate: { path: "tournament" },
          },
        ])

        const existingEntryNumbers = existingEntries.map((e) => e.entryNumber)
        const missingEntryNumbers = entryNumbers.filter(
          (num) => !existingEntryNumbers.includes(num)
        )

        if (missingEntryNumbers.length > 0) {
          throw new GraphQLError(`Entries not found: ${missingEntryNumbers.join(', ')}`, {
            extensions: { code: "NOT_FOUND" },
          })
        }

        const latestEntryStatuses = existingEntries.map(
          (entry) => entry.statuses[entry.statuses.length - 1]?.status
        )

        if (
          latestEntryStatuses.some(
            (status) =>
              ![
                EntryStatus.PAYMENT_PENDING,
                EntryStatus.PAYMENT_PARTIALLY_PAID,
                EntryStatus.PAYMENT_VERIFIED,
              ].includes(status as EntryStatus)
          )
        ) {
          throw new GraphQLError(
            `The following entries cannot be paid due to their current entry status: [${existingEntries
              .filter(
                (_, i) =>
                  latestEntryStatuses[i] !== EntryStatus.PAYMENT_PENDING &&
                  latestEntryStatuses[i] !== EntryStatus.PAYMENT_PARTIALLY_PAID &&
                  latestEntryStatuses[i] !== EntryStatus.PAYMENT_VERIFIED
              )
              .map((e) => e.entryNumber)
              .join(", ")}]`,
            {
              extensions: { code: "INVALID_OPERATION" },
            }
          )
        }

        type PaymentDistributionItem = {
          entryId: Types.ObjectId;
          entry: IEntry
          amountPaid: number;
          isFullyPaid: boolean;
          newPendingAmount: number;
        }

        const entriesWithPending = existingEntries.map(entry => {
          const lastTransaction = entry.transactions?.[entry.transactions?.length - 1]
          const pendingAmount = lastTransaction?.pendingAmount || 0

          return {
            entry,
            pendingAmount
          }
        })

        const totalPendingAmount = entriesWithPending.reduce((sum, item) => sum + item.pendingAmount, 0)
        const totalPaymentAmount = args.input.amount

        // Sort entries by pending amount (highest first)
        const sortedEntries = [...entriesWithPending].sort((a, b) => b.pendingAmount - a.pendingAmount)
        const paymentDistribution: PaymentDistributionItem[] = []
        let remainingPayment = totalPaymentAmount

        // Distribute payment to entries
        for (const entryItem of args.input.entryList) {
          const entryWithPending = entriesWithPending.find(
            item => entryItem.entry.includes(item.entry.entryNumber)
          )

          if (!entryWithPending) continue
          if (remainingPayment <= 0) break

          // Calculate amount for this entry - either full pending amount or remaining payment
          const amountForThisEntry = Math.min(remainingPayment, entryWithPending.pendingAmount)
          const isFullyPaid = amountForThisEntry >= entryWithPending.pendingAmount

          // Calculate new pending amount (can be negative if overpaid)
          const newPendingAmount = entryWithPending.pendingAmount - amountForThisEntry

          paymentDistribution.push({
            entryId: entryWithPending.entry._id,
            entry: entryWithPending.entry,
            amountPaid: amountForThisEntry,
            isFullyPaid,
            newPendingAmount: newPendingAmount // This will be negative for overpayments
          })

          remainingPayment -= amountForThisEntry
        }

        // Handle remaining payment (overpayment) by adding to the last entry as excess
        const lastEntry = paymentDistribution[paymentDistribution.length - 1];
        if (lastEntry) {
          lastEntry.newPendingAmount -= remainingPayment;
          lastEntry.amountPaid += remainingPayment;
        }
        // Calculate if there's any overpayment for logging
        const totalOverpayment = remainingPayment > 0 ? remainingPayment : 0;

        const payment = await Payment.create({
          ...args.input,
          entryList: paymentDistribution.map(item => ({
            entry: [item.entryId],
            isFullyPaid: item.isFullyPaid
          })),
          statuses: [
            {
              status: PaymentStatus.SENT,
              date: new Date(),
              by: ctx.user?._id,
            },
          ],
        })

        if (userId) {
          try {
            const Log = logsModel

            const entryNumbersList = existingEntries.map(e => e.entryNumber).join(', ')
            const payerName = args.input.payerName || 'Anonymous'
            const paymentMethod = args.input.method || 'Unknown'

            await Log.create({
              user: userId,
              action: `Created payment ${payment.referenceNumber} for entries: ${entryNumbersList}`,
              metadata: {
                paymentId: payment._id,
                referenceNumber: payment.referenceNumber,
                amount: payment.amount,
                method: paymentMethod,
                payerName: payerName,
                paymentDate: payment.paymentDate,
                entries: entryNumbersList,
                entryCount: existingEntries.length,
                createdBy: {
                  userId: userId,
                  email: ctx.user?.email,
                  name: ctx.user?.name,
                },
                distribution: paymentDistribution.map(dist => ({
                  entryNumber: dist.entry.entryNumber,
                  amountPaid: dist.amountPaid,
                  isFullyPaid: dist.isFullyPaid,
                  newPendingAmount: dist.newPendingAmount
                })),
                totalPendingAmount: totalPendingAmount,
                totalPaymentAmount: totalPaymentAmount,
                overpayment: totalOverpayment
              }
            })

          } catch (logError) {
            console.error("Failed to create payment log:", logError)
          }
        } else {
          console.error(`Payment created anonymously: ${payment.referenceNumber}`)
        }

        await Promise.all(
          paymentDistribution.map(async (dist) => {
            const thisEntry = dist.entry

            // Calculate total refunds so far
            const totalRefundsSoFar = thisEntry.transactions
              ?.filter(t => t.transactionType === TransactionType.REFUND_PAYMENT)
              .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0

            // Calculate total paid so far (including this payment)
            const totalPaidSoFar = (thisEntry.transactions
              ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT && t.amountChanged > 0)
              .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0) + dist.amountPaid

            // Calculate net paid after this payment and all refunds
            const netPaidAfterThisPayment = totalPaidSoFar - totalRefundsSoFar

            // Calculate entry fee
            const eventPrice = thisEntry.event.type === "DOUBLES"
              ? (thisEntry.isEarlyBird
                ? (thisEntry.event.earlyBirdPricePerPlayer || 0) * 2
                : (thisEntry.event.pricePerPlayer || 0) * 2)
              : (thisEntry.isEarlyBird
                ? (thisEntry.event.earlyBirdPricePerPlayer || 0)
                : (thisEntry.event.pricePerPlayer || 0))

            const isFullyPaidAfterThisPayment = netPaidAfterThisPayment >= eventPrice

            let newStatus: EntryStatus;
            if (dist.newPendingAmount < 0) {
              newStatus = EntryStatus.PAYMENT_PAID;
            } else if (isFullyPaidAfterThisPayment) {
              newStatus = EntryStatus.PAYMENT_PAID;
            } else if (dist.newPendingAmount === 0) {
              newStatus = EntryStatus.PAYMENT_PAID;
            } else {
              newStatus = EntryStatus.PAYMENT_PARTIALLY_PAID;
            }

            const newTransaction = {
              transactionId: payment._id.toString(),
              transactionType: TransactionType.BALANCE_PAYMENT,
              pendingAmount: dist.newPendingAmount,
              amountChanged: dist.amountPaid,
              transactionDate: new Date(),
            }

            const updatedEntry = await Entry.findByIdAndUpdate(
              thisEntry._id,
              {
                $push: {
                  statuses: {
                    status: newStatus,
                    date: new Date(),
                    by: ctx.user?._id || null,
                    reason: `Payment of ₱${dist.amountPaid.toFixed(2)} - Payment Ref: ${payment.referenceNumber}${dist.newPendingAmount < 0 ? ` (Excess: ₱${Math.abs(dist.newPendingAmount).toFixed(2)})` : ''}`,
                  },
                  transactions: newTransaction
                },
              },
              {
                new: true,
                populate: {
                  path: "event",
                  populate: { path: "tournament" },
                },
              }
            )

            if (!updatedEntry) return

            // Calculate all the fields needed for the frontend
            const lastTransaction = updatedEntry.transactions?.[updatedEntry.transactions.length - 1];
            const pendingAmount = lastTransaction?.pendingAmount ?? 0;
            const hasOverpayment = pendingAmount < 0;
            const totalExcess = hasOverpayment ? Math.abs(pendingAmount) : 0;

            // Calculate total paid from all BALANCE_PAYMENT transactions
            const totalPaid = updatedEntry.transactions
              ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT && t.amountChanged > 0)
              .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0;

            // Calculate total refund amount
            const totalRefundAmount = updatedEntry.transactions
              ?.filter(t => t.transactionType === TransactionType.REFUND_PAYMENT)
              .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

            const hasRefunds = totalRefundAmount > 0;

            // For individual entry logs - only create if user is authenticated
            if (userId) {
              try {
                const Log = logsModel
                const player1Name = `${thisEntry.player1Entry.firstName} ${thisEntry.player1Entry.lastName}`
                const player2Name = thisEntry.player2Entry
                  ? `${thisEntry.player2Entry.firstName} ${thisEntry.player2Entry.lastName}`
                  : null

                await Log.create({
                  user: userId,
                  action: `Updated entry ${thisEntry.entryNumber} with payment ${payment.referenceNumber}`,
                  metadata: {
                    entryNumber: thisEntry.entryNumber,
                    paymentReference: payment.referenceNumber,
                    amountPaid: dist.amountPaid,
                    newPendingAmount: dist.newPendingAmount,
                    isFullyPaid: dist.isFullyPaid,
                    hasExcess: dist.newPendingAmount < 0,
                    excessAmount: dist.newPendingAmount < 0 ? Math.abs(dist.newPendingAmount) : 0,
                    newStatus: newStatus,
                    player1: player1Name,
                    player2: player2Name,
                    eventName: (thisEntry.event as any)?.name,
                    tournamentName: (thisEntry.event as any)?.tournament?.name,
                    updatedBy: {
                      userId: userId,
                      email: ctx.user?.email,
                      name: ctx.user?.name,
                    }
                  }
                })
              } catch (entryLogError) {
                console.error(`Failed to create log for entry ${thisEntry.entryNumber}:`, entryLogError)
              }
            }

            const hasOverPayment = dist.newPendingAmount < 0;
            const totalExcessAmount = hasOverPayment ? Math.abs(dist.newPendingAmount) : 0;

            // Publish with all the fields needed for the frontend
            pubsub.publish("ENTRY_CHANGED", {
              entryChanged: {
                type: dist.isFullyPaid ? "PAID" : "PARTIALLY_PAID",
                entry: {
                  _id: updatedEntry._id,
                  dateUpdated: new Date(),
                  entryNumber: updatedEntry.entryNumber,
                  entryKey: updatedEntry.entryKey,
                  playerList: {
                    player1Name:
                      updatedEntry.player1Entry.firstName +
                      " " +
                      updatedEntry.player1Entry.lastName,
                    player2Name: updatedEntry.player2Entry
                      ? updatedEntry.player2Entry.firstName +
                      " " +
                      updatedEntry.player2Entry.lastName
                      : null,
                  },
                  eventName: (updatedEntry.event as any).name,
                  tournamentName: (updatedEntry.event as any).tournament?.name,
                  club: updatedEntry.club,
                  isInSoftware: updatedEntry.isInSoftware,
                  isEarlyBird: updatedEntry.isEarlyBird,
                  currentStatus: newStatus,
                  hasOverpayment: hasOverPayment,
                  totalExcess: totalExcessAmount,
                  pendingAmount: dist.newPendingAmount,
                  latestPaymentAmount: dist.amountPaid,
                  totalRefundAmount: totalRefundAmount,
                  hasRefunds: hasRefunds,
                  totalPaid: totalPaid,
                  transactions: updatedEntry.transactions
                },
              },
            })
          })
        )

        pubsub.publish(SUB_TRIGGER, {
          paymentChanged: {
            type: "CREATE",
            payment: {
              _id: payment._id,
              payerName: payment.payerName,
              referenceNumber: payment.referenceNumber,
              amount: payment.amount,
              method: payment.method,
              paymentDate: payment.paymentDate,
              currentStatus: PaymentStatus.SENT,
              entries: existingEntries
                .map((entry) => entry.entryNumber)
                .join(", "),
            },
          },
        })

        // Send email asynchronously
        Promise.resolve().then(async () => {
          try {
            const tournament = existingEntries[0]?.event?.tournament
            if (!tournament) {
              console.error("Tournament not found for email notification");
              return;
            }

            const allPlayersEmails = existingEntries
              .flatMap((entry) => [
                entry.player1Entry.email,
                entry.player2Entry?.email,
              ])
              .filter(
                (email, index, self) => email && self.indexOf(email) === index
              );

            if (allPlayersEmails.length === 0) {
              console.error("No valid email addresses found for payment notification");
              return;
            }

            await transporter.sendMail({
              from: `"${tournament?.name}" <${process.env.SMTP_USER}>`,
              to: allPlayersEmails.join(", "),
              cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
              subject: `${tournament?.name} | Payment Sent Under Review`,
              html: await render(
                createElement(PaymentSentEmail, {
                  payment,
                  entries: existingEntries,
                  tournament: tournament as ITournament,
                })
              ),
            });

          } catch (emailError) {
            console.error("Failed to send payment confirmation email:", emailError);

            try {
              const Log = logsModel;
              await Log.create({
                user: userId,
                action: `Failed to send email for payment ${payment.referenceNumber}`,
                metadata: {
                  paymentId: payment._id,
                  paymentReference: payment.referenceNumber,
                  error: emailError instanceof Error ? emailError.message : String(emailError),
                  entries: existingEntries.map(e => e.entryNumber).join(', '),
                }
              });
            } catch (logError) {
              console.error("Failed to log email error:", logError);
            }
          }
        }).catch(error => {
          console.error("Unhandled error in email sending promise:", error);
        });

        return {
          ok: true,
          message: "Payment successfully saved",
        }
      } catch (error) {
        if (ctx.user?._id) {
          try {
            const Log = logsModel
            await Log.create({
              user: ctx.user._id,
              action: `Failed to create payment`,
              metadata: {
                error: (error as any).message,
                entryNumbers: args.input.entryList.flatMap((e) => e.entry).join(', '),
                amount: args.input.amount,
                attemptedBy: {
                  userId: ctx.user._id,
                  email: ctx.user.email,
                  name: ctx.user.name,
                }
              }
            })
          } catch (logError) {
            console.error("Failed to create error log:", logError)
          }
        }

        throw error
      }
    }),

    updatePayment: compose(
      validateAuth({
        allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
      })
    )(async (_: any, args: { input: IPaymentInput }) => {
      try {
        const entryNumbers = args.input.entryList.flatMap((e) => e.entry)
        const existingEntries = await Entry.find({
          entryNumber: { $in: entryNumbers },
        })

        const existingEntryNumbers = existingEntries.map((e) => e.entryNumber)
        const missingEntryNumbers = entryNumbers.filter(
          (num) => !existingEntryNumbers.includes(num)
        )

        if (missingEntryNumbers.length > 0) {
          throw new GraphQLError(`Entries not found: ${missingEntryNumbers.join(', ')}`, {
            extensions: { code: "NOT_FOUND" },
          })
        }

        const paymentData = {
          ...args.input,
          entryList: args.input.entryList.map(item => ({
            entry: existingEntries
              .filter(entry => item.entry.includes(entry.entryNumber))
              .map(entry => entry._id),
            isFullyPaid: item.isFullyPaid
          })),
        }

        const payment = await Payment.findByIdAndUpdate(
          args.input._id,
          paymentData,
          {
            new: true,
          }
        )

        if (!payment)
          throw new GraphQLError("Payment not found", {
            extensions: { code: "NOT_FOUND" },
          })

        pubsub.publish(SUB_TRIGGER, {
          paymentChanged: {
            type: "UPDATE",
            payment: {
              _id: payment._id,
              payerName: payment.payerName,
              referenceNumber: payment.referenceNumber,
              amount: payment.amount,
              method: payment.method,
              paymentDate: payment.paymentDate,
              currentStatus: payment.statuses[payment.statuses.length - 1]?.status || PaymentStatus.SENT,
              entries: existingEntries
                .map((entry) => entry.entryNumber)
                .join(", "),
            },
          },
        })

        return {
          ok: true,
          message: "Payment updated successfully",
        }
      } catch (error) {
        throw error
      }
    }),

    // Kani kay sa refunded one gina display ang payment_verified if ang lastpayment kay ma verified gikan sa refunded one, like mag pay kag same amount sa refunded one or amount na sa same entry na gikan to verified pero pag refund kay nibalik og payment_partially_paid, like refunded siya og na sobraan og ka refund og imo gibayad balik ang kulang na due amount and then pag verify kay mahimo ra og payment_verified instea of verified.
    // verifyPayment: compose(
    //   validateAuth({
    //     allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
    //   })
    // )(async (_: any, args: { _id: string }, ctx: IContext) => {
    //   try {
    //     if (!ctx.user)
    //       throw new GraphQLError("Unauthorized", {
    //         extensions: { code: "UNAUTHORIZED" },
    //       })

    //     const payment = await Payment.findById(args._id).populate(
    //       "entryList.entry"
    //     )

    //     if (!payment)
    //       throw new GraphQLError("Payment not found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })

    //     const currentStatus = payment.statuses[payment.statuses.length - 1]?.status
    //     if (currentStatus === PaymentStatus.VERIFIED) {
    //       throw new GraphQLError("Payment is already verified", {
    //         extensions: { code: "INVALID_OPERATION" },
    //       })
    //     }

    //     // Store previous status for logging
    //     const previousStatus = currentStatus || "PENDING"

    //     payment.statuses.push({
    //       status: PaymentStatus.VERIFIED,
    //       date: new Date(),
    //       by: ctx.user,
    //     })

    //     await payment.save()

    //     // Log payment verification
    //     try {
    //       const Log = logsModel;

    //       const entryNumbers = payment.entryList.map(e => e.entry.entryNumber).join(", ");

    //       await Log.create({
    //         user: ctx.user._id,
    //         action: `Verified payment ${payment.referenceNumber} for entries: ${entryNumbers}`,
    //         metadata: {
    //           paymentId: payment._id,
    //           paymentReferenceNumber: payment.referenceNumber,
    //           payerName: payment.payerName,
    //           amount: payment.amount,
    //           paymentMethod: payment.method,
    //           paymentDate: payment.paymentDate,
    //           previousStatus: previousStatus,
    //           newStatus: PaymentStatus.VERIFIED,
    //           verifiedBy: {
    //             userId: ctx.user._id,
    //             email: ctx.user.email,
    //             name: ctx.user.name,
    //           },
    //           verifiedEntries: payment.entryList.map(e => ({
    //             entryNumber: e.entry.entryNumber,
    //             isFullyPaid: e.isFullyPaid
    //           })),
    //           totalEntries: payment.entryList.length,
    //           fullyPaidEntries: payment.entryList.filter(e => e.isFullyPaid).length,
    //           partiallyPaidEntries: payment.entryList.filter(e => !e.isFullyPaid).length,
    //           notes: `Payment verified for ${payment.entryList.length} entries`
    //         }
    //       });

    //       console.log(`✓ Log created for payment verification ${payment.referenceNumber} by ${ctx.user.email}`);
    //     } catch (logError) {
    //       console.error("Failed to create log entry for payment verification:", logError);
    //     }

    //     const entryIds = payment.entryList.map((e) => e.entry._id)
    //     const existingEntries = await Entry.find({
    //       _id: { $in: entryIds },
    //     }).populate([
    //       {
    //         path: "event",
    //         populate: { path: "tournament" },
    //       },
    //     ])

    //     pubsub.publish(SUB_TRIGGER, {
    //       paymentChanged: {
    //         type: "UPDATE",
    //         payment: {
    //           _id: payment._id,
    //           payerName: payment.payerName,
    //           referenceNumber: payment.referenceNumber,
    //           amount: payment.amount,
    //           method: payment.method,
    //           paymentDate: payment.paymentDate,
    //           currentStatus: PaymentStatus.VERIFIED,
    //           entries: existingEntries
    //             .map((entry) => entry.entryNumber)
    //             .join(", "),
    //         },
    //       },
    //     })

    //     const fullyPaidEntryIds = payment.entryList
    //       .filter((e) => e.isFullyPaid)
    //       .map((e) => e.entry._id.toString())

    //     const entriesWithPaymentAmount = await Promise.all(
    //       existingEntries.map(async (entry) => {
    //         const paymentTransaction = entry.transactions?.find(
    //           t => t.transactionId === payment._id.toString() &&
    //             t.transactionType === TransactionType.BALANCE_PAYMENT
    //         )

    //         return {
    //           entry,
    //           amountPaid: paymentTransaction?.amountChanged || 0,
    //           isFullyPaid: fullyPaidEntryIds.includes(entry._id.toString()),
    //           currentPendingAmount: paymentTransaction?.pendingAmount || 0
    //         }
    //       })
    //     )

    //     await Promise.all(
    //       entriesWithPaymentAmount.map(async ({ entry, amountPaid, isFullyPaid, currentPendingAmount }) => {
    //         // Get the payment transaction
    //         const paymentTransaction = entry.transactions?.find(
    //           t => t.transactionId === payment._id.toString() &&
    //             t.transactionType === TransactionType.BALANCE_PAYMENT
    //         );

    //         const pendingAmount = paymentTransaction?.pendingAmount ?? 0;
    //         const hasOverpayment = pendingAmount < 0;
    //         const overpaymentAmount = hasOverpayment ? Math.abs(pendingAmount) : 0;

    //         // ============= CHECK ALL PAYMENTS FOR THIS ENTRY =============
    //         // Find ALL payments for this entry (not just the current one)
    //         const allPaymentsForEntry = await Payment.find({
    //           "entryList.entry": entry._id
    //         });

    //         console.log(`Entry ${entry.entryNumber} has ${allPaymentsForEntry.length} total payments`);

    //         // Check the verification status of each payment
    //         let verifiedPaymentCount = 0;
    //         let unverifiedPaymentCount = 0;

    //         for (const p of allPaymentsForEntry) {
    //           // Get the latest status of each payment
    //           const latestPaymentStatus = p.statuses[p.statuses.length - 1]?.status;
    //           const isThisPaymentVerified = latestPaymentStatus === PaymentStatus.VERIFIED;

    //           if (isThisPaymentVerified) {
    //             verifiedPaymentCount++;
    //           } else {
    //             unverifiedPaymentCount++;
    //           }

    //           console.log(`  Payment ${p.referenceNumber}: status = ${latestPaymentStatus}`);
    //         }

    //         // A payment is considered verified if its latest status is VERIFIED
    //         const isThisPaymentVerified = payment.statuses.some(s => s.status === PaymentStatus.VERIFIED);

    //         // ALL payments are verified ONLY if there are NO unverified payments
    //         const allPaymentsVerified = allPaymentsForEntry.length > 0 && unverifiedPaymentCount === 0;

    //         console.log(`Entry ${entry.entryNumber}:`);
    //         console.log(`  - Total payments: ${allPaymentsForEntry.length}`);
    //         console.log(`  - Verified payments: ${verifiedPaymentCount}`);
    //         console.log(`  - Unverified payments: ${unverifiedPaymentCount}`);
    //         console.log(`  - All payments verified: ${allPaymentsVerified}`);
    //         // =======================================================================

    //         // ============= CALCULATE ENTRY FINANCIALS WITH REFUNDS =============
    //         // Calculate the entry's total fee
    //         const event = entry.event as any;
    //         const isEarlyBird = entry.isEarlyBird;
    //         const pricePerPlayer = isEarlyBird
    //           ? event?.earlyBirdPricePerPlayer || event?.pricePerPlayer
    //           : event?.pricePerPlayer;

    //         const entryTotalFee = event?.type === "DOUBLES"
    //           ? (pricePerPlayer * 2)
    //           : pricePerPlayer;

    //         // Calculate total paid from ALL verified payments
    //         const allVerifiedPayments = await Payment.find({
    //           "entryList.entry": entry._id,
    //           statuses: { $elemMatch: { status: PaymentStatus.VERIFIED } }
    //         });

    //         const totalVerifiedPaid = allVerifiedPayments.reduce((sum, p) => sum + p.amount, 0);

    //         // Calculate total refunds from REFUND_PAYMENT transactions
    //         const totalRefunds = entry.transactions
    //           ?.filter(t => t.transactionType === TransactionType.REFUND_PAYMENT)
    //           .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

    //         // Calculate net paid amount (total paid minus refunds)
    //         const netPaidAmount = totalVerifiedPaid - totalRefunds;

    //         // Check if entry is fully paid (net paid amount >= entry fee)
    //         const isEntryFullyPaid = netPaidAmount >= entryTotalFee;
    //         const remainingBalance = Math.max(0, entryTotalFee - netPaidAmount);
    //         const hasExcessPayment = netPaidAmount > entryTotalFee;
    //         const excessAmount = hasExcessPayment ? netPaidAmount - entryTotalFee : 0;

    //         console.log(`Entry ${entry.entryNumber} financials:`);
    //         console.log(`  - Entry fee: ₱${entryTotalFee}`);
    //         console.log(`  - Total verified paid: ₱${totalVerifiedPaid}`);
    //         console.log(`  - Total refunds: ₱${totalRefunds}`);
    //         console.log(`  - Net paid amount: ₱${netPaidAmount}`);
    //         console.log(`  - Is fully paid: ${isEntryFullyPaid}`);
    //         console.log(`  - Remaining balance: ₱${remainingBalance}`);
    //         console.log(`  - Has excess payment: ${hasExcessPayment}`);
    //         console.log(`  - Excess amount: ₱${excessAmount}`);
    //         // ====================================================================

    //         // ============= DETERMINE AND ADD THE CORRECT STATUS =============
    //         // Determine the final status for the entry
    //         let finalEntryStatus: EntryStatus;

    //         if (allPaymentsVerified) {
    //           if (isEntryFullyPaid) {
    //             // All payments verified AND entry is fully paid (net amount covers the fee)
    //             finalEntryStatus = EntryStatus.VERIFIED;
    //           } else {
    //             // All payments verified but entry is not fully paid (shouldn't happen with all payments verified)
    //             finalEntryStatus = EntryStatus.PAYMENT_VERIFIED;
    //           }
    //         } else {
    //           // Not all payments are verified yet
    //           finalEntryStatus = EntryStatus.PAYMENT_VERIFIED;
    //         }

    //         console.log(`Entry ${entry.entryNumber} final status: ${finalEntryStatus}`);

    //         // Check if we already added PAYMENT_VERIFIED for this specific payment
    //         const hasPaymentVerifiedForThisPayment = payment.referenceNumber
    //           ? entry.statuses.some(s =>
    //             s.status === EntryStatus.PAYMENT_VERIFIED &&
    //             s.reason?.includes(payment.referenceNumber as string)
    //           )
    //           : entry.statuses.some(s =>
    //             s.status === EntryStatus.PAYMENT_VERIFIED &&
    //             s.reason?.includes(payment._id.toString())
    //           );

    //         // Only add PAYMENT_VERIFIED if it doesn't exist for this payment
    //         if (isThisPaymentVerified && !hasPaymentVerifiedForThisPayment) {
    //           entry.statuses.push({
    //             status: EntryStatus.PAYMENT_VERIFIED,
    //             date: new Date(),
    //             by: ctx.user,
    //             reason: `Payment Reference No.: ${payment.referenceNumber || payment._id.toString()}`,
    //           });
    //           console.log(`  ✓ Added PAYMENT_VERIFIED status for payment ${payment.referenceNumber}`);
    //         }

    //         // IMPORTANT: Always check if the entry is fully paid based on current financials
    //         // Do NOT rely on existing VERIFIED status
    //         if (allPaymentsVerified && isEntryFullyPaid) {
    //           // Always add VERIFIED if the entry is fully paid, regardless of whether it existed before
    //           // This ensures that after refunds and new payments, the status is correct

    //           // Remove any existing VERIFIED status if we're adding a new one (optional)
    //           // This ensures the latest VERIFIED is at the end
    //           entry.statuses = entry.statuses.filter(s => s.status !== EntryStatus.VERIFIED);

    //           entry.statuses.push({
    //             status: EntryStatus.VERIFIED,
    //             date: new Date(),
    //             by: ctx.user,
    //             reason: `All payments verified and entry fully paid. Total paid: ₱${totalVerifiedPaid.toFixed(2)}, Refunds: ₱${totalRefunds.toFixed(2)}`,
    //           });
    //           console.log(`  ✓ Added VERIFIED status for entry ${entry.entryNumber}`);

    //           // Update jerseys to PAID only when entry is fully verified
    //           const playerIds = [
    //             entry.connectedPlayer1,
    //             entry.connectedPlayer2
    //           ].filter(Boolean)

    //           if (playerIds.length > 0) {
    //             const jerseys = await jerseyModel.find({
    //               player: { $in: playerIds },
    //               tournament: entry.event.tournament._id
    //             }).populate("player")

    //             for (const jersey of jerseys) {
    //               jersey.statuses.push({
    //                 status: JerseyStatus.PAID,
    //                 dateUpdated: new Date(),
    //               })
    //               await jersey.save()

    //               // Log jersey status update
    //               try {
    //                 const Log = logsModel;
    //                 await Log.create({
    //                   user: ctx.user._id,
    //                   action: `Updated jersey status to PAID for player ${jersey.player?.firstName || ''} ${jersey.player?.lastName || ''} in entry ${entry.entryNumber}`,
    //                   metadata: {
    //                     entryNumber: entry.entryNumber,
    //                     jerseyId: jersey._id,
    //                     playerId: jersey.player?._id,
    //                     playerName: `${jersey.player?.firstName || ''} ${jersey.player?.lastName || ''}`.trim(),
    //                     jerseySize: jersey.size,
    //                     previousJerseyStatus: jersey.statuses[jersey.statuses.length - 2]?.status || "PENDING",
    //                     newJerseyStatus: JerseyStatus.PAID,
    //                     updatedBy: {
    //                       userId: ctx.user._id,
    //                       email: ctx.user.email,
    //                       name: ctx.user.name,
    //                     },
    //                     reason: `All payments verified for entry ${entry.entryNumber}`,
    //                     paymentReference: payment.referenceNumber,
    //                     isDoublesEntry: playerIds.length > 1
    //                   }
    //                 });
    //               } catch (jerseyLogError) {
    //                 console.error("Failed to create jersey status log:", jerseyLogError);
    //               }

    //               const populatedJersey = await jerseyModel.findById(jersey._id)
    //                 .populate("player")
    //                 .populate("tournament")
    //                 .populate("statuses")

    //               if (populatedJersey) {
    //                 pubsub.publish("JERSEY_CHANGED", {
    //                   jerseyChanged: {
    //                     type: "UPDATE",
    //                     jersey: populatedJersey
    //                   }
    //                 })
    //               }
    //             }
    //           }
    //         } else {
    //           console.log(`  ℹ️ Entry ${entry.entryNumber} not fully verified yet:`);
    //           if (!allPaymentsVerified) console.log(`     - Not all payments are verified (${unverifiedPaymentCount} unverified)`);
    //           if (!isEntryFullyPaid) console.log(`     - Not fully paid (₱${remainingBalance} remaining) - Net paid: ₱${netPaidAmount}`);
    //         }
    //         // ====================================================================

    //         // Log entry status update with detailed financial information
    //         try {
    //           const Log = logsModel;

    //           const player1Name = `${entry.player1Entry.firstName} ${entry.player1Entry.lastName}`;
    //           const player2Name = entry.player2Entry
    //             ? `${entry.player2Entry.firstName} ${entry.player2Entry.lastName}`
    //             : null;

    //           const eventTypeDisplay = entry.event.type === "SINGLES" ? "Singles" : "Doubles";
    //           const entryPreviousStatus = entry.statuses[entry.statuses.length - 2]?.status || "PENDING";

    //           await Log.create({
    //             user: ctx.user._id,
    //             action: `Updated ${eventTypeDisplay} entry ${entry.entryNumber} status to ${finalEntryStatus} via payment verification`,
    //             metadata: {
    //               entryNumber: entry.entryNumber,
    //               tournamentName: entry.event.tournament.name,
    //               eventName: entry.event.name,
    //               eventType: entry.event.type,
    //               player1: player1Name,
    //               player2: player2Name,
    //               previousStatus: entryPreviousStatus,
    //               newStatus: finalEntryStatus,
    //               paymentReference: payment.referenceNumber,
    //               paymentAmount: amountPaid,
    //               isFullyPaid: isFullyPaid,
    //               allPaymentsVerified: allPaymentsVerified,
    //               isEntryFullyPaid: isEntryFullyPaid,
    //               hasOverpayment: hasOverpayment,
    //               overpaymentAmount: overpaymentAmount,
    //               remainingBalance: remainingBalance,
    //               totalVerifiedPaid: totalVerifiedPaid,
    //               totalRefunds: totalRefunds,
    //               netPaidAmount: netPaidAmount,
    //               entryTotalFee: entryTotalFee,
    //               hasExcessPayment: hasExcessPayment,
    //               excessAmount: excessAmount,
    //               verifiedPaymentCount: verifiedPaymentCount,
    //               unverifiedPaymentCount: unverifiedPaymentCount,
    //               totalPayments: allPaymentsForEntry.length,
    //               updatedBy: {
    //                 userId: ctx.user._id,
    //                 email: ctx.user.email,
    //                 name: ctx.user.name,
    //               },
    //               notes: `${isEntryFullyPaid ? 'Entry fully paid and verified' : 'Payment verified but entry still has balance of ₱' + remainingBalance.toFixed(2)} (Net paid: ₱${netPaidAmount.toFixed(2)})`
    //             }
    //           });
    //         } catch (entryLogError) {
    //           console.error(`Failed to create log entry for entry ${entry.entryNumber}:`, entryLogError);
    //         }

    //         // ============= CRITICAL: Save the entry after ALL status updates =============
    //         await entry.save();
    //         // ============================================================================

    //         // Send email notification
    //         await transporter.sendMail({
    //           from: `"${entry?.event?.tournament?.name}" <${process.env.SMTP_USER}>`,
    //           to: [
    //             entry.player1Entry.email,
    //             entry.player2Entry?.email,
    //           ]
    //             .filter(Boolean)
    //             .join(", "),
    //           cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
    //           subject: `Entry ${isEntryFullyPaid ? 'Verified 🥳' : 'Payment Verified'} | ${entry?.event?.tournament?.name}`,
    //           html: await render(
    //             createElement(VerifiedEmail, {
    //               entry: entry,
    //               event: entry.event,
    //               tournament: entry.event.tournament,
    //               entryEventAmountDetails:
    //                 await entryResolvers.Query.entryEventAmountDetails(
    //                   _,
    //                   {
    //                     referenceNumber: `${entry.entryNumber}_${entry.entryKey}`,
    //                   },
    //                   ctx
    //                 ),
    //             })
    //           ),
    //         })

    //         // Calculate fields for frontend
    //         const lastTransaction = entry.transactions?.[entry.transactions.length - 1];
    //         const finalPendingAmount = lastTransaction?.pendingAmount ?? 0;
    //         const hasOverpaymentFinal = finalPendingAmount < 0;
    //         const totalExcessFinal = hasOverpaymentFinal ? Math.abs(finalPendingAmount) : 0;

    //         const totalPaid = entry.transactions
    //           ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT && t.amountChanged > 0)
    //           .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0;

    //         const totalRefundAmount = entry.transactions
    //           ?.filter(t => t.transactionType === TransactionType.REFUND_PAYMENT)
    //           .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

    //         const hasRefunds = totalRefundAmount > 0;

    //         // Use the calculated final status
    //         console.log(`Entry ${entry.entryNumber} final status: ${finalEntryStatus}`);

    //         pubsub.publish("ENTRY_CHANGED", {
    //           entryChanged: {
    //             type: finalEntryStatus === EntryStatus.VERIFIED ? "VERIFIED" : "PARTIALLY_PAID",
    //             entry: {
    //               _id: entry._id,
    //               dateUpdated: new Date(),
    //               entryNumber: entry.entryNumber,
    //               entryKey: entry.entryKey,
    //               playerList: {
    //                 player1Name:
    //                   entry.player1Entry.firstName +
    //                   " " +
    //                   entry.player1Entry.lastName,
    //                 player2Name: entry.player2Entry
    //                   ? entry.player2Entry.firstName +
    //                   " " +
    //                   entry.player2Entry.lastName
    //                   : null,
    //               },
    //               eventName: entry.event.name,
    //               tournamentName: entry.event.tournament.name,
    //               club: entry.club,
    //               isInSoftware: entry.isInSoftware,
    //               isEarlyBird: entry.isEarlyBird,
    //               currentStatus: finalEntryStatus,
    //               hasOverpayment: hasOverpaymentFinal,
    //               totalExcess: totalExcessFinal,
    //               pendingAmount: finalPendingAmount,
    //               latestPaymentAmount: amountPaid,
    //               totalRefundAmount: totalRefundAmount,
    //               hasRefunds: hasRefunds,
    //               totalPaid: totalPaid,
    //             },
    //           },
    //         })
    //       })
    //     )

    //     return {
    //       ok: true,
    //       message: "Payment verified successfully",
    //     }
    //   } catch (error) {
    //     try {
    //       const Log = logsModel;

    //       await Log.create({
    //         user: ctx.user?._id || null,
    //         action: `Payment verification failed for payment ID: ${args._id}`,
    //         metadata: {
    //           paymentId: args._id,
    //           error: error instanceof Error ? error.message : String(error),
    //           errorStack: error instanceof Error ? error.stack : undefined,
    //           timestamp: new Date(),
    //           verifiedBy: ctx.user ? {
    //             userId: ctx.user._id,
    //             email: ctx.user.email,
    //             name: ctx.user.name,
    //           } : null,
    //           notes: "Payment verification process failed"
    //         }
    //       });
    //     } catch (logError) {
    //       console.error("Failed to create error log entry:", logError);
    //     }

    //     throw error
    //   }
    // }),


    // Kani kay sa rejected payment if mag pay balik ma payhment_verified 
    // verifyPayment: compose(
    //   validateAuth({
    //     allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
    //   })
    // )(async (_: any, args: { _id: string }, ctx: IContext) => {
    //   try {
    //     if (!ctx.user)
    //       throw new GraphQLError("Unauthorized", {
    //         extensions: { code: "UNAUTHORIZED" },
    //       })

    //     const payment = await Payment.findById(args._id).populate(
    //       "entryList.entry"
    //     )

    //     if (!payment)
    //       throw new GraphQLError("Payment not found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })

    //     const currentStatus = payment.statuses[payment.statuses.length - 1]?.status
    //     if (currentStatus === PaymentStatus.VERIFIED) {
    //       throw new GraphQLError("Payment is already verified", {
    //         extensions: { code: "INVALID_OPERATION" },
    //       })
    //     }

    //     // Store previous status for logging
    //     const previousStatus = currentStatus || "PENDING"

    //     payment.statuses.push({
    //       status: PaymentStatus.VERIFIED,
    //       date: new Date(),
    //       by: ctx.user,
    //     })

    //     await payment.save()

    //     // Log payment verification
    //     try {
    //       const Log = logsModel;
    //       const entryNumbers = payment.entryList.map(e => e.entry.entryNumber).join(", ");

    //       await Log.create({
    //         user: ctx.user._id,
    //         action: `Verified payment ${payment.referenceNumber} for entries: ${entryNumbers}`,
    //         metadata: {
    //           paymentId: payment._id,
    //           paymentReferenceNumber: payment.referenceNumber,
    //           payerName: payment.payerName,
    //           amount: payment.amount,
    //           paymentMethod: payment.method,
    //           paymentDate: payment.paymentDate,
    //           previousStatus: previousStatus,
    //           newStatus: PaymentStatus.VERIFIED,
    //           verifiedBy: {
    //             userId: ctx.user._id,
    //             email: ctx.user.email,
    //             name: ctx.user.name,
    //           },
    //           verifiedEntries: payment.entryList.map(e => ({
    //             entryNumber: e.entry.entryNumber,
    //             isFullyPaid: e.isFullyPaid
    //           })),
    //         }
    //       });
    //     } catch (logError) {
    //       console.error("Failed to create log entry for payment verification:", logError);
    //     }

    //     const entryIds = payment.entryList.map((e) => e.entry._id)
    //     const existingEntries = await Entry.find({
    //       _id: { $in: entryIds },
    //     }).populate([
    //       {
    //         path: "event",
    //         populate: { path: "tournament" },
    //       },
    //     ])

    //     pubsub.publish(SUB_TRIGGER, {
    //       paymentChanged: {
    //         type: "UPDATE",
    //         payment: {
    //           _id: payment._id,
    //           payerName: payment.payerName,
    //           referenceNumber: payment.referenceNumber,
    //           amount: payment.amount,
    //           method: payment.method,
    //           paymentDate: payment.paymentDate,
    //           currentStatus: PaymentStatus.VERIFIED,
    //           entries: existingEntries
    //             .map((entry) => entry.entryNumber)
    //             .join(", "),
    //         },
    //       },
    //     })

    //     const fullyPaidEntryIds = payment.entryList
    //       .filter((e) => e.isFullyPaid)
    //       .map((e) => e.entry._id.toString())

    //     const entriesWithPaymentAmount = await Promise.all(
    //       existingEntries.map(async (entry) => {
    //         const paymentTransaction = entry.transactions?.find(
    //           t => t.transactionId === payment._id.toString() &&
    //             t.transactionType === TransactionType.BALANCE_PAYMENT
    //         )

    //         return {
    //           entry,
    //           amountPaid: paymentTransaction?.amountChanged || 0,
    //           isFullyPaid: fullyPaidEntryIds.includes(entry._id.toString()),
    //           currentPendingAmount: paymentTransaction?.pendingAmount || 0
    //         }
    //       })
    //     )

    //     await Promise.all(
    //       entriesWithPaymentAmount.map(async ({ entry, amountPaid, isFullyPaid, currentPendingAmount }) => {
    //         // Get the payment transaction
    //         const paymentTransaction = entry.transactions?.find(
    //           t => t.transactionId === payment._id.toString() &&
    //             t.transactionType === TransactionType.BALANCE_PAYMENT
    //         );

    //         const pendingAmount = paymentTransaction?.pendingAmount ?? 0;
    //         const hasOverpayment = pendingAmount < 0;
    //         const overpaymentAmount = hasOverpayment ? Math.abs(pendingAmount) : 0;

    //         // ============= CHECK ALL PAYMENTS FOR THIS ENTRY =============
    //         // Find ALL payments for this entry
    //         const allPaymentsForEntry = await Payment.find({
    //           "entryList.entry": entry._id
    //         });

    //         console.log(`Entry ${entry.entryNumber} has ${allPaymentsForEntry.length} total payments`);

    //         // Check the verification status of each payment
    //         let verifiedPaymentCount = 0;
    //         let unverifiedPaymentCount = 0;
    //         let verifiedPayments: any[] = [];

    //         for (const p of allPaymentsForEntry) {
    //           const latestPaymentStatus = p.statuses[p.statuses.length - 1]?.status;
    //           const isThisPaymentVerified = latestPaymentStatus === PaymentStatus.VERIFIED;

    //           if (isThisPaymentVerified) {
    //             verifiedPaymentCount++;
    //             verifiedPayments.push(p);
    //           } else {
    //             unverifiedPaymentCount++;
    //           }

    //           console.log(`  Payment ${p.referenceNumber}: status = ${latestPaymentStatus}`);
    //         }

    //         const isThisPaymentVerified = payment.statuses.some(s => s.status === PaymentStatus.VERIFIED);
    //         // Mao ning before sa naay rejected somethign 
    //         // const allPaymentsVerified = allPaymentsForEntry.length > 0 && unverifiedPaymentCount === 0;
    //         const relevantPayments = allPaymentsForEntry.filter(p => {
    //           const latestStatus = p.statuses[p.statuses.length - 1]?.status;
    //           return latestStatus !== PaymentStatus.REJECTED;
    //         });

    //         const allRelevantPaymentsVerified =
    //           relevantPayments.length > 0 &&
    //           relevantPayments.every(p =>
    //             p.statuses[p.statuses.length - 1]?.status === PaymentStatus.VERIFIED
    //           );


    //         console.log(`Entry ${entry.entryNumber}:`);
    //         console.log(`  - Total payments: ${allPaymentsForEntry.length}`);
    //         console.log(`  - Verified payments: ${verifiedPaymentCount}`);
    //         console.log(`  - Unverified payments: ${unverifiedPaymentCount}`);
    //         console.log(`  - All payments verified: ${allRelevantPaymentsVerified}`);

    //         // ============= GET ENTRY FEE FROM INITIAL_FEE TRANSACTION =============
    //         const initialFeeTransaction = entry.transactions?.find(
    //           t => t.transactionType === TransactionType.INITIAL_FEE
    //         );
    //         const entryFee = initialFeeTransaction?.pendingAmount || 0;

    //         // ============= CALCULATE TOTAL PAID FROM VERIFIED PAYMENTS =============
    //         const totalVerifiedPaid = verifiedPayments.reduce((sum, p) => sum + p.amount, 0);

    //         // ============= FIXED: ONLY COUNT REFUNDS FROM VERIFIED PAYMENTS =============
    //         // Get all REFUND_PAYMENT transactions
    //         const refundTransactions = entry.transactions
    //           ?.filter(t => t.transactionType === TransactionType.REFUND_PAYMENT) || [];

    //         let totalRefundsFromVerifiedPayments = 0;

    //         for (const refundTx of refundTransactions) {
    //           // Find the payment that this refund is associated with
    //           const refundedPayment = await Payment.findById(refundTx.transactionId);

    //           if (refundedPayment) {
    //             const paymentStatus = refundedPayment.statuses[refundedPayment.statuses.length - 1]?.status;

    //             // Check if the original payment was VERIFIED
    //             // Also check if this refund transaction has a special flag for rejected payments
    //             // We can use the amountChanged to determine: refunds from rejected payments are -amount
    //             // while refunds from verified payments are also -amount, but we need to check the payment status
    //             if (paymentStatus === PaymentStatus.VERIFIED) {
    //               totalRefundsFromVerifiedPayments += Math.abs(refundTx.amountChanged);
    //               console.log(`  ✅ Refund of ₱${Math.abs(refundTx.amountChanged)} from VERIFIED payment ${refundedPayment.referenceNumber} counts toward refunds`);
    //             } else {
    //               console.log(`  ❌ Refund of ₱${Math.abs(refundTx.amountChanged)} from REJECTED payment ${refundedPayment.referenceNumber} does NOT count toward refunds`);
    //             }
    //           } else {
    //             // If we can't find the payment, check if this refund has a positive pendingAmount
    //             // Refunds from rejected payments usually have pendingAmount > 0
    //             // Refunds from verified payments usually have pendingAmount = 0 or negative
    //             if (refundTx.pendingAmount > 0) {
    //               console.log(`  ⚠️ Refund of ₱${Math.abs(refundTx.amountChanged)} from unknown payment with pendingAmount > 0 - treating as from REJECTED payment`);
    //             } else {
    //               totalRefundsFromVerifiedPayments += Math.abs(refundTx.amountChanged);
    //               console.log(`  ⚠️ Refund of ₱${Math.abs(refundTx.amountChanged)} from unknown payment with pendingAmount <= 0 - counting as from VERIFIED payment`);
    //             }
    //           }
    //         }

    //         // ============= SIMPLER APPROACH: Use the pendingAmount from the last transaction =============
    //         // The pending amount in the last transaction already reflects the correct balance
    //         // after all payments and refunds. We can use this to determine if the entry is fully paid.
    //         const lastTransaction = entry.transactions?.[entry.transactions.length - 1];
    //         const lastPendingAmount = lastTransaction?.pendingAmount ?? 0;

    //         // An entry is fully paid if the last pending amount is <= 0
    //         // (0 means exactly paid, negative means overpaid)
    //         const isEntryFullyPaid = lastPendingAmount <= 0;

    //         // Calculate net paid amount from transactions
    //         const allBalancePayments = entry.transactions
    //           ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT && t.amountChanged > 0)
    //           .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0;

    //         const allRefunds = entry.transactions
    //           ?.filter(t => t.transactionType === TransactionType.REFUND_PAYMENT)
    //           .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

    //         const netPaidAmount = allBalancePayments - allRefunds;

    //         // For display, we want to show the remaining balance (positive means still owe money)
    //         const remainingBalance = Math.max(0, entryFee - netPaidAmount);
    //         const hasExcessPayment = lastPendingAmount < 0;
    //         const excessAmount = hasExcessPayment ? Math.abs(lastPendingAmount) : 0;

    //         console.log(`Entry ${entry.entryNumber} financials (simplified):`);
    //         console.log(`  - Entry fee: ₱${entryFee}`);
    //         console.log(`  - Total balance payments: ₱${allBalancePayments}`);
    //         console.log(`  - Total refunds: ₱${allRefunds}`);
    //         console.log(`  - Net paid amount: ₱${netPaidAmount}`);
    //         console.log(`  - Last pending amount: ₱${lastPendingAmount}`);
    //         console.log(`  - Is fully paid: ${isEntryFullyPaid}`);
    //         console.log(`  - Remaining balance: ₱${remainingBalance}`);
    //         // ====================================================================

    //         // ============= DETERMINE THE CORRECT STATUS =============
    //         let finalEntryStatus: EntryStatus;

    //         if (allRelevantPaymentsVerified) {
    //           if (isEntryFullyPaid) {
    //             // All payments verified AND entry is fully paid
    //             finalEntryStatus = EntryStatus.VERIFIED;
    //             console.log(`  ✓ Entry is fully paid! Setting status to VERIFIED`);
    //           } else {
    //             // All payments verified but entry is not fully paid
    //             finalEntryStatus = EntryStatus.PAYMENT_VERIFIED;
    //             console.log(`  ⚠️ Entry has all payments verified but net paid (₱${netPaidAmount}) < entry fee (₱${entryFee})`);
    //           }
    //         } else {
    //           // Not all payments are verified yet
    //           finalEntryStatus = EntryStatus.PAYMENT_VERIFIED;
    //           console.log(`  ℹ️ Not all payments are verified (${unverifiedPaymentCount} unverified)`);
    //         }
    //         // =========================================================

    //         // Check if we already added PAYMENT_VERIFIED for this specific payment
    //         const hasPaymentVerifiedForThisPayment = payment.referenceNumber
    //           ? entry.statuses.some(s =>
    //             s.status === EntryStatus.PAYMENT_VERIFIED &&
    //             s.reason?.includes(payment.referenceNumber as string)
    //           )
    //           : entry.statuses.some(s =>
    //             s.status === EntryStatus.PAYMENT_VERIFIED &&
    //             s.reason?.includes(payment._id.toString())
    //           );

    //         // Only add PAYMENT_VERIFIED if it doesn't exist for this payment
    //         if (isThisPaymentVerified && !hasPaymentVerifiedForThisPayment) {
    //           entry.statuses.push({
    //             status: EntryStatus.PAYMENT_VERIFIED,
    //             date: new Date(),
    //             by: ctx.user,
    //             reason: `Payment Reference No.: ${payment.referenceNumber || payment._id.toString()}`,
    //           });
    //           console.log(`  ✓ Added PAYMENT_VERIFIED status for payment ${payment.referenceNumber}`);
    //         }

    //         // Always check if the entry is fully paid and add VERIFIED if needed
    //         if (allRelevantPaymentsVerified && isEntryFullyPaid) {
    //           // Check if VERIFIED status already exists
    //           const hasVerified = entry.statuses.some(s => s.status === EntryStatus.VERIFIED);

    //           if (!hasVerified) {
    //             entry.statuses.push({
    //               status: EntryStatus.VERIFIED,
    //               date: new Date(),
    //               by: ctx.user,
    //               reason: `All payments verified and entry fully paid. Total paid: ₱${allBalancePayments.toFixed(2)}, Refunds: ₱${allRefunds.toFixed(2)}`,
    //             });
    //             console.log(`  ✓ Added VERIFIED status for entry ${entry.entryNumber}`);

    //             // Update jerseys to PAID only when entry is fully verified
    //             const playerIds = [
    //               entry.connectedPlayer1,
    //               entry.connectedPlayer2
    //             ].filter(Boolean)

    //             if (playerIds.length > 0) {
    //               const jerseys = await jerseyModel.find({
    //                 player: { $in: playerIds },
    //                 tournament: entry.event.tournament._id
    //               }).populate("player")

    //               for (const jersey of jerseys) {
    //                 jersey.statuses.push({
    //                   status: JerseyStatus.PAID,
    //                   dateUpdated: new Date(),
    //                 })
    //                 await jersey.save()

    //                 // Log jersey status update
    //                 try {
    //                   const Log = logsModel;
    //                   await Log.create({
    //                     user: ctx.user._id,
    //                     action: `Updated jersey status to PAID for player ${jersey.player?.firstName || ''} ${jersey.player?.lastName || ''} in entry ${entry.entryNumber}`,
    //                     metadata: {
    //                       entryNumber: entry.entryNumber,
    //                       jerseyId: jersey._id,
    //                       playerId: jersey.player?._id,
    //                       playerName: `${jersey.player?.firstName || ''} ${jersey.player?.lastName || ''}`.trim(),
    //                       jerseySize: jersey.size,
    //                       previousJerseyStatus: jersey.statuses[jersey.statuses.length - 2]?.status || "PENDING",
    //                       newJerseyStatus: JerseyStatus.PAID,
    //                       updatedBy: {
    //                         userId: ctx.user._id,
    //                         email: ctx.user.email,
    //                         name: ctx.user.name,
    //                       },
    //                       reason: `All payments verified for entry ${entry.entryNumber}`,
    //                       paymentReference: payment.referenceNumber,
    //                       isDoublesEntry: playerIds.length > 1
    //                     }
    //                   });
    //                 } catch (jerseyLogError) {
    //                   console.error("Failed to create jersey status log:", jerseyLogError);
    //                 }

    //                 const populatedJersey = await jerseyModel.findById(jersey._id)
    //                   .populate("player")
    //                   .populate("tournament")
    //                   .populate("statuses")

    //                 if (populatedJersey) {
    //                   pubsub.publish("JERSEY_CHANGED", {
    //                     jerseyChanged: {
    //                       type: "UPDATE",
    //                       jersey: populatedJersey
    //                     }
    //                   })
    //                 }
    //               }
    //             }
    //           }
    //         } else {
    //           console.log(`  ℹ️ Entry ${entry.entryNumber} not fully verified yet:`);
    //           if (!allRelevantPaymentsVerified) console.log(`     - Not all payments are verified (${unverifiedPaymentCount} unverified)`);
    //           if (!isEntryFullyPaid) console.log(`     - Net paid (₱${netPaidAmount}) < entry fee (₱${entryFee}) - remaining: ₱${remainingBalance}`);
    //         }

    //         // Log entry status update
    //         try {
    //           const Log = logsModel;

    //           const player1Name = `${entry.player1Entry.firstName} ${entry.player1Entry.lastName}`;
    //           const player2Name = entry.player2Entry
    //             ? `${entry.player2Entry.firstName} ${entry.player2Entry.lastName}`
    //             : null;

    //           const eventTypeDisplay = entry.event.type === "SINGLES" ? "Singles" : "Doubles";
    //           const entryPreviousStatus = entry.statuses[entry.statuses.length - 2]?.status || "PENDING";

    //           await Log.create({
    //             user: ctx.user._id,
    //             action: `Updated ${eventTypeDisplay} entry ${entry.entryNumber} status to ${finalEntryStatus} via payment verification`,
    //             metadata: {
    //               entryNumber: entry.entryNumber,
    //               tournamentName: entry.event.tournament.name,
    //               eventName: entry.event.name,
    //               eventType: entry.event.type,
    //               player1: player1Name,
    //               player2: player2Name,
    //               previousStatus: entryPreviousStatus,
    //               newStatus: finalEntryStatus,
    //               paymentReference: payment.referenceNumber,
    //               paymentAmount: amountPaid,
    //               isFullyPaid: isFullyPaid,
    //               allPaymentsVerified: allRelevantPaymentsVerified,
    //               isEntryFullyPaid: isEntryFullyPaid,
    //               hasOverpayment: hasOverpayment,
    //               overpaymentAmount: overpaymentAmount,
    //               remainingBalance: remainingBalance,
    //               totalBalancePayments: allBalancePayments,
    //               totalRefunds: allRefunds,
    //               netPaidAmount: netPaidAmount,
    //               entryTotalFee: entryFee,
    //               hasExcessPayment: hasExcessPayment,
    //               excessAmount: excessAmount,
    //               verifiedPaymentCount: verifiedPaymentCount,
    //               unverifiedPaymentCount: unverifiedPaymentCount,
    //               totalPayments: allPaymentsForEntry.length,
    //               updatedBy: {
    //                 userId: ctx.user._id,
    //                 email: ctx.user.email,
    //                 name: ctx.user.name,
    //               },
    //               notes: `${isEntryFullyPaid ? 'Entry fully paid and verified' : 'Payment verified but entry still has balance of ₱' + remainingBalance.toFixed(2)} (Net paid: ₱${netPaidAmount.toFixed(2)})`
    //             }
    //           });
    //         } catch (entryLogError) {
    //           console.error(`Failed to create log entry for entry ${entry.entryNumber}:`, entryLogError);
    //         }

    //         // Save the entry after ALL status updates
    //         await entry.save();

    //         // Send email notification
    //         await transporter.sendMail({
    //           from: `"${entry?.event?.tournament?.name}" <${process.env.SMTP_USER}>`,
    //           to: [
    //             entry.player1Entry.email,
    //             entry.player2Entry?.email,
    //           ]
    //             .filter(Boolean)
    //             .join(", "),
    //           cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
    //           subject: `Entry ${isEntryFullyPaid ? 'Verified 🥳' : 'Payment Verified'} | ${entry?.event?.tournament?.name}`,
    //           html: await render(
    //             createElement(VerifiedEmail, {
    //               entry: entry,
    //               event: entry.event,
    //               tournament: entry.event.tournament,
    //               entryEventAmountDetails:
    //                 await entryResolvers.Query.entryEventAmountDetails(
    //                   _,
    //                   {
    //                     referenceNumber: `${entry.entryNumber}_${entry.entryKey}`,
    //                   },
    //                   ctx
    //                 ),
    //             })
    //           ),
    //         })

    //         const finalPendingAmount = lastTransaction?.pendingAmount ?? 0;
    //         const hasOverpaymentFinal = finalPendingAmount < 0;
    //         const totalExcessFinal = hasOverpaymentFinal ? Math.abs(finalPendingAmount) : 0;

    //         const totalPaid = entry.transactions
    //           ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT && t.amountChanged > 0)
    //           .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0;

    //         const totalRefundAmount = entry.transactions
    //           ?.filter(t => t.transactionType === TransactionType.REFUND_PAYMENT)
    //           .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

    //         const hasRefunds = totalRefundAmount > 0;

    //         console.log(`Entry ${entry.entryNumber} final status: ${finalEntryStatus}`);

    //         pubsub.publish("ENTRY_CHANGED", {
    //           entryChanged: {
    //             type: finalEntryStatus === EntryStatus.VERIFIED ? "VERIFIED" : "PARTIALLY_PAID",
    //             entry: {
    //               _id: entry._id,
    //               dateUpdated: new Date(),
    //               entryNumber: entry.entryNumber,
    //               entryKey: entry.entryKey,
    //               playerList: {
    //                 player1Name:
    //                   entry.player1Entry.firstName +
    //                   " " +
    //                   entry.player1Entry.lastName,
    //                 player2Name: entry.player2Entry
    //                   ? entry.player2Entry.firstName +
    //                   " " +
    //                   entry.player2Entry.lastName
    //                   : null,
    //               },
    //               eventName: entry.event.name,
    //               tournamentName: entry.event.tournament.name,
    //               club: entry.club,
    //               isInSoftware: entry.isInSoftware,
    //               isEarlyBird: entry.isEarlyBird,
    //               currentStatus: finalEntryStatus,
    //               hasOverpayment: hasOverpaymentFinal,
    //               totalExcess: totalExcessFinal,
    //               pendingAmount: finalPendingAmount,
    //               latestPaymentAmount: amountPaid,
    //               totalRefundAmount: totalRefundAmount,
    //               hasRefunds: hasRefunds,
    //               totalPaid: totalPaid,
    //             },
    //           },
    //         })
    //       })
    //     )

    //     return {
    //       ok: true,
    //       message: "Payment verified successfully",
    //     }
    //   } catch (error) {
    //     try {
    //       const Log = logsModel;
    //       await Log.create({
    //         user: ctx.user?._id || null,
    //         action: `Payment verification failed for payment ID: ${args._id}`,
    //         metadata: {
    //           paymentId: args._id,
    //           error: error instanceof Error ? error.message : String(error),
    //           timestamp: new Date(),
    //         }
    //       });
    //     } catch (logError) {
    //       console.error("Failed to create error log entry:", logError);
    //     }
    //     throw error;
    //   }
    // }),

    // Merged ang duha MALI
    // verifyPayment: compose(
    //   validateAuth({
    //     allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
    //   })
    // )(async (_: any, args: { _id: string }, ctx: IContext) => {
    //   try {
    //     if (!ctx.user)
    //       throw new GraphQLError("Unauthorized", {
    //         extensions: { code: "UNAUTHORIZED" },
    //       });

    //     const payment = await Payment.findById(args._id).populate(
    //       "entryList.entry"
    //     );

    //     if (!payment)
    //       throw new GraphQLError("Payment not found", {
    //         extensions: { code: "NOT_FOUND" },
    //       });

    //     const currentStatus = payment.statuses[payment.statuses.length - 1]?.status;
    //     if (currentStatus === PaymentStatus.VERIFIED) {
    //       throw new GraphQLError("Payment is already verified", {
    //         extensions: { code: "INVALID_OPERATION" },
    //       });
    //     }

    //     // Store previous status for logging
    //     const previousStatus = currentStatus || "PENDING";

    //     payment.statuses.push({
    //       status: PaymentStatus.VERIFIED,
    //       date: new Date(),
    //       by: ctx.user,
    //     });

    //     await payment.save();

    //     // Log payment verification
    //     try {
    //       const Log = logsModel;
    //       const entryNumbers = payment.entryList.map(e => e.entry.entryNumber).join(", ");

    //       await Log.create({
    //         user: ctx.user._id,
    //         action: `Verified payment ${payment.referenceNumber} for entries: ${entryNumbers}`,
    //         metadata: {
    //           paymentId: payment._id,
    //           paymentReferenceNumber: payment.referenceNumber,
    //           payerName: payment.payerName,
    //           amount: payment.amount,
    //           paymentMethod: payment.method,
    //           paymentDate: payment.paymentDate,
    //           previousStatus: previousStatus,
    //           newStatus: PaymentStatus.VERIFIED,
    //           verifiedBy: {
    //             userId: ctx.user._id,
    //             email: ctx.user.email,
    //             name: ctx.user.name,
    //           },
    //           verifiedEntries: payment.entryList.map(e => ({
    //             entryNumber: e.entry.entryNumber,
    //             isFullyPaid: e.isFullyPaid
    //           })),
    //           totalEntries: payment.entryList.length,
    //           fullyPaidEntries: payment.entryList.filter(e => e.isFullyPaid).length,
    //           partiallyPaidEntries: payment.entryList.filter(e => !e.isFullyPaid).length,
    //           notes: `Payment verified for ${payment.entryList.length} entries`
    //         }
    //       });

    //       console.log(`✓ Log created for payment verification ${payment.referenceNumber} by ${ctx.user.email}`);
    //     } catch (logError) {
    //       console.error("Failed to create log entry for payment verification:", logError);
    //     }

    //     const entryIds = payment.entryList.map((e) => e.entry._id);
    //     const existingEntries = await Entry.find({
    //       _id: { $in: entryIds },
    //     }).populate([
    //       {
    //         path: "event",
    //         populate: { path: "tournament" },
    //       },
    //     ]);

    //     pubsub.publish(SUB_TRIGGER, {
    //       paymentChanged: {
    //         type: "UPDATE",
    //         payment: {
    //           _id: payment._id,
    //           payerName: payment.payerName,
    //           referenceNumber: payment.referenceNumber,
    //           amount: payment.amount,
    //           method: payment.method,
    //           paymentDate: payment.paymentDate,
    //           currentStatus: PaymentStatus.VERIFIED,
    //           entries: existingEntries
    //             .map((entry) => entry.entryNumber)
    //             .join(", "),
    //         },
    //       },
    //     });

    //     const fullyPaidEntryIds = payment.entryList
    //       .filter((e) => e.isFullyPaid)
    //       .map((e) => e.entry._id.toString());

    //     const entriesWithPaymentAmount = await Promise.all(
    //       existingEntries.map(async (entry) => {
    //         const paymentTransaction = entry.transactions?.find(
    //           t => t.transactionId === payment._id.toString() &&
    //             t.transactionType === TransactionType.BALANCE_PAYMENT
    //         );

    //         return {
    //           entry,
    //           amountPaid: paymentTransaction?.amountChanged || 0,
    //           isFullyPaid: fullyPaidEntryIds.includes(entry._id.toString()),
    //           currentPendingAmount: paymentTransaction?.pendingAmount || 0
    //         };
    //       })
    //     );

    //     await Promise.all(
    //       entriesWithPaymentAmount.map(async ({ entry, amountPaid, isFullyPaid, currentPendingAmount }) => {
    //         // Get the payment transaction
    //         const paymentTransaction = entry.transactions?.find(
    //           t => t.transactionId === payment._id.toString() &&
    //             t.transactionType === TransactionType.BALANCE_PAYMENT
    //         );

    //         const pendingAmount = paymentTransaction?.pendingAmount ?? 0;
    //         const hasOverpayment = pendingAmount < 0;
    //         const overpaymentAmount = hasOverpayment ? Math.abs(pendingAmount) : 0;

    //         // ============= CHECK ALL PAYMENTS FOR THIS ENTRY =============
    //         // Find ALL payments for this entry (not just the current one)
    //         const allPaymentsForEntry = await Payment.find({
    //           "entryList.entry": entry._id
    //         });

    //         console.log(`Entry ${entry.entryNumber} has ${allPaymentsForEntry.length} total payments`);

    //         // Check the verification status of each payment, excluding REJECTED payments
    //         let verifiedPaymentCount = 0;
    //         let unverifiedPaymentCount = 0;
    //         let rejectedPaymentCount = 0;
    //         let verifiedPayments: any[] = [];

    //         for (const p of allPaymentsForEntry) {
    //           // Get the latest status of each payment
    //           const latestPaymentStatus = p.statuses[p.statuses.length - 1]?.status;

    //           if (latestPaymentStatus === PaymentStatus.REJECTED) {
    //             rejectedPaymentCount++;
    //             console.log(`  Payment ${p.referenceNumber}: status = REJECTED (excluding from verification check)`);
    //             continue; // Skip rejected payments from verification check
    //           }

    //           const isThisPaymentVerified = latestPaymentStatus === PaymentStatus.VERIFIED;

    //           if (isThisPaymentVerified) {
    //             verifiedPaymentCount++;
    //             verifiedPayments.push(p);
    //           } else {
    //             unverifiedPaymentCount++;
    //           }

    //           console.log(`  Payment ${p.referenceNumber}: status = ${latestPaymentStatus}`);
    //         }

    //         // Filter out REJECTED payments for verification check
    //         const relevantPayments = allPaymentsForEntry.filter(p => {
    //           const latestStatus = p.statuses[p.statuses.length - 1]?.status;
    //           return latestStatus !== PaymentStatus.REJECTED;
    //         });

    //         const allRelevantPaymentsVerified =
    //           relevantPayments.length > 0 &&
    //           relevantPayments.every(p =>
    //             p.statuses[p.statuses.length - 1]?.status === PaymentStatus.VERIFIED
    //           );

    //         const isThisPaymentVerified = payment.statuses.some(s => s.status === PaymentStatus.VERIFIED);

    //         console.log(`Entry ${entry.entryNumber}:`);
    //         console.log(`  - Total payments: ${allPaymentsForEntry.length}`);
    //         console.log(`  - Verified payments: ${verifiedPaymentCount}`);
    //         console.log(`  - Unverified payments: ${unverifiedPaymentCount}`);
    //         console.log(`  - Rejected payments: ${rejectedPaymentCount}`);
    //         console.log(`  - All relevant payments verified: ${allRelevantPaymentsVerified}`);
    //         // =======================================================================

    //         // ============= GET ENTRY FEE FROM INITIAL_FEE TRANSACTION =============
    //         // Try to get fee from INITIAL_FEE transaction first (Code 2 approach)
    //         const initialFeeTransaction = entry.transactions?.find(
    //           t => t.transactionType === TransactionType.INITIAL_FEE
    //         );

    //         // Fallback to event calculation if no INITIAL_FEE transaction (Code 1 approach)
    //         let entryFee = initialFeeTransaction?.pendingAmount || 0;

    //         if (entryFee === 0) {
    //           // Calculate from event (Code 1 approach)
    //           const event = entry.event as any;
    //           const isEarlyBird = entry.isEarlyBird;
    //           const pricePerPlayer = isEarlyBird
    //             ? event?.earlyBirdPricePerPlayer || event?.pricePerPlayer
    //             : event?.pricePerPlayer;

    //           entryFee = event?.type === "DOUBLES"
    //             ? (pricePerPlayer * 2)
    //             : pricePerPlayer;
    //         }
    //         // =======================================================================

    //         // ============= CALCULATE TOTAL PAID FROM VERIFIED PAYMENTS =============
    //         // Include only verified payments (excluding rejected ones)
    //         const totalVerifiedPaid = verifiedPayments.reduce((sum, p) => sum + p.amount, 0);

    //         // ============= CALCULATE REFUNDS (only from VERIFIED payments) =============
    //         // Get all REFUND_PAYMENT transactions
    //         const refundTransactions = entry.transactions
    //           ?.filter(t => t.transactionType === TransactionType.REFUND_PAYMENT) || [];

    //         let totalRefundsFromVerifiedPayments = 0;

    //         for (const refundTx of refundTransactions) {
    //           // Find the payment that this refund is associated with
    //           const refundedPayment = await Payment.findById(refundTx.transactionId);

    //           if (refundedPayment) {
    //             const paymentStatus = refundedPayment.statuses[refundedPayment.statuses.length - 1]?.status;

    //             // Only count refunds from VERIFIED payments
    //             if (paymentStatus === PaymentStatus.VERIFIED) {
    //               totalRefundsFromVerifiedPayments += Math.abs(refundTx.amountChanged);
    //               console.log(`  ✅ Refund of ₱${Math.abs(refundTx.amountChanged)} from VERIFIED payment ${refundedPayment.referenceNumber} counts toward refunds`);
    //             } else {
    //               console.log(`  ❌ Refund of ₱${Math.abs(refundTx.amountChanged)} from ${paymentStatus} payment ${refundedPayment.referenceNumber} does NOT count toward refunds`);
    //             }
    //           } else {
    //             // If we can't find the payment, check pendingAmount as indicator
    //             // Refunds from rejected payments usually have pendingAmount > 0
    //             if (refundTx.pendingAmount > 0) {
    //               console.log(`  ⚠️ Refund of ₱${Math.abs(refundTx.amountChanged)} from unknown payment with pendingAmount > 0 - treating as from REJECTED payment`);
    //             } else {
    //               totalRefundsFromVerifiedPayments += Math.abs(refundTx.amountChanged);
    //               console.log(`  ⚠️ Refund of ₱${Math.abs(refundTx.amountChanged)} from unknown payment with pendingAmount <= 0 - counting as from VERIFIED payment`);
    //             }
    //           }
    //         }

    //         // Calculate total balance payments (all positive payments)
    //         const allBalancePayments = entry.transactions
    //           ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT && t.amountChanged > 0)
    //           .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0;

    //         // Calculate net paid amount (total payments minus refunds from verified payments)
    //         const netPaidAmount = allBalancePayments - totalRefundsFromVerifiedPayments;

    //         // Use last transaction's pending amount as the source of truth for payment status
    //         const lastTransaction = entry.transactions?.[entry.transactions.length - 1];
    //         const lastPendingAmount = lastTransaction?.pendingAmount ?? 0;

    //         // An entry is fully paid if the last pending amount is <= 0
    //         const isEntryFullyPaid = lastPendingAmount <= 0;
    //         const remainingBalance = Math.max(0, entryFee - netPaidAmount);
    //         const hasExcessPayment = lastPendingAmount < 0;
    //         const excessAmount = hasExcessPayment ? Math.abs(lastPendingAmount) : 0;

    //         console.log(`Entry ${entry.entryNumber} financials:`);
    //         console.log(`  - Entry fee: ₱${entryFee}`);
    //         console.log(`  - Total verified paid: ₱${totalVerifiedPaid}`);
    //         console.log(`  - Total refunds from verified: ₱${totalRefundsFromVerifiedPayments}`);
    //         console.log(`  - Net paid amount: ₱${netPaidAmount}`);
    //         console.log(`  - Last pending amount: ₱${lastPendingAmount}`);
    //         console.log(`  - Is fully paid: ${isEntryFullyPaid}`);
    //         console.log(`  - Remaining balance: ₱${remainingBalance}`);
    //         console.log(`  - Has excess payment: ${hasExcessPayment}`);
    //         console.log(`  - Excess amount: ₱${excessAmount}`);
    //         // ====================================================================

    //         // ============= DETERMINE AND ADD THE CORRECT STATUS =============
    //         // Determine the final status for the entry
    //         let finalEntryStatus: EntryStatus;

    //         if (allRelevantPaymentsVerified) {
    //           if (isEntryFullyPaid) {
    //             // All relevant payments (excluding rejected) are verified AND entry is fully paid
    //             finalEntryStatus = EntryStatus.VERIFIED;
    //           } else {
    //             // All relevant payments verified but entry is not fully paid
    //             // This happens when there are refunded/rejected payments that reduce the net amount
    //             finalEntryStatus = EntryStatus.PAYMENT_VERIFIED;
    //           }
    //         } else {
    //           // Not all relevant payments are verified yet
    //           finalEntryStatus = EntryStatus.PAYMENT_VERIFIED;
    //         }

    //         console.log(`Entry ${entry.entryNumber} final status: ${finalEntryStatus}`);

    //         // Check if we already added PAYMENT_VERIFIED for this specific payment
    //         const hasPaymentVerifiedForThisPayment = payment.referenceNumber
    //           ? entry.statuses.some(s =>
    //             s.status === EntryStatus.PAYMENT_VERIFIED &&
    //             s.reason?.includes(payment.referenceNumber as string)
    //           )
    //           : entry.statuses.some(s =>
    //             s.status === EntryStatus.PAYMENT_VERIFIED &&
    //             s.reason?.includes(payment._id.toString())
    //           );

    //         // Only add PAYMENT_VERIFIED if it doesn't exist for this payment
    //         if (isThisPaymentVerified && !hasPaymentVerifiedForThisPayment) {
    //           entry.statuses.push({
    //             status: EntryStatus.PAYMENT_VERIFIED,
    //             date: new Date(),
    //             by: ctx.user,
    //             reason: `Payment Reference No.: ${payment.referenceNumber || payment._id.toString()}`,
    //           });
    //           console.log(`  ✓ Added PAYMENT_VERIFIED status for payment ${payment.referenceNumber}`);
    //         }

    //         // IMPORTANT: Check if the entry is fully paid based on current financials
    //         // Only add VERIFIED if all relevant payments are verified AND entry is fully paid
    //         if (allRelevantPaymentsVerified && isEntryFullyPaid) {
    //           // Check if VERIFIED status already exists
    //           const hasVerified = entry.statuses.some(s => s.status === EntryStatus.VERIFIED);

    //           if (!hasVerified) {
    //             // Remove any existing VERIFIED status if we're adding a new one (optional)
    //             // This ensures the latest VERIFIED is at the end
    //             entry.statuses = entry.statuses.filter(s => s.status !== EntryStatus.VERIFIED);

    //             entry.statuses.push({
    //               status: EntryStatus.VERIFIED,
    //               date: new Date(),
    //               by: ctx.user,
    //               reason: `All payments verified and entry fully paid. Total paid: ₱${allBalancePayments.toFixed(2)}, Refunds: ₱${totalRefundsFromVerifiedPayments.toFixed(2)}`,
    //             });
    //             console.log(`  ✓ Added VERIFIED status for entry ${entry.entryNumber}`);

    //             // Update jerseys to PAID only when entry is fully verified
    //             const playerIds = [
    //               entry.connectedPlayer1,
    //               entry.connectedPlayer2
    //             ].filter(Boolean);

    //             if (playerIds.length > 0) {
    //               const jerseys = await jerseyModel.find({
    //                 player: { $in: playerIds },
    //                 tournament: entry.event.tournament._id
    //               }).populate("player");

    //               for (const jersey of jerseys) {
    //                 jersey.statuses.push({
    //                   status: JerseyStatus.PAID,
    //                   dateUpdated: new Date(),
    //                 });
    //                 await jersey.save();

    //                 // Log jersey status update
    //                 try {
    //                   const Log = logsModel;
    //                   await Log.create({
    //                     user: ctx.user._id,
    //                     action: `Updated jersey status to PAID for player ${jersey.player?.firstName || ''} ${jersey.player?.lastName || ''} in entry ${entry.entryNumber}`,
    //                     metadata: {
    //                       entryNumber: entry.entryNumber,
    //                       jerseyId: jersey._id,
    //                       playerId: jersey.player?._id,
    //                       playerName: `${jersey.player?.firstName || ''} ${jersey.player?.lastName || ''}`.trim(),
    //                       jerseySize: jersey.size,
    //                       previousJerseyStatus: jersey.statuses[jersey.statuses.length - 2]?.status || "PENDING",
    //                       newJerseyStatus: JerseyStatus.PAID,
    //                       updatedBy: {
    //                         userId: ctx.user._id,
    //                         email: ctx.user.email,
    //                         name: ctx.user.name,
    //                       },
    //                       reason: `All payments verified for entry ${entry.entryNumber}`,
    //                       paymentReference: payment.referenceNumber,
    //                       isDoublesEntry: playerIds.length > 1
    //                     }
    //                   });
    //                 } catch (jerseyLogError) {
    //                   console.error("Failed to create jersey status log:", jerseyLogError);
    //                 }

    //                 const populatedJersey = await jerseyModel.findById(jersey._id)
    //                   .populate("player")
    //                   .populate("tournament")
    //                   .populate("statuses");

    //                 if (populatedJersey) {
    //                   pubsub.publish("JERSEY_CHANGED", {
    //                     jerseyChanged: {
    //                       type: "UPDATE",
    //                       jersey: populatedJersey
    //                     }
    //                   });
    //                 }
    //               }
    //             }
    //           }
    //         } else {
    //           console.log(`  ℹ️ Entry ${entry.entryNumber} not fully verified yet:`);
    //           if (!allRelevantPaymentsVerified) console.log(`     - Not all relevant payments are verified (${unverifiedPaymentCount} unverified, ${rejectedPaymentCount} rejected)`);
    //           if (!isEntryFullyPaid) console.log(`     - Not fully paid (₱${remainingBalance} remaining) - Net paid: ₱${netPaidAmount}`);
    //         }
    //         // ====================================================================

    //         // Log entry status update with detailed financial information
    //         try {
    //           const Log = logsModel;

    //           const player1Name = `${entry.player1Entry.firstName} ${entry.player1Entry.lastName}`;
    //           const player2Name = entry.player2Entry
    //             ? `${entry.player2Entry.firstName} ${entry.player2Entry.lastName}`
    //             : null;

    //           const eventTypeDisplay = entry.event.type === "SINGLES" ? "Singles" : "Doubles";
    //           const entryPreviousStatus = entry.statuses[entry.statuses.length - 2]?.status || "PENDING";

    //           await Log.create({
    //             user: ctx.user._id,
    //             action: `Updated ${eventTypeDisplay} entry ${entry.entryNumber} status to ${finalEntryStatus} via payment verification`,
    //             metadata: {
    //               entryNumber: entry.entryNumber,
    //               tournamentName: entry.event.tournament.name,
    //               eventName: entry.event.name,
    //               eventType: entry.event.type,
    //               player1: player1Name,
    //               player2: player2Name,
    //               previousStatus: entryPreviousStatus,
    //               newStatus: finalEntryStatus,
    //               paymentReference: payment.referenceNumber,
    //               paymentAmount: amountPaid,
    //               isFullyPaid: isFullyPaid,
    //               allPaymentsVerified: allRelevantPaymentsVerified,
    //               isEntryFullyPaid: isEntryFullyPaid,
    //               hasOverpayment: hasOverpayment,
    //               overpaymentAmount: overpaymentAmount,
    //               remainingBalance: remainingBalance,
    //               totalVerifiedPaid: totalVerifiedPaid,
    //               totalRefundsFromVerified: totalRefundsFromVerifiedPayments,
    //               netPaidAmount: netPaidAmount,
    //               entryTotalFee: entryFee,
    //               hasExcessPayment: hasExcessPayment,
    //               excessAmount: excessAmount,
    //               verifiedPaymentCount: verifiedPaymentCount,
    //               unverifiedPaymentCount: unverifiedPaymentCount,
    //               rejectedPaymentCount: rejectedPaymentCount,
    //               totalPayments: allPaymentsForEntry.length,
    //               updatedBy: {
    //                 userId: ctx.user._id,
    //                 email: ctx.user.email,
    //                 name: ctx.user.name,
    //               },
    //               notes: `${isEntryFullyPaid ? 'Entry fully paid and verified' : 'Payment verified but entry still has balance of ₱' + remainingBalance.toFixed(2)} (Net paid: ₱${netPaidAmount.toFixed(2)})`
    //             }
    //           });
    //         } catch (entryLogError) {
    //           console.error(`Failed to create log entry for entry ${entry.entryNumber}:`, entryLogError);
    //         }

    //         // ============= CRITICAL: Save the entry after ALL status updates =============
    //         await entry.save();
    //         // ============================================================================

    //         // Send email notification
    //         await transporter.sendMail({
    //           from: `"${entry?.event?.tournament?.name}" <${process.env.SMTP_USER}>`,
    //           to: [
    //             entry.player1Entry.email,
    //             entry.player2Entry?.email,
    //           ]
    //             .filter(Boolean)
    //             .join(", "),
    //           cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
    //           subject: `Entry ${isEntryFullyPaid ? 'Verified 🥳' : 'Payment Verified'} | ${entry?.event?.tournament?.name}`,
    //           html: await render(
    //             createElement(VerifiedEmail, {
    //               entry: entry,
    //               event: entry.event,
    //               tournament: entry.event.tournament,
    //               entryEventAmountDetails:
    //                 await entryResolvers.Query.entryEventAmountDetails(
    //                   _,
    //                   {
    //                     referenceNumber: `${entry.entryNumber}_${entry.entryKey}`,
    //                   },
    //                   ctx
    //                 ),
    //             })
    //           ),
    //         });

    //         // Calculate fields for frontend
    //         const finalPendingAmount = lastTransaction?.pendingAmount ?? 0;
    //         const hasOverpaymentFinal = finalPendingAmount < 0;
    //         const totalExcessFinal = hasOverpaymentFinal ? Math.abs(finalPendingAmount) : 0;

    //         const totalPaid = entry.transactions
    //           ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT && t.amountChanged > 0)
    //           .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0;

    //         const totalRefundAmount = entry.transactions
    //           ?.filter(t => t.transactionType === TransactionType.REFUND_PAYMENT)
    //           .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

    //         const hasRefunds = totalRefundAmount > 0;

    //         // Use the calculated final status
    //         console.log(`Entry ${entry.entryNumber} final status: ${finalEntryStatus}`);

    //         pubsub.publish("ENTRY_CHANGED", {
    //           entryChanged: {
    //             type: finalEntryStatus === EntryStatus.VERIFIED ? "VERIFIED" : "PARTIALLY_PAID",
    //             entry: {
    //               _id: entry._id,
    //               dateUpdated: new Date(),
    //               entryNumber: entry.entryNumber,
    //               entryKey: entry.entryKey,
    //               playerList: {
    //                 player1Name:
    //                   entry.player1Entry.firstName +
    //                   " " +
    //                   entry.player1Entry.lastName,
    //                 player2Name: entry.player2Entry
    //                   ? entry.player2Entry.firstName +
    //                   " " +
    //                   entry.player2Entry.lastName
    //                   : null,
    //               },
    //               eventName: entry.event.name,
    //               tournamentName: entry.event.tournament.name,
    //               club: entry.club,
    //               isInSoftware: entry.isInSoftware,
    //               isEarlyBird: entry.isEarlyBird,
    //               currentStatus: finalEntryStatus,
    //               hasOverpayment: hasOverpaymentFinal,
    //               totalExcess: totalExcessFinal,
    //               pendingAmount: finalPendingAmount,
    //               latestPaymentAmount: amountPaid,
    //               totalRefundAmount: totalRefundAmount,
    //               hasRefunds: hasRefunds,
    //               totalPaid: totalPaid,
    //             },
    //           },
    //         });
    //       })
    //     );

    //     return {
    //       ok: true,
    //       message: "Payment verified successfully",
    //     };
    //   } catch (error) {
    //     try {
    //       const Log = logsModel;

    //       await Log.create({
    //         user: ctx.user?._id || null,
    //         action: `Payment verification failed for payment ID: ${args._id}`,
    //         metadata: {
    //           paymentId: args._id,
    //           error: error instanceof Error ? error.message : String(error),
    //           errorStack: error instanceof Error ? error.stack : undefined,
    //           timestamp: new Date(),
    //           verifiedBy: ctx.user ? {
    //             userId: ctx.user._id,
    //             email: ctx.user.email,
    //             name: ctx.user.name,
    //           } : null,
    //           notes: "Payment verification process failed"
    //         }
    //       });
    //     } catch (logError) {
    //       console.error("Failed to create error log entry:", logError);
    //     }

    //     throw error;
    //   }
    // }),

    // March 2
    // March 2 - FIXED VERSION
    // verifyPayment: compose(
    //   validateAuth({
    //     allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
    //   })
    // )(async (_: any, args: { _id: string }, ctx: IContext) => {
    //   try {
    //     if (!ctx.user)
    //       throw new GraphQLError("Unauthorized", {
    //         extensions: { code: "UNAUTHORIZED" },
    //       })

    //     const payment = await Payment.findById(args._id).populate(
    //       "entryList.entry"
    //     )

    //     if (!payment)
    //       throw new GraphQLError("Payment not found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })

    //     const currentStatus = payment.statuses[payment.statuses.length - 1]?.status
    //     if (currentStatus === PaymentStatus.VERIFIED) {
    //       throw new GraphQLError("Payment is already verified", {
    //         extensions: { code: "INVALID_OPERATION" },
    //       })
    //     }

    //     // Store previous status for logging
    //     const previousStatus = currentStatus || "PENDING"

    //     payment.statuses.push({
    //       status: PaymentStatus.VERIFIED,
    //       date: new Date(),
    //       by: ctx.user,
    //     })

    //     await payment.save()

    //     // Log payment verification
    //     try {
    //       const Log = logsModel;
    //       const entryNumbers = payment.entryList.map(e => e.entry.entryNumber).join(", ");

    //       await Log.create({
    //         user: ctx.user._id,
    //         action: `Verified payment ${payment.referenceNumber} for entries: ${entryNumbers}`,
    //         metadata: {
    //           paymentId: payment._id,
    //           paymentReferenceNumber: payment.referenceNumber,
    //           payerName: payment.payerName,
    //           amount: payment.amount,
    //           paymentMethod: payment.method,
    //           paymentDate: payment.paymentDate,
    //           previousStatus: previousStatus,
    //           newStatus: PaymentStatus.VERIFIED,
    //           verifiedBy: {
    //             userId: ctx.user._id,
    //             email: ctx.user.email,
    //             name: ctx.user.name,
    //           },
    //           verifiedEntries: payment.entryList.map(e => ({
    //             entryNumber: e.entry.entryNumber,
    //             isFullyPaid: e.isFullyPaid
    //           })),
    //         }
    //       });
    //     } catch (logError) {
    //       console.error("Failed to create log entry for payment verification:", logError);
    //     }

    //     const entryIds = payment.entryList.map((e) => e.entry._id)
    //     const existingEntries = await Entry.find({
    //       _id: { $in: entryIds },
    //     }).populate([
    //       {
    //         path: "event",
    //         populate: { path: "tournament" },
    //       },
    //     ])

    //     pubsub.publish(SUB_TRIGGER, {
    //       paymentChanged: {
    //         type: "UPDATE",
    //         payment: {
    //           _id: payment._id,
    //           payerName: payment.payerName,
    //           referenceNumber: payment.referenceNumber,
    //           amount: payment.amount,
    //           method: payment.method,
    //           paymentDate: payment.paymentDate,
    //           currentStatus: PaymentStatus.VERIFIED,
    //           entries: existingEntries
    //             .map((entry) => entry.entryNumber)
    //             .join(", "),
    //         },
    //       },
    //     })

    //     const fullyPaidEntryIds = payment.entryList
    //       .filter((e) => e.isFullyPaid)
    //       .map((e) => e.entry._id.toString())

    //     const entriesWithPaymentAmount = await Promise.all(
    //       existingEntries.map(async (entry) => {
    //         const paymentTransaction = entry.transactions?.find(
    //           t => t.transactionId === payment._id.toString() &&
    //             t.transactionType === TransactionType.BALANCE_PAYMENT
    //         )

    //         return {
    //           entry,
    //           amountPaid: paymentTransaction?.amountChanged || 0,
    //           isFullyPaid: fullyPaidEntryIds.includes(entry._id.toString()),
    //           currentPendingAmount: paymentTransaction?.pendingAmount || 0
    //         }
    //       })
    //     )

    //     await Promise.all(
    //       entriesWithPaymentAmount.map(async ({ entry, amountPaid, isFullyPaid, currentPendingAmount }) => {
    //         // Get the payment transaction
    //         const paymentTransaction = entry.transactions?.find(
    //           t => t.transactionId === payment._id.toString() &&
    //             t.transactionType === TransactionType.BALANCE_PAYMENT
    //         );


    //         const pendingAmount = paymentTransaction?.pendingAmount ?? 0;
    //         const hasOverpayment = pendingAmount < 0;
    //         const overpaymentAmount = hasOverpayment ? Math.abs(pendingAmount) : 0;

    //         const allPaymentsForEntry = await Payment.find({
    //           "entryList.entry": entry._id
    //         });

    //         let verifiedPaymentCount = 0;
    //         let unverifiedPaymentCount = 0;
    //         let rejectedPaymentCount = 0;
    //         let verifiedPayments: any[] = [];

    //         for (const p of allPaymentsForEntry) {
    //           const latestPaymentStatus = p.statuses[p.statuses.length - 1]?.status;

    //           // Skip rejected payments - they don't count toward verification
    //           if (latestPaymentStatus === PaymentStatus.REJECTED) {
    //             rejectedPaymentCount++;
    //             continue;
    //           }

    //           const isThisPaymentVerified = latestPaymentStatus === PaymentStatus.VERIFIED;

    //           if (isThisPaymentVerified) {
    //             verifiedPaymentCount++;
    //             verifiedPayments.push(p);
    //           } else {
    //             unverifiedPaymentCount++;
    //           }

    //         }

    //         // Filter out REJECTED payments for verification check
    //         const relevantPayments = allPaymentsForEntry.filter(p => {
    //           const latestStatus = p.statuses[p.statuses.length - 1]?.status;
    //           return latestStatus !== PaymentStatus.REJECTED;
    //         });

    //         const allRelevantPaymentsVerified =
    //           relevantPayments.length > 0 &&
    //           relevantPayments.every(p =>
    //             p.statuses[p.statuses.length - 1]?.status === PaymentStatus.VERIFIED
    //           );

    //         const isThisPaymentVerified = payment.statuses.some(s => s.status === PaymentStatus.VERIFIED);

    //         const initialFeeTransaction = entry.transactions?.find(
    //           t => t.transactionType === TransactionType.INITIAL_FEE
    //         );
    //         const entryFee = initialFeeTransaction?.pendingAmount || 0;

    //         const totalVerifiedPaid = verifiedPayments.reduce((sum, p) => sum + p.amount, 0);

    //         const refundTransactions = entry.transactions
    //           ?.filter(t => t.transactionType === TransactionType.REFUND_PAYMENT) || [];

    //         let totalRefundsFromVerifiedPayments = 0;

    //         for (const refundTx of refundTransactions) {
    //           const refundedPayment = await Payment.findById(refundTx.transactionId);

    //           if (refundedPayment) {
    //             const paymentStatus = refundedPayment.statuses[refundedPayment.statuses.length - 1]?.status;

    //             if (paymentStatus === PaymentStatus.VERIFIED) {
    //               totalRefundsFromVerifiedPayments += Math.abs(refundTx.amountChanged);
    //             } else {
    //               console.error(`Refund of ₱${Math.abs(refundTx.amountChanged)} from ${paymentStatus} payment ${refundedPayment.referenceNumber} does NOT count toward refunds`);
    //             }
    //           } else {
    //             if (refundTx.pendingAmount > 0) {
    //               console.error(`Refund of ₱${Math.abs(refundTx.amountChanged)} from unknown payment with pendingAmount > 0 - likely from REJECTED payment`);
    //             } else {
    //               totalRefundsFromVerifiedPayments += Math.abs(refundTx.amountChanged);
    //               console.error(`Refund of ₱${Math.abs(refundTx.amountChanged)} from unknown payment with pendingAmount <= 0 - counting as from VERIFIED payment`);
    //             }
    //           }
    //         }

    //         // Calculate net paid amount (total verified payments - refunds from verified payments)
    //         const netPaidAmount = totalVerifiedPaid - totalRefundsFromVerifiedPayments;

    //         // Calculate total balance payments (for logging)
    //         const allBalancePayments = entry.transactions
    //           ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT && t.amountChanged > 0)
    //           .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0;

    //         // Get last transaction's pending amount
    //         const lastTransaction = entry.transactions?.[entry.transactions.length - 1];
    //         const lastPendingAmount = lastTransaction?.pendingAmount ?? 0;

    //         // FIXED: An entry is fully paid if net paid amount >= entry fee
    //         const isEntryFullyPaid = netPaidAmount >= entryFee;
    //         const remainingBalance = Math.max(0, entryFee - netPaidAmount);
    //         const hasExcessPayment = netPaidAmount > entryFee;
    //         const excessAmount = hasExcessPayment ? netPaidAmount - entryFee : 0;
    //         const pendingAfterThisPayment = paymentTransaction?.pendingAmount ?? 0;
    //         let finalEntryStatus: EntryStatus;
    //         if (allRelevantPaymentsVerified) {
    //           if (pendingAfterThisPayment <= 0) {
    //             finalEntryStatus = EntryStatus.VERIFIED;
    //           } else {
    //             finalEntryStatus = EntryStatus.PAYMENT_VERIFIED;
    //           }
    //         } else {
    //           finalEntryStatus = EntryStatus.PAYMENT_VERIFIED;
    //         }

    //         const hasPaymentVerifiedForThisPayment = payment.referenceNumber
    //           ? entry.statuses.some(s =>
    //             s.status === EntryStatus.PAYMENT_VERIFIED &&
    //             s.reason?.includes(payment.referenceNumber as string)
    //           )
    //           : entry.statuses.some(s =>
    //             s.status === EntryStatus.PAYMENT_VERIFIED &&
    //             s.reason?.includes(payment._id.toString())
    //           );

    //         // Only add PAYMENT_VERIFIED if it doesn't exist for this payment
    //         if (isThisPaymentVerified && !hasPaymentVerifiedForThisPayment) {
    //           entry.statuses.push({
    //             status: EntryStatus.PAYMENT_VERIFIED,
    //             date: new Date(),
    //             by: ctx.user,
    //             reason: `Payment Reference No.: ${payment.referenceNumber || payment._id.toString()}`,
    //           });
    //         }

    //         if (allRelevantPaymentsVerified && isEntryFullyPaid) {
    //           const hasVerified = entry.statuses.some(s => s.status === EntryStatus.VERIFIED);

    //           if (!hasVerified) {
    //             entry.statuses = entry.statuses.filter(s => s.status !== EntryStatus.VERIFIED);

    //             entry.statuses.push({
    //               status: EntryStatus.VERIFIED,
    //               date: new Date(),
    //               by: ctx.user,
    //               reason: `All payments verified and entry fully paid. Net paid: ₱${netPaidAmount.toFixed(2)}, Refunds: ₱${totalRefundsFromVerifiedPayments.toFixed(2)}`,
    //             });
    //             const playerIds = [
    //               entry.connectedPlayer1,
    //               entry.connectedPlayer2
    //             ].filter(Boolean)

    //             if (playerIds.length > 0) {
    //               const jerseys = await jerseyModel.find({
    //                 player: { $in: playerIds },
    //                 tournament: entry.event.tournament._id
    //               }).populate("player")

    //               for (const jersey of jerseys) {
    //                 jersey.statuses.push({
    //                   status: JerseyStatus.PAID,
    //                   dateUpdated: new Date(),
    //                 })
    //                 await jersey.save()

    //                 try {
    //                   const Log = logsModel;
    //                   await Log.create({
    //                     user: ctx.user._id,
    //                     action: `Updated jersey status to PAID for player ${jersey.player?.firstName || ''} ${jersey.player?.lastName || ''} in entry ${entry.entryNumber}`,
    //                     metadata: {
    //                       entryNumber: entry.entryNumber,
    //                       jerseyId: jersey._id,
    //                       playerId: jersey.player?._id,
    //                       playerName: `${jersey.player?.firstName || ''} ${jersey.player?.lastName || ''}`.trim(),
    //                       jerseySize: jersey.size,
    //                       previousJerseyStatus: jersey.statuses[jersey.statuses.length - 2]?.status || "PENDING",
    //                       newJerseyStatus: JerseyStatus.PAID,
    //                       updatedBy: {
    //                         userId: ctx.user._id,
    //                         email: ctx.user.email,
    //                         name: ctx.user.name,
    //                       },
    //                       reason: `All payments verified for entry ${entry.entryNumber}`,
    //                       paymentReference: payment.referenceNumber,
    //                       isDoublesEntry: playerIds.length > 1
    //                     }
    //                   });
    //                 } catch (jerseyLogError) {
    //                   console.error("Failed to create jersey status log:", jerseyLogError);
    //                 }

    //                 const populatedJersey = await jerseyModel.findById(jersey._id)
    //                   .populate("player")
    //                   .populate("tournament")
    //                   .populate("statuses")

    //                 if (populatedJersey) {
    //                   pubsub.publish("JERSEY_CHANGED", {
    //                     jerseyChanged: {
    //                       type: "UPDATE",
    //                       jersey: populatedJersey
    //                     }
    //                   })
    //                 }
    //               }
    //             }
    //           }
    //         } else {
    //           if (!allRelevantPaymentsVerified) console.error(`Not all payments are verified (${unverifiedPaymentCount} unverified, ${rejectedPaymentCount} rejected)`);
    //           if (!isEntryFullyPaid) console.error(`Net paid (₱${netPaidAmount}) < entry fee (₱${entryFee}) - remaining: ₱${remainingBalance}`);
    //         }

    //         try {
    //           const Log = logsModel;

    //           const player1Name = `${entry.player1Entry.firstName} ${entry.player1Entry.lastName}`;
    //           const player2Name = entry.player2Entry
    //             ? `${entry.player2Entry.firstName} ${entry.player2Entry.lastName}`
    //             : null;

    //           const eventTypeDisplay = entry.event.type === "SINGLES" ? "Singles" : "Doubles";
    //           const entryPreviousStatus = entry.statuses[entry.statuses.length - 2]?.status || "PENDING";

    //           await Log.create({
    //             user: ctx.user._id,
    //             action: `Updated ${eventTypeDisplay} entry ${entry.entryNumber} status to ${finalEntryStatus} via payment verification`,
    //             metadata: {
    //               entryNumber: entry.entryNumber,
    //               tournamentName: entry.event.tournament.name,
    //               eventName: entry.event.name,
    //               eventType: entry.event.type,
    //               player1: player1Name,
    //               player2: player2Name,
    //               previousStatus: entryPreviousStatus,
    //               newStatus: finalEntryStatus,
    //               paymentReference: payment.referenceNumber,
    //               paymentAmount: amountPaid,
    //               isFullyPaid: isFullyPaid,
    //               allPaymentsVerified: allRelevantPaymentsVerified,
    //               isEntryFullyPaid: isEntryFullyPaid,
    //               hasOverpayment: hasOverpayment,
    //               overpaymentAmount: overpaymentAmount,
    //               remainingBalance: remainingBalance,
    //               totalVerifiedPaid: totalVerifiedPaid,
    //               totalRefundsFromVerified: totalRefundsFromVerifiedPayments,
    //               netPaidAmount: netPaidAmount,
    //               entryTotalFee: entryFee,
    //               hasExcessPayment: hasExcessPayment,
    //               excessAmount: excessAmount,
    //               verifiedPaymentCount: verifiedPaymentCount,
    //               unverifiedPaymentCount: unverifiedPaymentCount,
    //               rejectedPaymentCount: rejectedPaymentCount,
    //               totalPayments: allPaymentsForEntry.length,
    //               updatedBy: {
    //                 userId: ctx.user._id,
    //                 email: ctx.user.email,
    //                 name: ctx.user.name,
    //               },
    //               notes: `${isEntryFullyPaid ? 'Entry fully paid and verified' : 'Payment verified but entry still has balance of ₱' + remainingBalance.toFixed(2)} (Net paid: ₱${netPaidAmount.toFixed(2)})`
    //             }
    //           });
    //         } catch (entryLogError) {
    //           console.error(`Failed to create log entry for entry ${entry.entryNumber}:`, entryLogError);
    //         }

    //         // Save the entry after ALL status updates
    //         await entry.save();

    //         // Send email notification
    //         await transporter.sendMail({
    //           from: `"${entry?.event?.tournament?.name}" <${process.env.SMTP_USER}>`,
    //           to: [
    //             entry.player1Entry.email,
    //             entry.player2Entry?.email,
    //           ]
    //             .filter(Boolean)
    //             .join(", "),
    //           cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
    //           subject: `Entry ${isEntryFullyPaid ? 'Verified 🥳' : 'Payment Verified'} | ${entry?.event?.tournament?.name}`,
    //           html: await render(
    //             createElement(VerifiedEmail, {
    //               entry: entry,
    //               event: entry.event,
    //               tournament: entry.event.tournament,
    //               entryEventAmountDetails:
    //                 await entryResolvers.Query.entryEventAmountDetails(
    //                   _,
    //                   {
    //                     referenceNumber: `${entry.entryNumber}_${entry.entryKey}`,
    //                   },
    //                   ctx
    //                 ),
    //             })
    //           ),
    //         })

    //         const finalPendingAmount = lastTransaction?.pendingAmount ?? 0;
    //         const hasOverpaymentFinal = finalPendingAmount < 0;
    //         const totalExcessFinal = hasOverpaymentFinal ? Math.abs(finalPendingAmount) : 0;

    //         const totalPaid = entry.transactions
    //           ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT && t.amountChanged > 0)
    //           .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0;

    //         const totalRefundAmount = entry.transactions
    //           ?.filter(t => t.transactionType === TransactionType.REFUND_PAYMENT)
    //           .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

    //         const hasRefunds = totalRefundAmount > 0;

    //         pubsub.publish("ENTRY_CHANGED", {
    //           entryChanged: {
    //             type: finalEntryStatus === EntryStatus.VERIFIED ? "VERIFIED" : "PARTIALLY_PAID",
    //             entry: {
    //               _id: entry._id,
    //               dateUpdated: new Date(),
    //               entryNumber: entry.entryNumber,
    //               entryKey: entry.entryKey,
    //               playerList: {
    //                 player1Name:
    //                   entry.player1Entry.firstName +
    //                   " " +
    //                   entry.player1Entry.lastName,
    //                 player2Name: entry.player2Entry
    //                   ? entry.player2Entry.firstName +
    //                   " " +
    //                   entry.player2Entry.lastName
    //                   : null,
    //               },
    //               eventName: entry.event.name,
    //               tournamentName: entry.event.tournament.name,
    //               club: entry.club,
    //               isInSoftware: entry.isInSoftware,
    //               isEarlyBird: entry.isEarlyBird,
    //               currentStatus: finalEntryStatus,
    //               hasOverpayment: hasOverpaymentFinal,
    //               totalExcess: totalExcessFinal,
    //               pendingAmount: finalPendingAmount,
    //               latestPaymentAmount: amountPaid,
    //               totalRefundAmount: totalRefundAmount,
    //               hasRefunds: hasRefunds,
    //               totalPaid: totalPaid,
    //             },
    //           },
    //         })
    //       })
    //     )

    //     return {
    //       ok: true,
    //       message: "Payment verified successfully",
    //     }
    //   } catch (error) {
    //     try {
    //       const Log = logsModel;
    //       await Log.create({
    //         user: ctx.user?._id || null,
    //         action: `Payment verification failed for payment ID: ${args._id}`,
    //         metadata: {
    //           paymentId: args._id,
    //           error: error instanceof Error ? error.message : String(error),
    //           timestamp: new Date(),
    //         }
    //       });
    //     } catch (logError) {
    //       console.error("Failed to create error log entry:", logError);
    //     }
    //     throw error;
    //   }
    // }),

    // March 14, 2026
    // verifyPayment: compose(
    //   validateAuth({
    //     allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
    //   })
    // )(async (_: any, args: { _id: string }, ctx: IContext) => {
    //   try {
    //     if (!ctx.user)
    //       throw new GraphQLError("Unauthorized", {
    //         extensions: { code: "UNAUTHORIZED" },
    //       })

    //     const payment = await Payment.findById(args._id).populate(
    //       "entryList.entry"
    //     )

    //     if (!payment)
    //       throw new GraphQLError("Payment not found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })

    //     const currentStatus = payment.statuses[payment.statuses.length - 1]?.status
    //     if (currentStatus === PaymentStatus.VERIFIED) {
    //       throw new GraphQLError("Payment is already verified", {
    //         extensions: { code: "INVALID_OPERATION" },
    //       })
    //     }

    //     // Store previous status for logging
    //     const previousStatus = currentStatus || "PENDING"

    //     payment.statuses.push({
    //       status: PaymentStatus.VERIFIED,
    //       date: new Date(),
    //       by: ctx.user,
    //     })

    //     await payment.save()

    //     // Log payment verification
    //     try {
    //       const Log = logsModel;
    //       const entryNumbers = payment.entryList.map(e => e.entry.entryNumber).join(", ");

    //       await Log.create({
    //         user: ctx.user._id,
    //         action: `Verified payment ${payment.referenceNumber} for entries: ${entryNumbers}`,
    //         metadata: {
    //           paymentId: payment._id,
    //           paymentReferenceNumber: payment.referenceNumber,
    //           payerName: payment.payerName,
    //           amount: payment.amount,
    //           paymentMethod: payment.method,
    //           paymentDate: payment.paymentDate,
    //           previousStatus: previousStatus,
    //           newStatus: PaymentStatus.VERIFIED,
    //           verifiedBy: {
    //             userId: ctx.user._id,
    //             email: ctx.user.email,
    //             name: ctx.user.name,
    //           },
    //           verifiedEntries: payment.entryList.map(e => ({
    //             entryNumber: e.entry.entryNumber,
    //             isFullyPaid: e.isFullyPaid
    //           })),
    //         }
    //       });
    //     } catch (logError) {
    //       console.error("Failed to create log entry for payment verification:", logError);
    //     }

    //     const entryIds = payment.entryList.map((e) => e.entry._id)
    //     const existingEntries = await Entry.find({
    //       _id: { $in: entryIds },
    //     }).populate([
    //       {
    //         path: "event",
    //         populate: { path: "tournament" },
    //       },
    //     ])

    //     pubsub.publish(SUB_TRIGGER, {
    //       paymentChanged: {
    //         type: "UPDATE",
    //         payment: {
    //           _id: payment._id,
    //           payerName: payment.payerName,
    //           referenceNumber: payment.referenceNumber,
    //           amount: payment.amount,
    //           method: payment.method,
    //           paymentDate: payment.paymentDate,
    //           currentStatus: PaymentStatus.VERIFIED,
    //           entries: existingEntries
    //             .map((entry) => entry.entryNumber)
    //             .join(", "),
    //         },
    //       },
    //     })

    //     const fullyPaidEntryIds = payment.entryList
    //       .filter((e) => e.isFullyPaid)
    //       .map((e) => e.entry._id.toString())

    //     const entriesWithPaymentAmount = await Promise.all(
    //       existingEntries.map(async (entry) => {
    //         const paymentTransaction = entry.transactions?.find(
    //           t => t.transactionId === payment._id.toString() &&
    //             t.transactionType === TransactionType.BALANCE_PAYMENT
    //         )

    //         return {
    //           entry,
    //           amountPaid: paymentTransaction?.amountChanged || 0,
    //           isFullyPaid: fullyPaidEntryIds.includes(entry._id.toString()),
    //           currentPendingAmount: paymentTransaction?.pendingAmount || 0
    //         }
    //       })
    //     )

    //     await Promise.all(
    //       entriesWithPaymentAmount.map(async ({ entry, amountPaid, isFullyPaid, currentPendingAmount }) => {
    //         // Get the payment transaction
    //         const paymentTransaction = entry.transactions?.find(
    //           t => t.transactionId === payment._id.toString() &&
    //             t.transactionType === TransactionType.BALANCE_PAYMENT
    //         );

    //         const pendingAmount = paymentTransaction?.pendingAmount ?? 0;
    //         const hasOverpayment = pendingAmount < 0;
    //         const overpaymentAmount = hasOverpayment ? Math.abs(pendingAmount) : 0;

    //         const allPaymentsForEntry = await Payment.find({
    //           "entryList.entry": entry._id
    //         });

    //         let verifiedPaymentCount = 0;
    //         let unverifiedPaymentCount = 0;
    //         let rejectedPaymentCount = 0;
    //         let verifiedPayments: any[] = [];
    //         let totalVerifiedAmount = 0;

    //         for (const p of allPaymentsForEntry) {
    //           const latestPaymentStatus = p.statuses[p.statuses.length - 1]?.status;

    //           // Skip rejected payments - they don't count toward verification
    //           if (latestPaymentStatus === PaymentStatus.REJECTED) {
    //             rejectedPaymentCount++;
    //             continue;
    //           }

    //           const isThisPaymentVerified = latestPaymentStatus === PaymentStatus.VERIFIED;

    //           if (isThisPaymentVerified) {
    //             verifiedPaymentCount++;
    //             verifiedPayments.push(p);
    //             totalVerifiedAmount += p.amount;
    //           } else {
    //             unverifiedPaymentCount++;
    //           }
    //         }

    //         // Add the current payment to verified amount if it's being verified now
    //         if (!verifiedPayments.some(p => p._id.toString() === payment._id.toString())) {
    //           totalVerifiedAmount += amountPaid;
    //           verifiedPaymentCount++;
    //         }

    //         // Filter out REJECTED payments for verification check
    //         const relevantPayments = allPaymentsForEntry.filter(p => {
    //           const latestStatus = p.statuses[p.statuses.length - 1]?.status;
    //           return latestStatus !== PaymentStatus.REJECTED;
    //         });

    //         const allRelevantPaymentsVerified =
    //           relevantPayments.length > 0 &&
    //           relevantPayments.every(p =>
    //             p.statuses[p.statuses.length - 1]?.status === PaymentStatus.VERIFIED
    //           ) && unverifiedPaymentCount === 0;

    //         const isThisPaymentVerified = payment.statuses.some(s => s.status === PaymentStatus.VERIFIED);

    //         const initialFeeTransaction = entry.transactions?.find(
    //           t => t.transactionType === TransactionType.INITIAL_FEE
    //         );
    //         const entryFee = initialFeeTransaction?.pendingAmount || 0;

    //         // CRITICAL FIX: Check if total verified payments cover the entry fee
    //         const isEntryFullyPaid = totalVerifiedAmount >= entryFee;

    //         const remainingBalance = Math.max(0, entryFee - totalVerifiedAmount);

    //         // Get last transaction for later use
    //         const lastTransaction = entry.transactions?.[entry.transactions.length - 1];

    //         let finalEntryStatus: EntryStatus;

    //         // CORRECT LOGIC: Only set to VERIFIED if entry is fully paid
    //         if (allRelevantPaymentsVerified) {
    //           if (isEntryFullyPaid) {
    //             finalEntryStatus = EntryStatus.VERIFIED;
    //           } else {
    //             finalEntryStatus = EntryStatus.PAYMENT_VERIFIED;
    //           }
    //         } else {
    //           finalEntryStatus = EntryStatus.PAYMENT_VERIFIED;
    //         }

    //         const hasPaymentVerifiedForThisPayment = payment.referenceNumber
    //           ? entry.statuses.some(s =>
    //             s.status === EntryStatus.PAYMENT_VERIFIED &&
    //             s.reason?.includes(payment.referenceNumber as string)
    //           )
    //           : entry.statuses.some(s =>
    //             s.status === EntryStatus.PAYMENT_VERIFIED &&
    //             s.reason?.includes(payment._id.toString())
    //           );

    //         // Determine the appropriate reason message based on payment status
    //         let reasonMessage = "";

    //         if (finalEntryStatus === EntryStatus.VERIFIED) {
    //           // Entry is fully paid and verified
    //           if (verifiedPaymentCount > 1) {
    //             reasonMessage = `Entry fully paid after ${verifiedPaymentCount} verified payments. ` +
    //               `This payment of ₱${amountPaid.toFixed(2)} (Ref: ${payment.referenceNumber}) ` +
    //               `completed the payment. Total paid: ₱${totalVerifiedAmount.toFixed(2)}.`;
    //           } else {
    //             reasonMessage = `Payment verified and entry fully paid. ` +
    //               `Amount: ₱${amountPaid.toFixed(2)} (Ref: ${payment.referenceNumber})`;
    //           }
    //         } else {
    //           // Entry is PAYMENT_VERIFIED (still has balance due)
    //           if (verifiedPaymentCount > 1) {
    //             reasonMessage = `Payment of ₱${amountPaid.toFixed(2)} (Ref: ${payment.referenceNumber}) verified. ` +
    //               `Entry still has remaining balance of ₱${remainingBalance.toFixed(2)}. ` +
    //               `Total paid so far: ₱${totalVerifiedAmount.toFixed(2)} out of ₱${entryFee.toFixed(2)}.`;
    //           } else {
    //             reasonMessage = `Payment of ₱${amountPaid.toFixed(2)} (Ref: ${payment.referenceNumber}) verified. ` +
    //               `Entry still has remaining balance of ₱${remainingBalance.toFixed(2)}.`;
    //           }
    //         }

    //         // Only add PAYMENT_VERIFIED if it doesn't exist for this payment
    //         if (isThisPaymentVerified && !hasPaymentVerifiedForThisPayment) {
    //           entry.statuses.push({
    //             status: EntryStatus.PAYMENT_VERIFIED,
    //             date: new Date(),
    //             by: ctx.user,
    //             reason: reasonMessage,
    //           });
    //         }

    //         // Handle VERIFIED status if applicable
    //         if (allRelevantPaymentsVerified && isEntryFullyPaid) {
    //           const hasVerified = entry.statuses.some(s => s.status === EntryStatus.VERIFIED);

    //           if (!hasVerified) {
    //             entry.statuses = entry.statuses.filter(s => s.status !== EntryStatus.VERIFIED);

    //             entry.statuses.push({
    //               status: EntryStatus.VERIFIED,
    //               date: new Date(),
    //               by: ctx.user,
    //               reason: reasonMessage,
    //             });

    //             const playerIds = [
    //               entry.connectedPlayer1,
    //               entry.connectedPlayer2
    //             ].filter(Boolean)

    //             if (playerIds.length > 0) {
    //               const jerseys = await jerseyModel.find({
    //                 player: { $in: playerIds },
    //                 tournament: entry.event.tournament._id
    //               }).populate("player")

    //               for (const jersey of jerseys) {
    //                 jersey.statuses.push({
    //                   status: JerseyStatus.PAID,
    //                   dateUpdated: new Date(),
    //                 })
    //                 await jersey.save()

    //                 try {
    //                   const Log = logsModel;
    //                   await Log.create({
    //                     user: ctx.user._id,
    //                     action: `Updated jersey status to PAID for player ${jersey.player?.firstName || ''} ${jersey.player?.lastName || ''} in entry ${entry.entryNumber}`,
    //                     metadata: {
    //                       entryNumber: entry.entryNumber,
    //                       jerseyId: jersey._id,
    //                       playerId: jersey.player?._id,
    //                       playerName: `${jersey.player?.firstName || ''} ${jersey.player?.lastName || ''}`.trim(),
    //                       jerseySize: jersey.size,
    //                       previousJerseyStatus: jersey.statuses[jersey.statuses.length - 2]?.status || "PENDING",
    //                       newJerseyStatus: JerseyStatus.PAID,
    //                       updatedBy: {
    //                         userId: ctx.user._id,
    //                         email: ctx.user.email,
    //                         name: ctx.user.name,
    //                       },
    //                       reason: `All payments verified for entry ${entry.entryNumber}`,
    //                       paymentReference: payment.referenceNumber,
    //                       isDoublesEntry: playerIds.length > 1
    //                     }
    //                   });
    //                 } catch (jerseyLogError) {
    //                   console.error("Failed to create jersey status log:", jerseyLogError);
    //                 }

    //                 const populatedJersey = await jerseyModel.findById(jersey._id)
    //                   .populate("player")
    //                   .populate("tournament")
    //                   .populate("statuses")

    //                 if (populatedJersey) {
    //                   pubsub.publish("JERSEY_CHANGED", {
    //                     jerseyChanged: {
    //                       type: "UPDATE",
    //                       jersey: populatedJersey
    //                     }
    //                   })
    //                 }
    //               }
    //             }
    //           }
    //         } else {
    //           if (!allRelevantPaymentsVerified) {
    //             console.error(`Not all payments are verified (${unverifiedPaymentCount} unverified, ${rejectedPaymentCount} rejected)`);
    //           }
    //           if (!isEntryFullyPaid) {
    //             console.error(`Payment verified but entry still has balance of ₱${remainingBalance}`);
    //           }
    //         }

    //         try {
    //           const Log = logsModel;

    //           const player1Name = `${entry.player1Entry.firstName} ${entry.player1Entry.lastName}`;
    //           const player2Name = entry.player2Entry
    //             ? `${entry.player2Entry.firstName} ${entry.player2Entry.lastName}`
    //             : null;

    //           const eventTypeDisplay = entry.event.type === "SINGLES" ? "Singles" : "Doubles";
    //           const entryPreviousStatus = entry.statuses[entry.statuses.length - 2]?.status || "PENDING";

    //           await Log.create({
    //             user: ctx.user._id,
    //             action: `Updated ${eventTypeDisplay} entry ${entry.entryNumber} status to ${finalEntryStatus} via payment verification`,
    //             metadata: {
    //               entryNumber: entry.entryNumber,
    //               tournamentName: entry.event.tournament.name,
    //               eventName: entry.event.name,
    //               eventType: entry.event.type,
    //               player1: player1Name,
    //               player2: player2Name,
    //               previousStatus: entryPreviousStatus,
    //               newStatus: finalEntryStatus,
    //               paymentReference: payment.referenceNumber,
    //               paymentAmount: amountPaid,
    //               isFullyPaid: isFullyPaid,
    //               allPaymentsVerified: allRelevantPaymentsVerified,
    //               isEntryFullyPaid: isEntryFullyPaid,
    //               hasOverpayment: hasOverpayment,
    //               overpaymentAmount: overpaymentAmount,
    //               remainingBalance: remainingBalance,
    //               totalVerifiedAmount: totalVerifiedAmount,
    //               entryTotalFee: entryFee,
    //               // hasExcessPayment: hasExcessPayment,
    //               // excessAmount: excessAmount,
    //               verifiedPaymentCount: verifiedPaymentCount,
    //               unverifiedPaymentCount: unverifiedPaymentCount,
    //               rejectedPaymentCount: rejectedPaymentCount,
    //               totalPayments: allPaymentsForEntry.length,
    //               updatedBy: {
    //                 userId: ctx.user._id,
    //                 email: ctx.user.email,
    //                 name: ctx.user.name,
    //               },
    //               notes: reasonMessage
    //             }
    //           });
    //         } catch (entryLogError) {
    //           console.error(`Failed to create log entry for entry ${entry.entryNumber}:`, entryLogError);
    //         }

    //         // Save the entry after ALL status updates
    //         await entry.save();

    //         // Send email notification
    //         await transporter.sendMail({
    //           from: `"${entry?.event?.tournament?.name}" <${process.env.SMTP_USER}>`,
    //           to: [
    //             entry.player1Entry.email,
    //             entry.player2Entry?.email,
    //           ]
    //             .filter(Boolean)
    //             .join(", "),
    //           cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
    //           subject: isEntryFullyPaid
    //             ? `Entry Verified 🥳 | ${entry?.event?.tournament?.name}`
    //             : `Payment Verified (Balance: ₱${remainingBalance.toFixed(2)}) | ${entry?.event?.tournament?.name}`,
    //           html: await render(
    //             createElement(VerifiedEmail, {
    //               entry: entry,
    //               event: entry.event,
    //               tournament: entry.event.tournament,
    //               entryEventAmountDetails:
    //                 await entryResolvers.Query.entryEventAmountDetails(
    //                   _,
    //                   {
    //                     referenceNumber: `${entry.entryNumber}_${entry.entryKey}`,
    //                   },
    //                   ctx
    //                 ),
    //             })
    //           ),
    //         })

    //         const finalPendingAmount = lastTransaction?.pendingAmount ?? 0;
    //         const hasOverpaymentFinal = finalPendingAmount < 0;
    //         const totalExcessFinal = hasOverpaymentFinal ? Math.abs(finalPendingAmount) : 0;

    //         const totalPaid = entry.transactions
    //           ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT && t.amountChanged > 0)
    //           .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0;

    //         const totalRefundAmount = entry.transactions
    //           ?.filter(t => t.transactionType === TransactionType.REFUND_PAYMENT)
    //           .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

    //         const hasRefunds = totalRefundAmount > 0;

    //         pubsub.publish("ENTRY_CHANGED", {
    //           entryChanged: {
    //             type: finalEntryStatus === EntryStatus.VERIFIED ? "VERIFIED" : "PARTIALLY_PAID",
    //             entry: {
    //               _id: entry._id,
    //               dateUpdated: new Date(),
    //               entryNumber: entry.entryNumber,
    //               entryKey: entry.entryKey,
    //               playerList: {
    //                 player1Name:
    //                   entry.player1Entry.firstName +
    //                   " " +
    //                   entry.player1Entry.lastName,
    //                 player2Name: entry.player2Entry
    //                   ? entry.player2Entry.firstName +
    //                   " " +
    //                   entry.player2Entry.lastName
    //                   : null,
    //               },
    //               eventName: entry.event.name,
    //               tournamentName: entry.event.tournament.name,
    //               club: entry.club,
    //               isInSoftware: entry.isInSoftware,
    //               isEarlyBird: entry.isEarlyBird,
    //               currentStatus: finalEntryStatus,
    //               hasOverpayment: hasOverpaymentFinal,
    //               totalExcess: totalExcessFinal,
    //               pendingAmount: finalPendingAmount,
    //               latestPaymentAmount: amountPaid,
    //               totalRefundAmount: totalRefundAmount,
    //               hasRefunds: hasRefunds,
    //               totalPaid: totalPaid,
    //               paymentDetails: {
    //                 hasMultiplePayments: verifiedPaymentCount > 1,
    //                 verifiedPaymentCount: verifiedPaymentCount,
    //                 remainingBalance: remainingBalance,
    //                 isCompletingPayment: isEntryFullyPaid
    //               }
    //             },
    //           },
    //         })
    //       })
    //     )

    //     return {
    //       ok: true,
    //       message: "Payment verified successfully",
    //     }
    //   } catch (error) {
    //     try {
    //       const Log = logsModel;
    //       await Log.create({
    //         user: ctx.user?._id || null,
    //         action: `Payment verification failed for payment ID: ${args._id}`,
    //         metadata: {
    //           paymentId: args._id,
    //           error: error instanceof Error ? error.message : String(error),
    //           timestamp: new Date(),
    //         }
    //       });
    //     } catch (logError) {
    //       console.error("Failed to create error log entry:", logError);
    //     }
    //     throw error;
    //   }
    // }),
    verifyPayment: compose(
      validateAuth({
        allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
      })
    )(async (_: any, args: { _id: string }, ctx: IContext) => {
      try {
        if (!ctx.user)
          throw new GraphQLError("Unauthorized", {
            extensions: { code: "UNAUTHORIZED" },
          })

        const payment = await Payment.findById(args._id).populate(
          "entryList.entry"
        )

        if (!payment)
          throw new GraphQLError("Payment not found", {
            extensions: { code: "NOT_FOUND" },
          })

        const currentStatus = payment.statuses[payment.statuses.length - 1]?.status
        if (currentStatus === PaymentStatus.VERIFIED) {
          throw new GraphQLError("Payment is already verified", {
            extensions: { code: "INVALID_OPERATION" },
          })
        }

        // Store previous status for logging
        const previousStatus = currentStatus || "PENDING"

        payment.statuses.push({
          status: PaymentStatus.VERIFIED,
          date: new Date(),
          by: ctx.user,
        })

        await payment.save()

        // Log payment verification
        try {
          const Log = logsModel;
          const entryNumbers = payment.entryList.map(e => e.entry.entryNumber).join(", ");

          await Log.create({
            user: ctx.user._id,
            action: `Verified payment ${payment.referenceNumber} for entries: ${entryNumbers}`,
            metadata: {
              paymentId: payment._id,
              paymentReferenceNumber: payment.referenceNumber,
              payerName: payment.payerName,
              amount: payment.amount,
              paymentMethod: payment.method,
              paymentDate: payment.paymentDate,
              previousStatus: previousStatus,
              newStatus: PaymentStatus.VERIFIED,
              verifiedBy: {
                userId: ctx.user._id,
                email: ctx.user.email,
                name: ctx.user.name,
              },
              verifiedEntries: payment.entryList.map(e => ({
                entryNumber: e.entry.entryNumber,
                isFullyPaid: e.isFullyPaid
              })),
            }
          });
        } catch (logError) {
          console.error("Failed to create log entry for payment verification:", logError);
        }

        const entryIds = payment.entryList.map((e) => e.entry._id)
        const existingEntries = await Entry.find({
          _id: { $in: entryIds },
        }).populate([
          {
            path: "event",
            populate: { path: "tournament" },
          },
        ])

        // Publish payment changed event with VERIFIED status
        pubsub.publish(SUB_TRIGGER, {
          paymentChanged: {
            type: "UPDATE",
            payment: {
              _id: payment._id,
              payerName: payment.payerName,
              referenceNumber: payment.referenceNumber,
              amount: payment.amount,
              method: payment.method,
              paymentDate: payment.paymentDate,
              currentStatus: PaymentStatus.VERIFIED,
              entries: existingEntries
                .map((entry) => entry.entryNumber)
                .join(", "),
            },
          },
        })

        const fullyPaidEntryIds = payment.entryList
          .filter((e) => e.isFullyPaid)
          .map((e) => e.entry._id.toString())

        const entriesWithPaymentAmount = await Promise.all(
          existingEntries.map(async (entry) => {
            const paymentTransaction = entry.transactions?.find(
              t => t.transactionId === payment._id.toString() &&
                t.transactionType === TransactionType.BALANCE_PAYMENT
            )

            return {
              entry,
              amountPaid: paymentTransaction?.amountChanged || 0,
              isFullyPaid: fullyPaidEntryIds.includes(entry._id.toString()),
              currentPendingAmount: paymentTransaction?.pendingAmount || 0
            }
          })
        )

        await Promise.all(
          entriesWithPaymentAmount.map(async ({ entry, amountPaid, isFullyPaid, currentPendingAmount }) => {
            // Get the payment transaction
            const paymentTransaction = entry.transactions?.find(
              t => t.transactionId === payment._id.toString() &&
                t.transactionType === TransactionType.BALANCE_PAYMENT
            );

            const pendingAmount = paymentTransaction?.pendingAmount ?? 0;
            const hasOverpayment = pendingAmount < 0;
            const overpaymentAmount = hasOverpayment ? Math.abs(pendingAmount) : 0;

            const allPaymentsForEntry = await Payment.find({
              "entryList.entry": entry._id
            });

            let verifiedPaymentCount = 0;
            let unverifiedPaymentCount = 0;
            let rejectedPaymentCount = 0;
            let verifiedPayments: any[] = [];
            let totalVerifiedAmount = 0;

            for (const p of allPaymentsForEntry) {
              const latestPaymentStatus = p.statuses[p.statuses.length - 1]?.status;

              // Skip rejected payments - they don't count toward verification
              if (latestPaymentStatus === PaymentStatus.REJECTED) {
                rejectedPaymentCount++;
                continue;
              }

              const isThisPaymentVerified = latestPaymentStatus === PaymentStatus.VERIFIED;

              if (isThisPaymentVerified) {
                verifiedPaymentCount++;
                verifiedPayments.push(p);
                totalVerifiedAmount += p.amount;
              } else {
                unverifiedPaymentCount++;
              }
            }

            // Add the current payment to verified amount if it's being verified now
            if (!verifiedPayments.some(p => p._id.toString() === payment._id.toString())) {
              totalVerifiedAmount += amountPaid;
              verifiedPaymentCount++;
            }

            // Filter out REJECTED payments for verification check
            const relevantPayments = allPaymentsForEntry.filter(p => {
              const latestStatus = p.statuses[p.statuses.length - 1]?.status;
              return latestStatus !== PaymentStatus.REJECTED;
            });

            const allRelevantPaymentsVerified =
              relevantPayments.length > 0 &&
              relevantPayments.every(p =>
                p.statuses[p.statuses.length - 1]?.status === PaymentStatus.VERIFIED
              ) && unverifiedPaymentCount === 0;

            const isThisPaymentVerified = payment.statuses.some(s => s.status === PaymentStatus.VERIFIED);

            const initialFeeTransaction = entry.transactions?.find(
              t => t.transactionType === TransactionType.INITIAL_FEE
            );
            const entryFee = initialFeeTransaction?.pendingAmount || 0;

            // Check if total verified payments cover the entry fee
            const isEntryFullyPaid = totalVerifiedAmount >= entryFee;

            const remainingBalance = Math.max(0, entryFee - totalVerifiedAmount);

            // Get last transaction for later use
            const lastTransaction = entry.transactions?.[entry.transactions.length - 1];

            let finalEntryStatus: EntryStatus;

            // CORRECT LOGIC: Only set to VERIFIED if entry is fully paid
            if (allRelevantPaymentsVerified) {
              if (isEntryFullyPaid) {
                finalEntryStatus = EntryStatus.VERIFIED;
              } else {
                finalEntryStatus = EntryStatus.PAYMENT_VERIFIED;
              }
            } else {
              finalEntryStatus = EntryStatus.PAYMENT_VERIFIED;
            }

            const hasPaymentVerifiedForThisPayment = payment.referenceNumber
              ? entry.statuses.some(s =>
                s.status === EntryStatus.PAYMENT_VERIFIED &&
                s.reason?.includes(payment.referenceNumber as string)
              )
              : entry.statuses.some(s =>
                s.status === EntryStatus.PAYMENT_VERIFIED &&
                s.reason?.includes(payment._id.toString())
              );

            // Determine the appropriate reason message based on payment status
            let reasonMessage = "";

            if (finalEntryStatus === EntryStatus.VERIFIED) {
              // Entry is fully paid and verified
              if (verifiedPaymentCount > 1) {
                reasonMessage = `Entry fully paid after ${verifiedPaymentCount} verified payments. ` +
                  `This payment of ₱${amountPaid.toFixed(2)} (Ref: ${payment.referenceNumber}) ` +
                  `completed the payment. Total paid: ₱${totalVerifiedAmount.toFixed(2)}.`;
              } else {
                reasonMessage = `Payment verified and entry fully paid. ` +
                  `Amount: ₱${amountPaid.toFixed(2)} (Ref: ${payment.referenceNumber})`;
              }
            } else {
              // Entry is PAYMENT_VERIFIED (still has balance due)
              if (verifiedPaymentCount > 1) {
                reasonMessage = `Payment of ₱${amountPaid.toFixed(2)} (Ref: ${payment.referenceNumber}) verified. ` +
                  `Entry still has remaining balance of ₱${remainingBalance.toFixed(2)}. ` +
                  `Total paid so far: ₱${totalVerifiedAmount.toFixed(2)} out of ₱${entryFee.toFixed(2)}.`;
              } else {
                reasonMessage = `Payment of ₱${amountPaid.toFixed(2)} (Ref: ${payment.referenceNumber}) verified. ` +
                  `Entry still has remaining balance of ₱${remainingBalance.toFixed(2)}.`;
              }
            }

            // Only add PAYMENT_VERIFIED if it doesn't exist for this payment
            if (isThisPaymentVerified && !hasPaymentVerifiedForThisPayment) {
              entry.statuses.push({
                status: EntryStatus.PAYMENT_VERIFIED,
                date: new Date(),
                by: ctx.user,
                reason: reasonMessage,
              });
            }

            // Handle VERIFIED status if applicable
            if (allRelevantPaymentsVerified && isEntryFullyPaid) {
              const hasVerified = entry.statuses.some(s => s.status === EntryStatus.VERIFIED);

              if (!hasVerified) {
                entry.statuses = entry.statuses.filter(s => s.status !== EntryStatus.VERIFIED);

                entry.statuses.push({
                  status: EntryStatus.VERIFIED,
                  date: new Date(),
                  by: ctx.user,
                  reason: reasonMessage,
                });

                const playerIds = [
                  entry.connectedPlayer1,
                  entry.connectedPlayer2
                ].filter(Boolean)

                if (playerIds.length > 0) {
                  const jerseys = await jerseyModel.find({
                    player: { $in: playerIds },
                    tournament: entry.event.tournament._id
                  }).populate("player")

                  for (const jersey of jerseys) {
                    jersey.statuses.push({
                      status: JerseyStatus.PAID,
                      dateUpdated: new Date(),
                    })
                    await jersey.save()

                    try {
                      const Log = logsModel;
                      await Log.create({
                        user: ctx.user._id,
                        action: `Updated jersey status to PAID for player ${jersey.player?.firstName || ''} ${jersey.player?.lastName || ''} in entry ${entry.entryNumber}`,
                        metadata: {
                          entryNumber: entry.entryNumber,
                          jerseyId: jersey._id,
                          playerId: jersey.player?._id,
                          playerName: `${jersey.player?.firstName || ''} ${jersey.player?.lastName || ''}`.trim(),
                          jerseySize: jersey.size,
                          previousJerseyStatus: jersey.statuses[jersey.statuses.length - 2]?.status || "PENDING",
                          newJerseyStatus: JerseyStatus.PAID,
                          updatedBy: {
                            userId: ctx.user._id,
                            email: ctx.user.email,
                            name: ctx.user.name,
                          },
                          reason: `All payments verified for entry ${entry.entryNumber}`,
                          paymentReference: payment.referenceNumber,
                          isDoublesEntry: playerIds.length > 1
                        }
                      });
                    } catch (jerseyLogError) {
                      console.error("Failed to create jersey status log:", jerseyLogError);
                    }

                    const populatedJersey = await jerseyModel.findById(jersey._id)
                      .populate("player")
                      .populate("tournament")
                      .populate("statuses")

                    if (populatedJersey) {
                      pubsub.publish("JERSEY_CHANGED", {
                        jerseyChanged: {
                          type: "UPDATE",
                          jersey: populatedJersey
                        }
                      })
                    }
                  }
                }
              }
            } else {
              if (!allRelevantPaymentsVerified) {
                console.error(`Not all payments are verified (${unverifiedPaymentCount} unverified, ${rejectedPaymentCount} rejected)`);
              }
              if (!isEntryFullyPaid) {
                console.error(`Payment verified but entry still has balance of ₱${remainingBalance}`);
              }
            }

            try {
              const Log = logsModel;

              const player1Name = `${entry.player1Entry.firstName} ${entry.player1Entry.lastName}`;
              const player2Name = entry.player2Entry
                ? `${entry.player2Entry.firstName} ${entry.player2Entry.lastName}`
                : null;

              const eventTypeDisplay = entry.event.type === "SINGLES" ? "Singles" : "Doubles";
              const entryPreviousStatus = entry.statuses[entry.statuses.length - 2]?.status || "PENDING";

              await Log.create({
                user: ctx.user._id,
                action: `Updated ${eventTypeDisplay} entry ${entry.entryNumber} status to ${finalEntryStatus} via payment verification`,
                metadata: {
                  entryNumber: entry.entryNumber,
                  tournamentName: entry.event.tournament.name,
                  eventName: entry.event.name,
                  eventType: entry.event.type,
                  player1: player1Name,
                  player2: player2Name,
                  previousStatus: entryPreviousStatus,
                  newStatus: finalEntryStatus,
                  paymentReference: payment.referenceNumber,
                  paymentAmount: amountPaid,
                  isFullyPaid: isFullyPaid,
                  allPaymentsVerified: allRelevantPaymentsVerified,
                  isEntryFullyPaid: isEntryFullyPaid,
                  hasOverpayment: hasOverpayment,
                  overpaymentAmount: overpaymentAmount,
                  remainingBalance: remainingBalance,
                  totalVerifiedAmount: totalVerifiedAmount,
                  entryTotalFee: entryFee,
                  verifiedPaymentCount: verifiedPaymentCount,
                  unverifiedPaymentCount: unverifiedPaymentCount,
                  rejectedPaymentCount: rejectedPaymentCount,
                  totalPayments: allPaymentsForEntry.length,
                  updatedBy: {
                    userId: ctx.user._id,
                    email: ctx.user.email,
                    name: ctx.user.name,
                  },
                  notes: reasonMessage
                }
              });
            } catch (entryLogError) {
              console.error(`Failed to create log entry for entry ${entry.entryNumber}:`, entryLogError);
            }

            await entry.save();

            await transporter.sendMail({
              from: `"${entry?.event?.tournament?.name}" <${process.env.SMTP_USER}>`,
              to: [
                entry.player1Entry.email,
                entry.player2Entry?.email,
              ]
                .filter(Boolean)
                .join(", "),
              cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
              subject: isEntryFullyPaid
                ? `Entry Verified 🥳 | ${entry?.event?.tournament?.name}`
                : `Payment Verified (Balance: ₱${remainingBalance.toFixed(2)}) | ${entry?.event?.tournament?.name}`,
              html: await render(
                createElement(VerifiedEmail, {
                  entry: entry,
                  event: entry.event,
                  tournament: entry.event.tournament,
                  entryEventAmountDetails:
                    await entryResolvers.Query.entryEventAmountDetails(
                      _,
                      {
                        referenceNumber: `${entry.entryNumber}_${entry.entryKey}`,
                      },
                      ctx
                    ),
                })
              ),
            })

            const finalPendingAmount = lastTransaction?.pendingAmount ?? 0;
            const hasOverpaymentFinal = finalPendingAmount < 0;
            const totalExcessFinal = hasOverpaymentFinal ? Math.abs(finalPendingAmount) : 0;

            const totalPaid = entry.transactions
              ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT && t.amountChanged > 0)
              .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0;

            const totalRefundAmount = entry.transactions
              ?.filter(t => t.transactionType === TransactionType.REFUND_PAYMENT)
              .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

            const hasRefunds = totalRefundAmount > 0;

            pubsub.publish("ENTRY_CHANGED", {
              entryChanged: {
                type: finalEntryStatus === EntryStatus.VERIFIED ? "VERIFIED" : "PARTIALLY_PAID",
                entry: {
                  _id: entry._id,
                  dateUpdated: new Date(),
                  entryNumber: entry.entryNumber,
                  entryKey: entry.entryKey,
                  playerList: {
                    player1Name:
                      entry.player1Entry.firstName +
                      " " +
                      entry.player1Entry.lastName,
                    player2Name: entry.player2Entry
                      ? entry.player2Entry.firstName +
                      " " +
                      entry.player2Entry.lastName
                      : null,
                  },
                  eventName: entry.event.name,
                  tournamentName: entry.event.tournament.name,
                  club: entry.club,
                  isInSoftware: entry.isInSoftware,
                  isEarlyBird: entry.isEarlyBird,
                  currentStatus: finalEntryStatus,
                  hasOverpayment: hasOverpaymentFinal,
                  totalExcess: totalExcessFinal,
                  pendingAmount: finalPendingAmount,
                  latestPaymentAmount: amountPaid,
                  totalRefundAmount: totalRefundAmount,
                  hasRefunds: hasRefunds,
                  totalPaid: totalPaid,
                  transactions: entry.transactions,
                  paymentDetails: {
                    hasMultiplePayments: verifiedPaymentCount > 1,
                    verifiedPaymentCount: verifiedPaymentCount,
                    remainingBalance: remainingBalance,
                    isCompletingPayment: isEntryFullyPaid
                  }
                },
              },
            })
          })
        )

        return {
          ok: true,
          message: "Payment verified successfully",
        }
      } catch (error) {
        try {
          const Log = logsModel;
          await Log.create({
            user: ctx.user?._id || null,
            action: `Payment verification failed for payment ID: ${args._id}`,
            metadata: {
              paymentId: args._id,
              error: error instanceof Error ? error.message : String(error),
              timestamp: new Date(),
            }
          });
        } catch (logError) {
          console.error("Failed to create error log entry:", logError);
        }
        throw error;
      }
    }),

    transferPaymentToOtherEntry: compose(
      validateAuth({
        allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
      })
    )(async (_: any, args: { input: ITransferPaymentInput }, ctx: IContext) => {
      let originalEntriesDisplay = "";
      let newEntryNumbers: string[] = [];
      let newEntriesDisplay = "";
      let originalEntriesInfo: Array<{
        entryNumber: string;
        entryKey: string;
        fullReference: string;
        player1Name: string;
        player2Name: string | null;
        eventName: string;
        tournamentName: string;
      }> = [];

      try {
        const payment = await Payment.findById(args.input._id).populate("entryList.entry")

        if (!payment) {
          throw new GraphQLError("Payment not found", {
            extensions: { code: "NOT_FOUND" },
          })
        }

        // const currentStatus = payment.statuses[payment.statuses.length - 1]?.status
        // if (currentStatus !== PaymentStatus.SENT) {
        //   throw new GraphQLError("Only payments with SENT status can be transferred", {
        //     extensions: { code: "INVALID_OPERATION" },
        //   })
        // }

        newEntryNumbers = args.input.entryList.flatMap((e) => e.entry)

        const newEntries = await Entry.find({
          entryNumber: { $in: newEntryNumbers },
        }).populate([
          {
            path: "event",
            populate: { path: "tournament" },
          }
        ])

        const existingEntryNumbers = newEntries.map((e) => e.entryNumber)
        const missingEntryNumbers = newEntryNumbers.filter(
          (num) => !existingEntryNumbers.includes(num)
        )

        if (missingEntryNumbers.length > 0) {
          throw new GraphQLError(
            `Entries not found: ${missingEntryNumbers.join(", ")}`,
            {
              extensions: { code: "NOT_FOUND" },
            }
          )
        }

        const latestEntryStatuses = newEntries.map(
          (entry) => entry.statuses[entry.statuses.length - 1]?.status
        )

        const invalidEntries = newEntries.filter(
          (_, i) =>
            ![
              EntryStatus.PAYMENT_PENDING,
              EntryStatus.PAYMENT_PARTIALLY_PAID,
              EntryStatus.PAYMENT_VERIFIED,
            ].includes(latestEntryStatuses[i] as EntryStatus)
        )

        if (invalidEntries.length > 0) {
          throw new GraphQLError(
            `The following entries cannot receive payment due to their current status: [${invalidEntries
              .map((e) => e.entryNumber)
              .join(", ")}]`,
            {
              extensions: { code: "INVALID_OPERATION" },
            }
          )
        }

        const oldEntries = await Entry.find({
          _id: { $in: payment.entryList.map((e) => e.entry._id) },
        }).populate([
          {
            path: "event",
            populate: { path: "tournament" },
          },
        ])

        originalEntriesInfo = oldEntries.map(entry => ({
          entryNumber: entry.entryNumber,
          entryKey: entry.entryKey,
          fullReference: `${entry.entryNumber}_${entry.entryKey}`,
          player1Name: `${entry.player1Entry.firstName} ${entry.player1Entry.lastName}`,
          player2Name: entry.player2Entry ? `${entry.player2Entry.firstName} ${entry.player2Entry.lastName}` : null,
          eventName: entry.event.name,
          tournamentName: entry.event.tournament.name
        }))

        originalEntriesDisplay = originalEntriesInfo
          .map(e => e.entryNumber)
          .join(", ")

        newEntriesDisplay = newEntryNumbers.join(", ")

        try {
          const Log = logsModel;

          await Log.create({
            user: ctx.user._id,
            action: `Initiating payment transfer from entries: ${originalEntriesDisplay} to entries: ${newEntriesDisplay}`,
            metadata: {
              paymentId: payment._id,
              paymentReferenceNumber: payment.referenceNumber,
              payerName: payment.payerName,
              amount: payment.amount,
              fromEntries: originalEntriesInfo,
              toEntries: newEntryNumbers,
              transferInitiatedBy: {
                userId: ctx.user._id,
                email: ctx.user.email,
                name: ctx.user.name,
              },
              timestamp: new Date(),
              notes: `Payment transfer initiated: ${originalEntriesDisplay} → ${newEntriesDisplay}`
            }
          });

        } catch (logError) {
          console.error("Failed to create log entry for payment transfer initiation:", logError);
        }

        const getEntryStatusFromTransferStatus = (transferStatus: TransferEntryStatus): EntryStatus => {
          switch (transferStatus) {
            case TransferEntryStatus.PAYMENT_PENDING:
              return EntryStatus.PAYMENT_PENDING
            case TransferEntryStatus.PAYMENT_PARTIALLY_PAID:
              return EntryStatus.PAYMENT_PARTIALLY_PAID
            case TransferEntryStatus.VERIFIED:
              return EntryStatus.VERIFIED
            case TransferEntryStatus.REJECTED:
              return EntryStatus.REJECTED
            case TransferEntryStatus.CANCELLED:
              return EntryStatus.CANCELLED
            default:
              return EntryStatus.PAYMENT_PENDING
          }
        }

        const oldEntriesNewStatus = args.input.oldEntriesStatus
          ? getEntryStatusFromTransferStatus(args.input.oldEntriesStatus)
          : EntryStatus.PAYMENT_PENDING

        const allowedOldEntryStatuses = [
          TransferEntryStatus.PAYMENT_PENDING,
          TransferEntryStatus.PAYMENT_PARTIALLY_PAID,
          TransferEntryStatus.REJECTED,
          TransferEntryStatus.CANCELLED,
          TransferEntryStatus.VERIFIED
        ]

        if (args.input.oldEntriesStatus && !allowedOldEntryStatuses.includes(args.input.oldEntriesStatus)) {
          throw new GraphQLError(
            `Invalid status for old entries. Allowed statuses: ${allowedOldEntryStatuses.join(", ")}`,
            {
              extensions: { code: "INVALID_OPERATION" },
            }
          )
        }

        const removedAmountsByEntry: Record<string, number> = {};

        const transferRemarksText = args.input.remarks && args.input.remarks.length > 0
          ? ` Remarks: ${args.input.remarks.map(r => r.remark).join('; ')}`
          : '';


        await Promise.all(
          oldEntries.map(async (entry) => {
            const originalTransactionIndex = entry.transactions?.findIndex(
              (t) =>
                t.transactionId === payment._id.toString() &&
                t.transactionType === TransactionType.BALANCE_PAYMENT
            )

            if (originalTransactionIndex !== undefined && originalTransactionIndex !== -1) {
              const originalTransaction = entry.transactions?.[originalTransactionIndex]

              if (!originalTransaction) return

              const restoredPendingAmount = (originalTransaction?.pendingAmount ?? 0) +
                (originalTransaction?.amountChanged ?? 0)

              removedAmountsByEntry[entry.entryNumber] = originalTransaction.amountChanged || 0;

              if (entry.transactions) {
                entry.transactions.splice(originalTransactionIndex, 1)
              }

              if (entry.transactions && entry.transactions.length > 0) {
                const lastTransaction = entry.transactions[entry.transactions.length - 1]
                if (lastTransaction) {
                  lastTransaction.pendingAmount = Math.max(restoredPendingAmount, 0)
                }
              }

              const previousStatus = entry.statuses[entry.statuses.length - 1]?.status;

              entry.statuses.push({
                status: oldEntriesNewStatus,
                date: new Date(),
                by: ctx.user,
                reason: `Payment transferred to ${newEntriesDisplay} - The ₱${originalTransaction.amountChanged?.toFixed(2) || '0.00'} is removed. Entry status set to ${oldEntriesNewStatus}.`,
              })

              entry.statuses.push({
                status: oldEntriesNewStatus,
                date: new Date(Date.now() + 1),
                by: ctx.user,
                reason: `PAYMENT TRANSFERRED: ₱${originalTransaction.amountChanged?.toFixed(2) || '0.00'} was transferred from this entry to ${newEntriesDisplay}.${transferRemarksText}`,
              })

              await entry.save()

              try {
                const Log = logsModel;

                await Log.create({
                  user: ctx.user._id,
                  action: `Removed ₱${originalTransaction.amountChanged?.toFixed(2) || '0.00'} from entry ${entry.entryNumber} for transfer to ${newEntriesDisplay}`,
                  metadata: {
                    entryNumber: entry.entryNumber,
                    paymentReference: payment.referenceNumber,
                    paymentAmountRemoved: originalTransaction.amountChanged,
                    previousEntryStatus: previousStatus,
                    newEntryStatus: oldEntriesNewStatus,
                    restoredPendingAmount: restoredPendingAmount,
                    player1Name: `${entry.player1Entry.firstName} ${entry.player1Entry.lastName}`,
                    player2Name: entry.player2Entry ? `${entry.player2Entry.firstName} ${entry.player2Entry.lastName}` : null,
                    eventName: entry.event.name,
                    tournamentName: entry.event.tournament.name,
                    transferredToEntries: newEntryNumbers,
                    transferredBy: {
                      userId: ctx.user._id,
                      email: ctx.user.email,
                      name: ctx.user.name,
                    },
                    transferRemarks: args.input.remarks?.map(r => r.remark) || [],
                    notes: `Payment ₱${originalTransaction.amountChanged?.toFixed(2) || '0.00'} removed from ${entry.entryNumber} and transferred to: ${newEntriesDisplay}`
                  }
                });
              } catch (logError) {
                console.error(`Failed to create log entry for entry ${entry.entryNumber}:`, logError);
              }

              pubsub.publish("ENTRY_CHANGED", {
                entryChanged: {
                  type: "UPDATE",
                  entry: {
                    _id: entry._id,
                    dateUpdated: new Date(),
                    entryNumber: entry.entryNumber,
                    entryKey: entry.entryKey,
                    playerList: {
                      player1Name:
                        entry.player1Entry.firstName +
                        " " +
                        entry.player1Entry.lastName,
                      player2Name: entry.player2Entry
                        ? entry.player2Entry.firstName +
                        " " +
                        entry.player2Entry.lastName
                        : null,
                    },
                    eventName: (entry.event as any).name,
                    tournamentName: (entry.event as any).tournament?.name,
                    club: entry.club,
                    isInSoftware: entry.isInSoftware,
                    isEarlyBird: entry.isEarlyBird,
                    currentStatus: oldEntriesNewStatus,

                    hasOverpayment: false,
                    totalExcess: 0,

                    pendingAmount: restoredPendingAmount,

                    totalRefundAmount: entry.transactions
                      ?.filter(t => t.transactionType === TransactionType.REFUND_PAYMENT)
                      .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0,

                    hasRefunds: entry.transactions?.some(t => t.transactionType === TransactionType.REFUND_PAYMENT) || false,

                    totalPaid: entry.transactions
                      ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT && t.amountChanged > 0)
                      .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0,

                    latestPaymentAmount: 0,
                  },
                },
              })
            }
          })
        )

        // const entriesWithPending = newEntries.map((entry) => {
        //   const lastTransaction = entry.transactions?.[entry.transactions?.length - 1]
        //   const pendingAmount = lastTransaction?.pendingAmount ?? 0

        //   return {
        //     entry,
        //     pendingAmount,
        //     entryNumber: entry.entryNumber,
        //     entryKey: entry.entryKey,
        //   }
        // })

        // const totalPendingAmount = entriesWithPending.reduce(
        //   (sum, item) => sum + item.pendingAmount,
        //   0
        // )

        // const totalPaymentAmount = payment.amount
        // let remainingPayment = totalPaymentAmount

        // const sortedEntries = [...entriesWithPending].sort(
        //   (a, b) => b.pendingAmount - a.pendingAmount
        // )

        // const paymentDistribution: {
        //   entryId: Types.ObjectId
        //   entry: IEntry
        //   entryNumber: string
        //   entryKey: string
        //   amountPaid: number
        //   isFullyPaid: boolean
        //   newPendingAmount: number
        // }[] = []

        // for (const item of sortedEntries) {
        //   if (remainingPayment <= 0) break

        //   const amountForThisEntry = Math.min(remainingPayment, item.pendingAmount)
        //   const isFullyPaid = amountForThisEntry >= item.pendingAmount

        //   paymentDistribution.push({
        //     entryId: item.entry._id,
        //     entry: item.entry,
        //     entryNumber: item.entryNumber,
        //     entryKey: item.entryKey,
        //     amountPaid: amountForThisEntry,
        //     isFullyPaid,
        //     newPendingAmount: item.pendingAmount - amountForThisEntry,
        //   })

        //   remainingPayment -= amountForThisEntry
        // }

        // After getting entriesWithPending, update the payment distribution to handle overpayments
        const entriesWithPending = newEntries.map((entry) => {
          const lastTransaction = entry.transactions?.[entry.transactions?.length - 1]
          const pendingAmount = lastTransaction?.pendingAmount ?? 0

          return {
            entry,
            pendingAmount,
            entryNumber: entry.entryNumber,
            entryKey: entry.entryKey,
          }
        })

        const totalPendingAmount = entriesWithPending.reduce(
          (sum, item) => sum + item.pendingAmount,
          0
        )

        const totalPaymentAmount = payment.amount
        let remainingPayment = totalPaymentAmount

        const sortedEntries = [...entriesWithPending].sort(
          (a, b) => b.pendingAmount - a.pendingAmount
        )

        const paymentDistribution: {
          entryId: Types.ObjectId
          entry: IEntry
          entryNumber: string
          entryKey: string
          amountPaid: number
          isFullyPaid: boolean
          newPendingAmount: number
        }[] = []

        for (const item of sortedEntries) {
          if (remainingPayment <= 0) break

          const amountForThisEntry = Math.min(remainingPayment, item.pendingAmount)
          const isFullyPaid = amountForThisEntry >= item.pendingAmount

          const newPendingAmount = item.pendingAmount - amountForThisEntry

          paymentDistribution.push({
            entryId: item.entry._id,
            entry: item.entry,
            entryNumber: item.entryNumber,
            entryKey: item.entryKey,
            amountPaid: amountForThisEntry,
            isFullyPaid,
            newPendingAmount: newPendingAmount,
          })

          remainingPayment -= amountForThisEntry
        }

        const lastEntry = paymentDistribution[paymentDistribution.length - 1];
        if (lastEntry) {
          lastEntry.newPendingAmount -= remainingPayment;
          lastEntry.amountPaid += remainingPayment;
        }

        await Promise.all(
          paymentDistribution.map(async (dist) => {
            const thisEntry = dist.entry

            const newStatus = dist.newPendingAmount <= 0
              ? EntryStatus.PAYMENT_PAID
              : EntryStatus.PAYMENT_PARTIALLY_PAID

            const newTransaction = {
              transactionId: payment._id.toString(),
              transactionType: TransactionType.BALANCE_PAYMENT,
              pendingAmount: dist.newPendingAmount,
              amountChanged: dist.amountPaid,
              transactionDate: new Date(),
            }

            const previousStatus = thisEntry.statuses[thisEntry.statuses.length - 1]?.status;

            const updatedEntry = await Entry.findByIdAndUpdate(
              thisEntry._id,
              {
                $push: {
                  statuses: {
                    status: newStatus,
                    date: new Date(),
                    by: ctx.user,
                    reason: `Payment transferred - ₱${dist.amountPaid.toFixed(2)} originally from Entry ${originalEntriesDisplay}`,
                  },
                  transactions: newTransaction,
                },
              },
              {
                new: true,
                populate: {
                  path: "event",
                  populate: { path: "tournament" },
                },
              }
            )

            if (!updatedEntry) return

            try {
              const Log = logsModel;

              let fromEntriesText = "";
              if (originalEntriesInfo.length === 1) {
                fromEntriesText = originalEntriesInfo[0]?.entryNumber || "";
              } else {
                const totalRemoved = Object.values(removedAmountsByEntry).reduce((a, b) => a + b, 0);
                const percentage = totalRemoved > 0 ? (dist.amountPaid / totalRemoved) * 100 : 0;
                fromEntriesText = `${originalEntriesDisplay} (${percentage.toFixed(1)}% of total)`;
              }

              await Log.create({
                user: ctx.user._id,
                action: `Transferred ₱${dist.amountPaid.toFixed(2)} from ${fromEntriesText} to entry ${updatedEntry.entryNumber}`,
                metadata: {
                  entryNumber: updatedEntry.entryNumber,
                  paymentReference: payment.referenceNumber,
                  paymentAmount: dist.amountPaid,
                  isFullyPaid: dist.isFullyPaid,
                  previousEntryStatus: previousStatus,
                  newEntryStatus: newStatus,
                  newPendingAmount: dist.newPendingAmount,
                  player1Name: `${updatedEntry.player1Entry.firstName} ${updatedEntry.player1Entry.lastName}`,
                  player2Name: updatedEntry.player2Entry ? `${updatedEntry.player2Entry.firstName} ${updatedEntry.player2Entry.lastName}` : null,
                  eventName: updatedEntry.event.name,
                  tournamentName: updatedEntry.event.tournament.name,
                  transferredFrom: {
                    entries: originalEntriesInfo.map(e => e.entryNumber),
                    amounts: removedAmountsByEntry,
                    totalTransferred: payment.amount
                  },
                  transferredTo: {
                    entryNumber: updatedEntry.entryNumber,
                    player1Name: `${updatedEntry.player1Entry.firstName} ${updatedEntry.player1Entry.lastName}`,
                    fullReference: `${updatedEntry.entryNumber}_${updatedEntry.entryKey}`,
                    amountReceived: dist.amountPaid
                  },
                  transferredBy: {
                    userId: ctx.user._id,
                    email: ctx.user.email,
                    name: ctx.user.name,
                  },
                  notes: `₱${dist.amountPaid.toFixed(2)} transferred from ${fromEntriesText} to ${updatedEntry.entryNumber}`
                }
              });
            } catch (logError) {
              console.error(`Failed to create log entry for new entry ${updatedEntry.entryNumber}:`, logError);
            }

            const hasOverpayment = dist.newPendingAmount < 0;
            const totalExcess = hasOverpayment ? Math.abs(dist.newPendingAmount) : 0

            pubsub.publish("ENTRY_CHANGED", {
              entryChanged: {
                type: "UPDATE",
                entry: {
                  _id: updatedEntry._id,
                  dateUpdated: new Date(),
                  entryNumber: updatedEntry.entryNumber,
                  entryKey: updatedEntry.entryKey,
                  playerList: {
                    player1Name:
                      updatedEntry.player1Entry.firstName +
                      " " +
                      updatedEntry.player1Entry.lastName,
                    player2Name: updatedEntry.player2Entry
                      ? updatedEntry.player2Entry.firstName +
                      " " +
                      updatedEntry.player2Entry.lastName
                      : null,
                  },
                  eventName: (updatedEntry.event as any).name,
                  tournamentName: (updatedEntry.event as any).tournament?.name,
                  club: updatedEntry.club,
                  isInSoftware: updatedEntry.isInSoftware,
                  isEarlyBird: updatedEntry.isEarlyBird,
                  currentStatus: newStatus,
                  hasOverpayment: hasOverpayment,
                  totalExcess: totalExcess,
                },
              },
            })
          })
        )

        const updatedEntryList = args.input.entryList.map(entryListInput => {
          const entryIdsInGroup = newEntries
            .filter(entry => entryListInput.entry.includes(entry.entryNumber))
            .map(entry => entry._id)

          const isGroupFullyPaid = paymentDistribution
            .filter(dist => entryListInput.entry.includes(dist.entryNumber))
            .every(dist => dist.isFullyPaid)

          return {
            entry: entryIdsInGroup,
            isFullyPaid: isGroupFullyPaid
          }
        })


        const updatedPayment = await Payment.findByIdAndUpdate(
          payment._id,
          {
            entryList: updatedEntryList,
            $push: {
              statuses: {
                status: PaymentStatus.SENT,
                date: new Date(),
                by: ctx.user,
                reason: `Payment transferred from ${originalEntriesDisplay} to ${newEntriesDisplay}. Old entries set to ${oldEntriesNewStatus}.`,
              },
              ...(args.input.remarks && args.input.remarks.length > 0 && {
                remarks: args.input.remarks.map(remark => ({
                  ...remark,
                  by: ctx.user
                }))
              }),
            },
          },
          { new: true }
        ).populate("entryList.entry")

        // const transferRemark = {
        //   remark: `🔄 TRANSFERRED: Payment of ₱${payment.amount.toFixed(2)} moved from ${originalEntriesDisplay} to ${newEntriesDisplay}. Original entries status set to ${oldEntriesNewStatus}.${args.input.remarks && args.input.remarks.length > 0 ? ` User remarks: ${args.input.remarks.map(r => r.remark).join('; ')}` : ''}`,
        //   date: new Date(),
        //   by: ctx.user._id
        // };

        // await Payment.findByIdAndUpdate(
        //   payment._id,
        //   {
        //     $push: {
        //       remarks: transferRemark
        //     }
        //   }
        // )


        if (!updatedPayment) {
          throw new GraphQLError("Failed to update payment", {
            extensions: { code: "INTERNAL_ERROR" },
          })
        }

        try {
          const Log = logsModel;

          const newEntriesInfo = newEntries.map(entry => ({
            entryNumber: entry.entryNumber,
            player1Name: `${entry.player1Entry.firstName} ${entry.player1Entry.lastName}`,
            player2Name: entry.player2Entry ? `${entry.player2Entry.firstName} ${entry.player2Entry.lastName}` : null,
            eventName: entry.event.name,
            tournamentName: entry.event.tournament.name
          }));

          const transferSummary = paymentDistribution.map(dist => {
            const newEntry = newEntriesInfo.find(e => e.entryNumber === dist.entryNumber);
            return {
              fromEntries: originalEntriesDisplay,
              toEntry: dist.entryNumber,
              amount: dist.amountPaid,
              isFullyPaid: dist.isFullyPaid,
              playerTransferredTo: newEntry?.player1Name || "Unknown"
            };
          });

          await Log.create({
            user: ctx.user._id,
            action: `Transferred payment ${payment.referenceNumber} (₱${payment.amount.toFixed(2)}) from ${originalEntriesDisplay} to ${newEntriesDisplay}`,
            metadata: {
              paymentId: payment._id,
              paymentReferenceNumber: payment.referenceNumber,
              payerName: payment.payerName,
              amount: payment.amount,
              fromEntries: originalEntriesInfo,
              toEntries: newEntriesInfo,
              transferSummary: transferSummary,
              oldEntriesNewStatus: oldEntriesNewStatus,
              paymentDistribution: paymentDistribution.map(dist => ({
                entryNumber: dist.entryNumber,
                amountPaid: dist.amountPaid,
                isFullyPaid: dist.isFullyPaid,
                newPendingAmount: dist.newPendingAmount,
                percentageOfPayment: (dist.amountPaid / payment.amount * 100).toFixed(1) + '%'
              })),
              transferredBy: {
                userId: ctx.user._id,
                email: ctx.user.email,
                name: ctx.user.name,
              },
              timestamp: new Date(),
              notes: `₱${payment.amount.toFixed(2)} transferred: ${originalEntriesDisplay} → ${newEntriesDisplay}`
            }
          });

        } catch (logError) {
          console.error("Failed to create log entry for successful payment transfer:", logError);
        }

        pubsub.publish(SUB_TRIGGER, {
          paymentChanged: {
            type: "TRANSFER",
            payments: [
              {
                _id: updatedPayment._id,
                payerName: updatedPayment.payerName,
                referenceNumber: updatedPayment.referenceNumber,
                amount: updatedPayment.amount,
                method: updatedPayment.method,
                paymentDate: updatedPayment.paymentDate,
                currentStatus: PaymentStatus.SENT,
                entries: newEntries.map((entry) => entry.entryNumber).join(", "),
              },
            ],
          },
        })

        return {
          ok: true,
          message: `₱${payment.amount.toFixed(2)} successfully transferred from ${originalEntriesDisplay} to ${newEntriesDisplay}. Original entries set to ${oldEntriesNewStatus}.`,
        }
      } catch (error) {
        try {
          const Log = logsModel;

          await Log.create({
            user: ctx.user?._id || null,
            action: `Payment transfer failed: ${originalEntriesDisplay || args.input._id} → ${newEntryNumbers?.join(", ") || "unknown entries"}`,
            metadata: {
              paymentId: args.input._id,
              error: error instanceof Error ? error.message : String(error),
              errorStack: error instanceof Error ? error.stack : undefined,
              timestamp: new Date(),
              attemptedTransfer: {
                from: originalEntriesDisplay || args.input._id,
                to: newEntryNumbers?.join(", ") || "unknown entries"
              },
              transferredBy: ctx.user ? {
                userId: ctx.user._id,
                email: ctx.user.email,
                name: ctx.user.name,
              } : null,
              notes: "Payment transfer process failed"
            }
          });
        } catch (logError) {
          console.error("Failed to create error log entry for payment transfer:", logError);
        }

        throw error
      }
    }),

    // rejectPayment: compose(
    //   validateAuth({
    //     allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
    //   })
    // )(async (_: any, args: { _id: string; reason?: string }, ctx: IContext) => {
    //   try {
    //     const payment = await Payment.findById(args._id).populate(
    //       "entryList.entry"
    //     )
    //     if (!payment)
    //       throw new GraphQLError("Payment not found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })

    //     const previousStatus = payment.statuses[payment.statuses.length - 1]?.status;
    //     const newStatus = args.reason == "DUPLICATE" ? PaymentStatus.DUPLICATE : PaymentStatus.REJECTED;

    //     // Log payment rejection
    //     try {
    //       const Log = logsModel;

    //       const entryNumbers = payment.entryList.map(e => e.entry.entryNumber).join(", ");
    //       const entryDetails = payment.entryList.map(e => ({
    //         entryNumber: e.entry.entryNumber,
    //         player1Name: `${e.entry.player1Entry.firstName} ${e.entry.player1Entry.lastName}`,
    //         player2Name: e.entry.player2Entry ? `${e.entry.player2Entry.firstName} ${e.entry.player2Entry.lastName}` : null
    //       }));

    //       await Log.create({
    //         user: ctx.user._id,
    //         action: `${args.reason == "DUPLICATE" ? "Marked as duplicate" : "Rejected"} payment ${payment.referenceNumber} for entries: ${entryNumbers}`,
    //         metadata: {
    //           paymentId: payment._id,
    //           paymentReferenceNumber: payment.referenceNumber,
    //           payerName: payment.payerName,
    //           amount: payment.amount,
    //           paymentMethod: payment.method,
    //           paymentDate: payment.paymentDate,
    //           previousStatus: previousStatus,
    //           newStatus: newStatus,
    //           rejectionReason: args.reason || "Payment details did not meet requirements",
    //           rejectedBy: {
    //             userId: ctx.user._id,
    //             email: ctx.user.email,
    //             name: ctx.user.name,
    //           },
    //           entries: entryDetails,
    //           totalEntries: payment.entryList.length,
    //           timestamp: new Date(),
    //           notes: `Payment ${args.reason == "DUPLICATE" ? "marked as duplicate" : "rejected"} by accounting/admin`
    //         }
    //       });

    //       console.log(`✓ Log created for payment ${args.reason == "DUPLICATE" ? "duplicate marking" : "rejection"} ${payment.referenceNumber} by ${ctx.user.email}`);
    //     } catch (logError) {
    //       console.error("Failed to create log entry for payment rejection:", logError);
    //     }

    //     payment.statuses.push({
    //       status: newStatus,
    //       date: new Date(),
    //       by: ctx.user,
    //       reason:
    //         args.reason ||
    //         `Payment details did not meet the requirements. | Payment Reference No.: ${payment.referenceNumber}`,
    //     })
    //     await payment.save()

    //     const entryIds = payment.entryList.map((e) => e.entry._id)
    //     const existingEntries = await Entry.find({
    //       _id: { $in: entryIds },
    //     }).populate([
    //       {
    //         path: "event",
    //         populate: { path: "tournament" },
    //       },
    //     ])

    //     pubsub.publish(SUB_TRIGGER, {
    //       paymentChanged: {
    //         type: "UPDATE",
    //         payment: {
    //           _id: payment._id,
    //           payerName: payment.payerName,
    //           referenceNumber: payment.referenceNumber,
    //           amount: payment.amount,
    //           method: payment.method,
    //           paymentDate: payment.paymentDate,
    //           currentStatus: newStatus,
    //           entries: existingEntries
    //             .map((entry) => entry.entryNumber)
    //             .join(", "),
    //         },
    //       },
    //     })

    //     const tournament = existingEntries[0]?.event?.tournament
    //     const allPlayersEmails = existingEntries
    //       .flatMap((entry) => [
    //         entry.player1Entry.email,
    //         entry.player2Entry?.email,
    //       ])
    //       .filter(
    //         (email, index, self) => email && self.indexOf(email) === index
    //       )

    //     await transporter.sendMail({
    //       from: `"${tournament?.name}" <${process.env.SMTP_USER}>`,
    //       to: allPlayersEmails.filter(Boolean).join(", "),
    //       cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
    //       subject: `${tournament?.name} | Payment Rejected`,
    //       html: await render(
    //         createElement(PaymentRejectedEmail, {
    //           payment,
    //           entries: existingEntries,
    //           tournament: tournament as ITournament,
    //         })
    //       ),
    //     })

    //     await Promise.all(
    //       payment.entryList.map(async (e) => {
    //         const entry = await Entry.findById(e.entry._id).populate({
    //           path: "event",
    //           populate: { path: "tournament" },
    //         })
    //         if (!entry) return

    //         // Find the payment transaction
    //         const paymentTransactionIndex = entry.transactions?.findIndex(
    //           t => t.transactionId === payment._id.toString() &&
    //             t.transactionType === TransactionType.BALANCE_PAYMENT
    //         )

    //         if (paymentTransactionIndex === undefined || paymentTransactionIndex === -1) return;

    //         const paymentTransaction = entry.transactions?.[paymentTransactionIndex];
    //         if (!paymentTransaction) return;

    //         const amountPaid = paymentTransaction.amountChanged || 0;
    //         const currentPendingAmount = paymentTransaction.pendingAmount || 0;

    //         // Find the status before PAYMENT_PAID to revert to
    //         const paidStatusIndex = entry.statuses.findIndex(
    //           s => s.status === "PAYMENT_PAID"
    //         )

    //         // Get the status before PAYMENT_PAID
    //         const statusBeforePaid = paidStatusIndex > 0
    //           ? entry.statuses[paidStatusIndex - 1]?.status
    //           : EntryStatus.PAYMENT_PENDING

    //         // Calculate the restored pending amount (what the pending amount was before this payment)
    //         const restoredPendingAmount = currentPendingAmount + amountPaid;

    //         // Create timestamps with slight delay to ensure order
    //         const rejectTimestamp = new Date();
    //         const balanceTimestamp = new Date(rejectTimestamp.getTime() + 1000); // Add 1 second later

    //         // Update the existing BALANCE_PAYMENT transaction to show it was rejected
    //         // We'll set its pendingAmount to the restored value and amountChanged to 0
    //         if (entry.transactions && entry.transactions[paymentTransactionIndex]) {
    //           entry.transactions[paymentTransactionIndex].pendingAmount = restoredPendingAmount;
    //           entry.transactions[paymentTransactionIndex].amountChanged = 0;
    //           entry.markModified('transactions');
    //         }

    //         // Add REFUND_PAYMENT transaction to track that money needs to be returned
    //         await Entry.findByIdAndUpdate(
    //           entry._id,
    //           {
    //             $push: {
    //               transactions: {
    //                 transactionId: payment._id.toString(),
    //                 transactionType: TransactionType.REFUND_PAYMENT,
    //                 pendingAmount: restoredPendingAmount,
    //                 amountChanged: -amountPaid, // Negative because it's money going out
    //                 transactionDate: rejectTimestamp,
    //               }
    //             }
    //           }
    //         );

    //         // Add statuses
    //         const statusUpdates = [
    //           {
    //             status: EntryStatus.PAYMENT_REJECTED,
    //             date: rejectTimestamp,
    //             by: ctx.user,
    //             reason: `Payment of ₱${amountPaid.toFixed(2)} rejected - Ref: ${payment.referenceNumber}`,
    //           },
    //           {
    //             status: statusBeforePaid || EntryStatus.PAYMENT_PENDING,
    //             date: balanceTimestamp,
    //             by: ctx.user,
    //             reason: `Payment rejected - reverted to ${statusBeforePaid || 'PAYMENT_PENDING'}. Payment Ref: ${payment.referenceNumber}`,
    //           }
    //         ];

    //         // If there was an overpayment (negative pending amount), we need to handle it
    //         if (currentPendingAmount < 0) {
    //           // This means the payment created an overpayment/excess
    //           // We need to add a BALANCE_PAYMENT transaction to zero it out
    //           await Entry.findByIdAndUpdate(
    //             entry._id,
    //             {
    //               $push: {
    //                 transactions: {
    //                   transactionId: payment._id.toString(),
    //                   transactionType: TransactionType.BALANCE_PAYMENT,
    //                   pendingAmount: 0,
    //                   amountChanged: Math.abs(currentPendingAmount), // Remove the excess
    //                   transactionDate: balanceTimestamp,
    //                 }
    //               }
    //             }
    //           );

    //           statusUpdates.push({
    //             status: statusBeforePaid || EntryStatus.PAYMENT_PENDING,
    //             date: new Date(balanceTimestamp.getTime() + 1000),
    //             by: ctx.user,
    //             reason: `Overpayment of ₱${Math.abs(currentPendingAmount).toFixed(2)} removed due to payment rejection.`,
    //           });
    //         }

    //         // Add all statuses
    //         await Entry.findByIdAndUpdate(
    //           entry._id,
    //           {
    //             $push: {
    //               statuses: { $each: statusUpdates }
    //             }
    //           }
    //         );

    //         // Fetch the updated entry for publishing
    //         const updatedEntry = await Entry.findById(entry._id).populate({
    //           path: "event",
    //           populate: { path: "tournament" },
    //         });

    //         if (!updatedEntry) return;

    //         // Log entry status change
    //         try {
    //           const Log = logsModel;
    //           const player1Name = `${entry.player1Entry.firstName} ${entry.player1Entry.lastName}`;
    //           const player2Name = entry.player2Entry
    //             ? `${entry.player2Entry.firstName} ${entry.player2Entry.lastName}`
    //             : null;

    //           await Log.create({
    //             user: ctx.user._id,
    //             action: `Updated entry ${entry.entryNumber} status due to payment rejection - refund of ₱${amountPaid.toFixed(2)} required`,
    //             metadata: {
    //               entryNumber: entry.entryNumber,
    //               paymentReference: payment.referenceNumber,
    //               paymentAmount: amountPaid,
    //               paymentStatus: newStatus,
    //               entryPreviousStatus: statusBeforePaid,
    //               entryNewStatus: EntryStatus.PAYMENT_REJECTED,
    //               entryRevertedStatus: statusBeforePaid || EntryStatus.PAYMENT_PENDING,
    //               refundAmount: amountPaid,
    //               player1Name: player1Name,
    //               player2Name: player2Name,
    //               eventName: entry.event.name,
    //               tournamentName: entry.event.tournament.name,
    //               isFullyPaidEntry: e.isFullyPaid,
    //               rejectedBy: {
    //                 userId: ctx.user._id,
    //                 email: ctx.user.email,
    //                 name: ctx.user.name,
    //               },
    //               notes: `Payment rejected - refund of ₱${amountPaid.toFixed(2)} required. Reverted to ${statusBeforePaid || 'PAYMENT_PENDING'}`
    //             }
    //           });
    //         } catch (logError) {
    //           console.error(`Failed to create log entry for entry ${entry.entryNumber}:`, logError);
    //         }

    //         // Calculate financial fields for publishing
    //         const lastTransaction = updatedEntry.transactions?.[updatedEntry.transactions.length - 1];
    //         const finalPendingAmount = lastTransaction?.pendingAmount ?? 0;
    //         const hasOverpayment = finalPendingAmount < 0;
    //         const totalExcess = hasOverpayment ? Math.abs(finalPendingAmount) : 0;

    //         const totalPaid = updatedEntry.transactions
    //           ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT && t.amountChanged > 0)
    //           .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0;

    //         const totalRefundAmount = updatedEntry.transactions
    //           ?.filter(t => t.transactionType === TransactionType.REFUND_PAYMENT)
    //           .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

    //         const hasRefunds = totalRefundAmount > 0;

    //         // Determine current status
    //         const currentStatus = updatedEntry.statuses[updatedEntry.statuses.length - 1]?.status || "PENDING";

    //         pubsub.publish("ENTRY_CHANGED", {
    //           entryChanged: {
    //             type: "REJECT",
    //             entry: {
    //               _id: updatedEntry._id,
    //               dateUpdated: new Date(),
    //               entryNumber: updatedEntry.entryNumber,
    //               entryKey: updatedEntry.entryKey,
    //               playerList: {
    //                 player1Name:
    //                   updatedEntry.player1Entry.firstName +
    //                   " " +
    //                   updatedEntry.player1Entry.lastName,
    //                 player2Name: updatedEntry.player2Entry
    //                   ? updatedEntry.player2Entry.firstName +
    //                   " " +
    //                   updatedEntry.player2Entry.lastName
    //                   : null,
    //               },
    //               eventName: updatedEntry.event.name,
    //               tournamentName: updatedEntry.event.tournament.name,
    //               club: updatedEntry.club,
    //               isInSoftware: updatedEntry.isInSoftware,
    //               isEarlyBird: updatedEntry.isEarlyBird,
    //               currentStatus: currentStatus,
    //               hasOverpayment: hasOverpayment,
    //               totalExcess: totalExcess,
    //               pendingAmount: finalPendingAmount,
    //               latestPaymentAmount: amountPaid,
    //               totalRefundAmount: totalRefundAmount,
    //               hasRefunds: hasRefunds,
    //               totalPaid: totalPaid,
    //             },
    //           },
    //         });
    //       })
    //     );

    //     return {
    //       ok: true,
    //       message: `Payment ${args.reason == "DUPLICATE" ? "marked as duplicate" : "rejected"} successfully. ${args.reason !== "DUPLICATE" ? "Refund transaction created." : ""}`,
    //     };
    //   } catch (error) {
    //     // Log rejection error
    //     try {
    //       const Log = logsModel;

    //       await Log.create({
    //         user: ctx.user?._id || null,
    //         action: `Payment ${args.reason == "DUPLICATE" ? "duplicate marking" : "rejection"} failed for payment ID: ${args._id}`,
    //         metadata: {
    //           paymentId: args._id,
    //           error: error instanceof Error ? error.message : String(error),
    //           errorStack: error instanceof Error ? error.stack : undefined,
    //           timestamp: new Date(),
    //           rejectedBy: ctx.user ? {
    //             userId: ctx.user._id,
    //             email: ctx.user.email,
    //             name: ctx.user.name,
    //           } : null,
    //           notes: `Payment ${args.reason == "DUPLICATE" ? "duplicate marking" : "rejection"} process failed`
    //         }
    //       });
    //     } catch (logError) {
    //       console.error("Failed to create error log entry for payment rejection:", logError);
    //     }

    //     throw error;
    //   }
    // }),

    rejectPayment: compose(
      validateAuth({
        allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
      })
    )(async (_: any, args: {
      _id: string;
      reason?: string;
      refundAmount?: number;
    }, ctx: IContext) => {
      try {
        const payment = await Payment.findById(args._id).populate(
          "entryList.entry"
        )
        if (!payment)
          throw new GraphQLError("Payment not found", {
            extensions: { code: "NOT_FOUND" },
          })

        const previousStatus = payment.statuses[payment.statuses.length - 1]?.status;
        const newStatus = args.reason == "DUPLICATE" ? PaymentStatus.DUPLICATE : PaymentStatus.REJECTED;

        // Determine if this is a partial refund
        const isPartialRefund = args.refundAmount && args.refundAmount < payment.amount;
        const refundAmount = args.refundAmount || payment.amount;
        const keptAmount = isPartialRefund ? payment.amount - refundAmount : 0;

        // Log payment rejection
        try {
          const Log = logsModel;
          const entryNumbers = payment.entryList.map(e => e.entry.entryNumber).join(", ");

          await Log.create({
            user: ctx.user._id,
            action: isPartialRefund
              ? `Partial refund of ₱${refundAmount.toFixed(2)} processed for payment ${payment.referenceNumber} (kept ₱${keptAmount.toFixed(2)})`
              : `${args.reason == "DUPLICATE" ? "Marked as duplicate" : "Rejected"} payment ${payment.referenceNumber}`,
            metadata: {
              paymentId: payment._id,
              paymentReferenceNumber: payment.referenceNumber,
              payerName: payment.payerName,
              originalAmount: payment.amount,
              refundAmount: refundAmount,
              keptAmount: keptAmount,
              isPartialRefund: isPartialRefund,
            }
          });
        } catch (logError) {
          console.error("Failed to create log entry:", logError);
        }

        payment.statuses.push({
          status: newStatus,
          date: new Date(),
          by: ctx.user,
          reason: isPartialRefund
            ? `Partial refund of ₱${refundAmount.toFixed(2)} processed. ₱${keptAmount.toFixed(2)} kept as valid payment. | Payment Ref: ${payment.referenceNumber}`
            : args.reason || `Payment rejected. | Payment Ref: ${payment.referenceNumber}`,
        })
        await payment.save()

        const entryIds = payment.entryList.map((e) => e.entry._id)
        const existingEntries = await Entry.find({
          _id: { $in: entryIds },
        }).populate([
          {
            path: "event",
            populate: { path: "tournament" },
          },
        ])

        pubsub.publish(SUB_TRIGGER, {
          paymentChanged: {
            type: "UPDATE",
            payment: {
              _id: payment._id,
              payerName: payment.payerName,
              referenceNumber: payment.referenceNumber,
              amount: payment.amount,
              method: payment.method,
              paymentDate: payment.paymentDate,
              currentStatus: newStatus,
              entries: existingEntries
                .map((entry) => entry.entryNumber)
                .join(", "),
            },
          },
        })

        await Promise.all(
          payment.entryList.map(async (e) => {
            const entry = await Entry.findById(e.entry._id).populate({
              path: "event",
              populate: { path: "tournament" },
            })
            if (!entry) return

            // Find the payment transaction
            const paymentTransactionIndex = entry.transactions?.findIndex(
              t => t.transactionId === payment._id.toString() &&
                t.transactionType === TransactionType.BALANCE_PAYMENT
            )

            if (paymentTransactionIndex === undefined || paymentTransactionIndex === -1) return;

            const paymentTransaction = entry.transactions?.[paymentTransactionIndex];
            if (!paymentTransaction) return;

            const originalAmountPaid = paymentTransaction.amountChanged || 0;
            const currentPendingAmount = paymentTransaction.pendingAmount || 0;

            // Calculate proportional amounts based on total payment distribution
            const refundRatio = refundAmount / payment.amount;
            const entryRefundAmount = originalAmountPaid * refundRatio;
            const entryKeptAmount = originalAmountPaid - entryRefundAmount;

            // ============= FIXED: Calculate correct pending amount =============
            // Get the entry fee (initial pending amount from the first transaction)
            const initialFeeTransaction = entry.transactions?.find(
              t => t.transactionType === TransactionType.INITIAL_FEE
            );
            const entryFee = initialFeeTransaction?.pendingAmount || 0;

            // Calculate total verified payments (excluding this rejected one)
            const allPayments = await Payment.find({
              "entryList.entry": entry._id,
              _id: { $ne: payment._id } // Exclude current payment
            });

            // Calculate total from all non-rejected payments (SENT, VERIFIED, etc.)
            const totalValidPayments = allPayments
              .filter(p => {
                const latestStatus = p.statuses[p.statuses.length - 1]?.status;
                // Include all payments that are not REJECTED
                return latestStatus !== PaymentStatus.REJECTED;
              })
              .reduce((sum, p) => sum + p.amount, 0);

            // New pending amount = Entry fee - total valid payments
            const newPendingAmount = Math.max(0, entryFee - totalValidPayments);
            // ================================================================

            // Find the status before PAYMENT_PAID to revert to
            const paidStatusIndex = entry.statuses.findIndex(
              s => s.status === "PAYMENT_PAID"
            )

            // Get the status before PAYMENT_PAID
            const statusBeforePaid = paidStatusIndex > 0
              ? entry.statuses[paidStatusIndex - 1]?.status
              : EntryStatus.PAYMENT_PENDING

            // Create timestamps with slight delay to ensure order
            const rejectTimestamp = new Date();
            const balanceTimestamp = new Date(rejectTimestamp.getTime() + 1000);

            // ============= FIXED: Update the existing transaction =============
            // Remove the BALANCE_PAYMENT transaction entirely since it's rejected
            if (entry.transactions && entry.transactions[paymentTransactionIndex]) {
              // Remove the transaction from the array
              entry.transactions.splice(paymentTransactionIndex, 1);
              entry.markModified('transactions');
            }
            // ================================================================

            // Add REFUND_PAYMENT transaction for the refunded portion
            await Entry.findByIdAndUpdate(
              entry._id,
              {
                $push: {
                  transactions: {
                    transactionId: payment._id.toString(),
                    transactionType: TransactionType.REFUND_PAYMENT,
                    pendingAmount: newPendingAmount,
                    amountChanged: -entryRefundAmount, // Negative for refund
                    transactionDate: rejectTimestamp,
                  }
                }
              }
            );

            // Determine the new status based on the updated pending amount
            let newEntryStatus: EntryStatus;
            if (newPendingAmount <= 0) {
              newEntryStatus = EntryStatus.PAYMENT_PAID;
            } else {
              newEntryStatus = EntryStatus.PAYMENT_PARTIALLY_PAID;
            }

            // Add statuses
            const statusUpdates = [
              {
                status: EntryStatus.PAYMENT_REJECTED,
                date: rejectTimestamp,
                by: ctx.user,
                reason: isPartialRefund
                  ? `Partial refund of ₱${entryRefundAmount.toFixed(2)} processed. ₱${entryKeptAmount.toFixed(2)} kept as valid payment. Ref: ${payment.referenceNumber}`
                  : `Payment of ₱${originalAmountPaid.toFixed(2)} rejected - Ref: ${payment.referenceNumber}`,
              },
              {
                status: newEntryStatus,
                date: balanceTimestamp,
                by: ctx.user,
                reason: isPartialRefund
                  ? `Partial refund processed - new pending amount: ₱${newPendingAmount.toFixed(2)} (based on verified payments)`
                  : `Payment rejected - new pending amount: ₱${newPendingAmount.toFixed(2)} (based on verified payments)`,
              }
            ];

            // Add all statuses
            await Entry.findByIdAndUpdate(
              entry._id,
              {
                $push: {
                  statuses: { $each: statusUpdates }
                }
              }
            );

            // Fetch the updated entry for publishing
            const updatedEntry = await Entry.findById(entry._id).populate({
              path: "event",
              populate: { path: "tournament" },
            });

            if (!updatedEntry) return;

            // Calculate financial fields for publishing
            const lastTransaction = updatedEntry.transactions?.[updatedEntry.transactions.length - 1];
            const finalPendingAmount = lastTransaction?.pendingAmount ?? 0;
            const hasOverpayment = finalPendingAmount < 0;
            const totalExcess = hasOverpayment ? Math.abs(finalPendingAmount) : 0;

            const totalPaid = updatedEntry.transactions
              ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT && t.amountChanged > 0)
              .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0;

            const totalRefundAmount = updatedEntry.transactions
              ?.filter(t => t.transactionType === TransactionType.REFUND_PAYMENT)
              .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

            const hasRefunds = totalRefundAmount > 0;
            const currentStatus = updatedEntry.statuses[updatedEntry.statuses.length - 1]?.status || "PENDING";

            pubsub.publish("ENTRY_CHANGED", {
              entryChanged: {
                type: newEntryStatus === EntryStatus.PAYMENT_PAID ? "PAID" : "PARTIALLY_PAID",
                entry: {
                  _id: updatedEntry._id,
                  dateUpdated: new Date(),
                  entryNumber: updatedEntry.entryNumber,
                  entryKey: updatedEntry.entryKey,
                  playerList: {
                    player1Name:
                      updatedEntry.player1Entry.firstName +
                      " " +
                      updatedEntry.player1Entry.lastName,
                    player2Name: updatedEntry.player2Entry
                      ? updatedEntry.player2Entry.firstName +
                      " " +
                      updatedEntry.player2Entry.lastName
                      : null,
                  },
                  eventName: updatedEntry.event.name,
                  tournamentName: updatedEntry.event.tournament.name,
                  club: updatedEntry.club,
                  isInSoftware: updatedEntry.isInSoftware,
                  isEarlyBird: updatedEntry.isEarlyBird,
                  currentStatus: currentStatus,
                  hasOverpayment: hasOverpayment,
                  totalExcess: totalExcess,
                  pendingAmount: finalPendingAmount,
                  latestPaymentAmount: entryKeptAmount,
                  totalRefundAmount: totalRefundAmount,
                  hasRefunds: hasRefunds,
                  totalPaid: totalPaid,
                },
              },
            });
          })
        );

        return {
          ok: true,
          message: isPartialRefund
            ? `Partial refund of ₱${refundAmount.toFixed(2)} processed successfully. ₱${keptAmount.toFixed(2)} kept as valid payment.`
            : `Payment ${args.reason == "DUPLICATE" ? "marked as duplicate" : "rejected"} successfully.`,
        };
      } catch (error) {
        try {
          const Log = logsModel;
          await Log.create({
            user: ctx.user?._id || null,
            action: `Payment ${args.reason == "DUPLICATE" ? "duplicate marking" : "rejection"} failed for payment ID: ${args._id}`,
            metadata: {
              paymentId: args._id,
              error: error instanceof Error ? error.message : String(error),
              timestamp: new Date(),
            }
          });
        } catch (logError) {
          console.error("Failed to create error log entry:", logError);
        }
        throw error;
      }
    }),

  },
  Subscription: {
    paymentChanged: {
      subscribe: () => pubsub.asyncIterableIterator(SUB_TRIGGER),
    },
  },
}
export default paymentResolvers
