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
            select: "name email"
          })
          .populate({
            path: "remarks.by",
            select: "name email"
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

        const sortedEntries = [...entriesWithPending].sort((a, b) => b.pendingAmount - a.pendingAmount)
        const paymentDistribution: PaymentDistributionItem[] = []
        let remainingPayment = totalPaymentAmount

        for (const entryItem of args.input.entryList) {
          const entryWithPending = entriesWithPending.find(
            item => entryItem.entry.includes(item.entry.entryNumber)
          )

          if (!entryWithPending) continue
          if (remainingPayment <= 0) break

          const amountForThisEntry = Math.min(remainingPayment, entryWithPending.pendingAmount)
          const isFullyPaid = amountForThisEntry >= entryWithPending.pendingAmount

          paymentDistribution.push({
            entryId: entryWithPending.entry._id,
            entry: entryWithPending.entry,
            amountPaid: amountForThisEntry,
            isFullyPaid,
            newPendingAmount: entryWithPending.pendingAmount - amountForThisEntry
          })

          remainingPayment -= amountForThisEntry
        }

        if (remainingPayment > 0) {
          console.warn(`Payment exceeds total pending amount by ₱${remainingPayment}. Overpayment detected.`)
        }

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
                overpayment: remainingPayment > 0 ? remainingPayment : 0
              }
            })

            console.log(`✓ Log created for payment ${payment.referenceNumber}`)
          } catch (logError) {
            console.error("Failed to create payment log:", logError)
          }
        } else {
          console.log(`Payment created anonymously: ${payment.referenceNumber}`)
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

            const updatedEntry = await Entry.findByIdAndUpdate(
              thisEntry._id,
              {
                $push: {
                  statuses: {
                    status: newStatus,
                    date: new Date(),
                    by: ctx.user?._id || null,
                    reason: `Payment of ₱${dist.amountPaid.toFixed(2)} - Payment Ref: ${payment.referenceNumber}`,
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
                  currentStatus:
                    updatedEntry.statuses[updatedEntry.statuses.length - 1]
                      ?.status || "PENDING",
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
    createPaymentByAdmin: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
      }),
      validateInput(CreatePaymentSchema)
    )(async (_: any, args: { input: IPaymentInput }, ctx: IContext) => {
      try {
        if (!ctx.user)
          throw new GraphQLError("Unauthorized", {
            extensions: { code: "UNAUTHORIZED" },
          })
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
        const paymentDistribution: PaymentDistributionItem[] = []
        let remainingPayment = totalPaymentAmount

        for (const entryItem of args.input.entryList) {
          const entryWithPending = entriesWithPending.find(
            item => entryItem.entry.includes(item.entry.entryNumber)
          )

          if (!entryWithPending) continue
          if (remainingPayment <= 0) break

          const amountForThisEntry = Math.min(remainingPayment, entryWithPending.pendingAmount)
          const isFullyPaid = amountForThisEntry >= entryWithPending.pendingAmount

          paymentDistribution.push({
            entryId: entryWithPending.entry._id,
            entry: entryWithPending.entry,
            amountPaid: amountForThisEntry,
            isFullyPaid,
            newPendingAmount: entryWithPending.pendingAmount - amountForThisEntry
          })

          remainingPayment -= amountForThisEntry
        }

        if (remainingPayment > 0) {
          console.warn(`Payment exceeds total pending amount by ₱${remainingPayment}. Overpayment detected.`)
        }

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
                overpayment: remainingPayment > 0 ? remainingPayment : 0
              }
            })

            console.log(`✓ Log created for payment ${payment.referenceNumber}`)
          } catch (logError) {
            console.error("Failed to create payment log:", logError)
          }
        } else {
          console.log(`Payment created anonymously: ${payment.referenceNumber}`)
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

            const updatedEntry = await Entry.findByIdAndUpdate(
              thisEntry._id,
              {
                $push: {
                  statuses: {
                    status: newStatus,
                    date: new Date(),
                    by: ctx.user?._id || null,
                    reason: `Payment of ₱${dist.amountPaid.toFixed(2)} - Payment Ref: ${payment.referenceNumber}`,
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
                  currentStatus:
                    updatedEntry.statuses[updatedEntry.statuses.length - 1]
                      ?.status || "PENDING",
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
              totalEntries: payment.entryList.length,
              fullyPaidEntries: payment.entryList.filter(e => e.isFullyPaid).length,
              partiallyPaidEntries: payment.entryList.filter(e => !e.isFullyPaid).length,
              notes: `Payment verified for ${payment.entryList.length} entries`
            }
          });

          console.log(`✓ Log created for payment verification ${payment.referenceNumber} by ${ctx.user.email}`);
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
              currentPendingAmount: entry.transactions?.[entry.transactions.length - 1]?.pendingAmount || 0
            }
          })
        )

        await Promise.all(
          entriesWithPaymentAmount.map(async ({ entry, amountPaid, isFullyPaid, currentPendingAmount }) => {
            if (isFullyPaid) {
              entry.statuses.push(
                {
                  status: EntryStatus.PAYMENT_VERIFIED,
                  date: new Date(),
                  by: ctx.user,
                  reason: `Payment Reference No.: ${payment.referenceNumber}`,
                },
                {
                  status: EntryStatus.VERIFIED,
                  date: new Date(),
                  by: ctx.user,
                }
              )

              const paymentTransactionIndex = entry.transactions?.findIndex(
                t => t.transactionId === payment._id.toString() &&
                  t.transactionType === TransactionType.BALANCE_PAYMENT
              )

              if (paymentTransactionIndex !== -1 && paymentTransactionIndex !== undefined) {
                if (entry.transactions && entry.transactions[paymentTransactionIndex]) {
                  entry.transactions[paymentTransactionIndex].pendingAmount = 0
                  entry.markModified('transactions')
                }
              } else {
                entry.transactions?.push({
                  transactionId: payment._id.toString(),
                  transactionType: TransactionType.BALANCE_PAYMENT,
                  pendingAmount: 0,
                  amountChanged: amountPaid,
                  transactionDate: new Date(),
                })
              }

              // FIX: Get ALL jerseys for this entry (both players in doubles)
              const playerIds = [
                entry.connectedPlayer1,
                entry.connectedPlayer2
              ].filter(Boolean) // Remove null/undefined values

              if (playerIds.length > 0) {
                const jerseys = await jerseyModel.find({
                  player: { $in: playerIds },
                  tournament: entry.event.tournament._id
                }).populate("player")

                // Update each jersey found
                for (const jersey of jerseys) {
                  jersey.statuses.push({
                    status: JerseyStatus.PAID,
                    dateUpdated: new Date(),
                  })
                  await jersey.save()

                  // Log jersey status update for each jersey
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
                        reason: `Payment fully verified for entry ${entry.entryNumber}`,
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

                // Optional: Log summary of jersey updates
                if (jerseys.length > 0) {
                  try {
                    const Log = logsModel;

                    const validPlayerIds = playerIds.filter(id => id != null);

                    await Log.create({
                      user: ctx.user._id,
                      action: `Updated ${jerseys.length} jersey(s) to PAID for entry ${entry.entryNumber}`,
                      metadata: {
                        entryNumber: entry.entryNumber,
                        jerseyCount: jerseys.length,
                        playerIds: validPlayerIds.map(id => id.toString()),
                        playerNames: jerseys.map(j => `${j.player?.firstName || ''} ${j.player?.lastName || ''}`.trim()),
                        isDoublesEntry: validPlayerIds.length > 1,
                        updatedBy: {
                          userId: ctx.user._id,
                          email: ctx.user.email,
                          name: ctx.user.name,
                        },
                        paymentReference: payment.referenceNumber
                      }
                    });
                  } catch (logError) {
                    console.error("Failed to create jersey summary log:", logError);
                  }
                }
              }
            } else {
              // For partially paid entries (PAYMENT_VERIFIED only, not fully VERIFIED)
              entry.statuses.push({
                status: EntryStatus.PAYMENT_VERIFIED,
                date: new Date(),
                by: ctx.user,
                reason: `Payment Reference No.: ${payment.referenceNumber}`,
              })

              const paymentTransactionIndex = entry.transactions?.findIndex(
                t => t.transactionId === payment._id.toString() &&
                  t.transactionType === TransactionType.BALANCE_PAYMENT
              )

              if (paymentTransactionIndex !== -1 && paymentTransactionIndex !== undefined) {
                if (entry.transactions && entry.transactions[paymentTransactionIndex]) {
                  const transaction = entry.transactions[paymentTransactionIndex]
                  if (transaction.pendingAmount < 0) {
                    transaction.pendingAmount = Math.max(transaction.pendingAmount, 0)
                    entry.markModified('transactions')
                  }
                }
              }

              // DO NOT update jersey status for partially paid entries
              // Jersey remains in its current status (likely PENDING)
            }

            // Log entry status update due to payment verification
            try {
              const Log = logsModel;

              const player1Name = `${entry.player1Entry.firstName} ${entry.player1Entry.lastName}`;
              const player2Name = entry.player2Entry
                ? `${entry.player2Entry.firstName} ${entry.player2Entry.lastName}`
                : null;

              const eventTypeDisplay = entry.event.type === "SINGLES" ? "Singles" : "Doubles";

              const entryPreviousStatus = entry.statuses[entry.statuses.length - 2]?.status || "PENDING";
              const entryNewStatus = isFullyPaid ? EntryStatus.VERIFIED : EntryStatus.PAYMENT_VERIFIED;

              await Log.create({
                user: ctx.user._id,
                action: `Updated ${eventTypeDisplay} entry ${entry.entryNumber} status to ${entryNewStatus} via payment verification`,
                metadata: {
                  entryNumber: entry.entryNumber,
                  tournamentName: entry.event.tournament.name,
                  eventName: entry.event.name,
                  eventType: entry.event.type,
                  player1: player1Name,
                  player2: player2Name,
                  previousStatus: entryPreviousStatus,
                  newStatus: entryNewStatus,
                  paymentReference: payment.referenceNumber,
                  paymentAmount: amountPaid,
                  isFullyPaid: isFullyPaid,
                  remainingBalance: currentPendingAmount,
                  updatedBy: {
                    userId: ctx.user._id,
                    email: ctx.user.email,
                    name: ctx.user.name,
                  },
                  notes: `Entry ${isFullyPaid ? 'fully paid and verified' : 'partially paid'} via payment ${payment.referenceNumber}`
                }
              });
            } catch (entryLogError) {
              console.error(`Failed to create log entry for entry ${entry.entryNumber}:`, entryLogError);
            }

            await entry.save()

            await transporter.sendMail({
              from: `"${entry?.event?.tournament?.name}" <${process.env.SMTP_USER}>`,
              to: [
                entry.player1Entry.email,
                entry.player2Entry?.email,
              ]
                .filter(Boolean)
                .join(", "),
              cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
              subject: `Entry Verified 🥳 | ${entry?.event?.tournament?.name}`,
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

            pubsub.publish("ENTRY_CHANGED", {
              entryChanged: {
                type: isFullyPaid ? "VERIFIED" : "PARTIALLY_PAID",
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
                  currentStatus:
                    entry.statuses[entry.statuses.length - 1]
                      ?.status || "PENDING",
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
              errorStack: error instanceof Error ? error.stack : undefined,
              timestamp: new Date(),
              verifiedBy: ctx.user ? {
                userId: ctx.user._id,
                email: ctx.user.email,
                name: ctx.user.name,
              } : null,
              notes: "Payment verification process failed"
            }
          });
        } catch (logError) {
          console.error("Failed to create error log entry:", logError);
        }

        throw error
      }
    }),
    transferPaymentToOtherEntry: compose(
      validateAuth({
        allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
      })
    )(async (_: any, args: { input: ITransferPaymentInput }, ctx: IContext) => {
      // Declare variables in the outer scope so they're accessible in catch block and nested functions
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

        const currentStatus = payment.statuses[payment.statuses.length - 1]?.status
        if (currentStatus !== PaymentStatus.SENT) {
          throw new GraphQLError("Only payments with SENT status can be transferred", {
            extensions: { code: "INVALID_OPERATION" },
          })
        }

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

        // Log start of payment transfer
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

          console.log(`✓ Transfer initiated: ${originalEntriesDisplay} → ${newEntriesDisplay} by ${ctx.user.email}`);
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

        // Track removed amounts for better logging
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

              // First status - Entry status change (the actual status update)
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

              // Log removal of payment from old entry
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
                  },
                },
              })
            }
          })
        )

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

          paymentDistribution.push({
            entryId: item.entry._id,
            entry: item.entry,
            entryNumber: item.entryNumber,
            entryKey: item.entryKey,
            amountPaid: amountForThisEntry,
            isFullyPaid,
            newPendingAmount: item.pendingAmount - amountForThisEntry,
          })

          remainingPayment -= amountForThisEntry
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

          console.log(`✓ Transfer completed: ${originalEntriesDisplay} → ${newEntriesDisplay} (₱${payment.amount.toFixed(2)}) by ${ctx.user.email}`);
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

    rejectPayment: compose(
      validateAuth({
        allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
      })
    )(async (_: any, args: { _id: string; reason?: string }, ctx: IContext) => {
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

        // Log payment rejection
        try {
          const Log = logsModel;

          const entryNumbers = payment.entryList.map(e => e.entry.entryNumber).join(", ");
          const entryDetails = payment.entryList.map(e => ({
            entryNumber: e.entry.entryNumber,
            player1Name: `${e.entry.player1Entry.firstName} ${e.entry.player1Entry.lastName}`,
            player2Name: e.entry.player2Entry ? `${e.entry.player2Entry.firstName} ${e.entry.player2Entry.lastName}` : null
          }));

          await Log.create({
            user: ctx.user._id,
            action: `${args.reason == "DUPLICATE" ? "Marked as duplicate" : "Rejected"} payment ${payment.referenceNumber} for entries: ${entryNumbers}`,
            metadata: {
              paymentId: payment._id,
              paymentReferenceNumber: payment.referenceNumber,
              payerName: payment.payerName,
              amount: payment.amount,
              paymentMethod: payment.method,
              paymentDate: payment.paymentDate,
              previousStatus: previousStatus,
              newStatus: newStatus,
              rejectionReason: args.reason || "Payment details did not meet requirements",
              rejectedBy: {
                userId: ctx.user._id,
                email: ctx.user.email,
                name: ctx.user.name,
              },
              entries: entryDetails,
              totalEntries: payment.entryList.length,
              timestamp: new Date(),
              notes: `Payment ${args.reason == "DUPLICATE" ? "marked as duplicate" : "rejected"} by accounting/admin`
            }
          });

          console.log(`✓ Log created for payment ${args.reason == "DUPLICATE" ? "duplicate marking" : "rejection"} ${payment.referenceNumber} by ${ctx.user.email}`);
        } catch (logError) {
          console.error("Failed to create log entry for payment rejection:", logError);
        }

        payment.statuses.push({
          status: newStatus,
          date: new Date(),
          by: ctx.user,
          reason:
            args.reason ||
            `Payment details did not meet the requirements. | Payment Reference No.: ${payment.referenceNumber}`,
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
          subject: `${tournament?.name} | Payment Rejected`,
          html: await render(
            createElement(PaymentRejectedEmail, {
              payment,
              entries: existingEntries,
              tournament: tournament as ITournament,
            })
          ),
        })

        await Promise.all(
          payment.entryList.map(async (e) => {
            const entry = await Entry.findById(e.entry._id).populate({
              path: "event",
              populate: { path: "tournament" },
            })
            if (!entry) return

            // Find the status before PAYMENT_PAID to revert to
            const paidStatusIndex = entry.statuses.findIndex(
              s => s.status === "PAYMENT_PAID"
            )

            // Get the status before PAYMENT_PAID (should be PAYMENT_PENDING or whatever it was)
            const statusBeforePaid = paidStatusIndex > 0
              ? entry.statuses[paidStatusIndex - 1]?.status
              : EntryStatus.PAYMENT_PENDING

            if (e.isFullyPaid) {
              // Add PAYMENT_REJECTED status
              entry.statuses.push({
                status: EntryStatus.PAYMENT_REJECTED,
                date: new Date(),
                by: ctx.user,
                reason: `Payment Reference No.: ${payment.referenceNumber}`,
              })

              // Revert back to the status before payment
              entry.statuses.push({
                status: statusBeforePaid || EntryStatus.PAYMENT_PENDING,
                date: new Date(),
                by: ctx.user,
                reason: `Payment rejected - reverting to ${statusBeforePaid || 'PAYMENT_PENDING'}. Payment Ref: ${payment.referenceNumber}`,
              })

              // Handle the transaction - find and update/remove the payment transaction
              // Check if transactions exist
              if (entry.transactions && entry.transactions.length > 0) {
                const paymentTransactionIndex = entry.transactions.findIndex(
                  t => t.transactionId === payment._id.toString() &&
                    t.transactionType === TransactionType.BALANCE_PAYMENT
                )

                if (paymentTransactionIndex !== -1 && entry.transactions[paymentTransactionIndex]) {
                  // Get the transaction before this payment to restore the pending amount
                  const previousTransaction = paymentTransactionIndex > 0 && entry.transactions[paymentTransactionIndex - 1]
                    ? entry.transactions[paymentTransactionIndex - 1]
                    : null

                  // Update the payment transaction to show it was rejected
                  if (previousTransaction) {
                    // Restore the previous pending amount
                    entry.transactions[paymentTransactionIndex].pendingAmount = previousTransaction.pendingAmount

                    // Optionally add a note or marker (you can't add fields, so we rely on status)
                  } else {
                    // If no previous transaction, set pendingAmount to 0 or original amount?
                    // You might want to calculate from event price here
                    const event = entry.event as any
                    const isEarlyBird = entry.isEarlyBird
                    const baseAmount = event?.type === "DOUBLES" ? 2 : 1
                    const originalAmount = baseAmount * (isEarlyBird
                      ? event?.earlyBirdPricePerPlayer || 0
                      : event?.pricePerPlayer || 0)

                    entry.transactions[paymentTransactionIndex].pendingAmount = originalAmount
                  }

                  // Mark the transactions array as modified for Mongoose
                  entry.markModified('transactions')
                }
              }
            } else {
              // For partially paid entries, just add rejection status
              entry.statuses.push({
                status: EntryStatus.PAYMENT_REJECTED,
                date: new Date(),
                by: ctx.user,
                reason: `Payment Reference No.: ${payment.referenceNumber}`,
              })

              // Also revert to previous status for partially paid
              entry.statuses.push({
                status: statusBeforePaid || EntryStatus.PAYMENT_PENDING,
                date: new Date(),
                by: ctx.user,
                reason: `Payment rejected - reverting to ${statusBeforePaid || 'PAYMENT_PENDING'}. Payment Ref: ${payment.referenceNumber}`,
              })
            }

            await entry.save()

            // Log entry status change due to payment rejection
            try {
              const Log = logsModel;

              const player1Name = `${entry.player1Entry.firstName} ${entry.player1Entry.lastName}`;
              const player2Name = entry.player2Entry
                ? `${entry.player2Entry.firstName} ${entry.player2Entry.lastName}`
                : null;

              await Log.create({
                user: ctx.user._id,
                action: `Updated entry ${entry.entryNumber} status due to payment rejection`,
                metadata: {
                  entryNumber: entry.entryNumber,
                  paymentReference: payment.referenceNumber,
                  paymentStatus: newStatus,
                  entryPreviousStatus: statusBeforePaid,
                  entryNewStatus: EntryStatus.PAYMENT_REJECTED,
                  entryRevertedStatus: statusBeforePaid || EntryStatus.PAYMENT_PENDING,
                  player1Name: player1Name,
                  player2Name: player2Name,
                  eventName: entry.event.name,
                  tournamentName: entry.event.tournament.name,
                  isFullyPaidEntry: e.isFullyPaid,
                  rejectedBy: {
                    userId: ctx.user._id,
                    email: ctx.user.email,
                    name: ctx.user.name,
                  },
                  notes: `Entry status updated due to payment ${args.reason == "DUPLICATE" ? "duplicate marking" : "rejection"} - reverted to ${statusBeforePaid || 'PAYMENT_PENDING'}`
                }
              });
            } catch (logError) {
              console.error(`Failed to create log entry for entry ${entry.entryNumber}:`, logError);
            }

            const updatedEntry = await Entry.findById(entry._id).populate({
              path: "event",
              populate: { path: "tournament" },
            })
            if (!updatedEntry) return

            // Calculate the current status (should be the reverted status)
            const currentStatus = entry.statuses[entry.statuses.length - 1]?.status || "PENDING"

            pubsub.publish("ENTRY_CHANGED", {
              entryChanged: {
                type: "REJECT", // Changed to a more appropriate type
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
                  currentStatus: currentStatus,
                },
              },
            })
          })
        )

        return {
          ok: true,
          message: `Payment ${args.reason == "DUPLICATE" ? "marked as duplicate" : "rejected"} successfully`,
        }
      } catch (error) {
        // Log rejection error
        try {
          const Log = logsModel;

          await Log.create({
            user: ctx.user?._id || null,
            action: `Payment ${args.reason == "DUPLICATE" ? "duplicate marking" : "rejection"} failed for payment ID: ${args._id}`,
            metadata: {
              paymentId: args._id,
              error: error instanceof Error ? error.message : String(error),
              errorStack: error instanceof Error ? error.stack : undefined,
              timestamp: new Date(),
              rejectedBy: ctx.user ? {
                userId: ctx.user._id,
                email: ctx.user.email,
                name: ctx.user.name,
              } : null,
              notes: `Payment ${args.reason == "DUPLICATE" ? "duplicate marking" : "rejection"} process failed`
            }
          });
        } catch (logError) {
          console.error("Failed to create error log entry for payment rejection:", logError);
        }

        throw error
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
