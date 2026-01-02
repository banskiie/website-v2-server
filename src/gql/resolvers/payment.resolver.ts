import {
  PaymentStatus,
  type IPaymentInput,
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
import { EntryStatus, TransactionType } from "../../types/entry.interface.js"
import entryResolvers from "./entry.resolver.js"
import VerifiedEmail from "../../../emails/verified-email.js"
import PaymentRejectedEmail from "../../../emails/payment-rejected.js"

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
            path: "entryList.entry", // 👈 populate the nested entry field
            model: "Entry", // 👈 make sure this matches your model name
            populate: {
              path: "player1Entry player2Entry", // optional, if you also want their details
            },
          })
          .populate({
            path: "statuses.by", // 👈 populate the 'by' field in statuses
            model: "User", // 👈 make sure this matches your user model name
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
        } catch (error) {}
      }
    ),
  },
  Mutation: {
    createPayment: compose(
      validateAuth({
        requireSignIn: false,
      })
      // validateInput(CreatePaymentSchema)
    )(async (_: any, args: { input: IPaymentInput }, ctx: IContext) => {
      try {
        const entryIds = args.input.entryList.flatMap((e) => e.entry)
        // Find all entries that exist in the DB
        const existingEntries = await Entry.find({
          _id: { $in: entryIds },
        }).populate([
          {
            path: "event",
            populate: { path: "tournament" },
          },
        ])

        // Convert them to string for easy comparison
        const existingIds = existingEntries.map((e) => e._id.toString())

        // Find missing IDs
        const missingIds = entryIds
          .map((id) => id.toString())
          .filter((id) => !existingIds.includes(id))

        // If there are missing entries, throw an error
        if (missingIds.length > 0) {
          throw new GraphQLError("Some entries not found.", {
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
              ].includes(status as EntryStatus)
          )
        ) {
          throw new GraphQLError(
            `The following entries cannot be paid due to their current entry status: [${existingEntries
              .filter(
                (_, i) =>
                  latestEntryStatuses[i] !== EntryStatus.PAYMENT_PENDING &&
                  latestEntryStatuses[i] !== EntryStatus.PAYMENT_PARTIALLY_PAID
              )
              .map((e) => e.entryNumber)
              .join(", ")}]`,
            {
              extensions: { code: "INVALID_OPERATION" },
            }
          )
        }

        const payment = await Payment.create({
          ...args.input,
          statuses: [
            {
              status: PaymentStatus.SENT,
              date: new Date(),
              by: ctx.user?._id,
            },
          ],
        })

        const totalFullyPaidFees = existingEntries.reduce((total, entry) => {
          const isEarlyBird = entry.isEarlyBird
          const isDoubles = entry.event.type === "DOUBLES"
          const entryFee =
            ((isEarlyBird
              ? entry.event.earlyBirdPricePerPlayer
              : entry.event.pricePerPlayer) || 0) * (isDoubles ? 2 : 1)
          const isFullyPaidFee = args.input.entryList.find(
            (log) => log.entry.toString() === entry._id.toString()
          )?.isFullyPaid
            ? entryFee
            : 0
          // Skip if not fully paid
          return total + isFullyPaidFee
        }, 0)

        await Promise.all(
          args.input.entryList.map(async (log, _, logArray) => {
            const thisEntry = await Entry.findById(log.entry)
              .populate("event")
              .lean()
            if (!thisEntry)
              throw new GraphQLError("Entry not found", {
                extensions: { code: "NOT_FOUND" },
              })

            const isEarlyBird = thisEntry.isEarlyBird
            const isDoubles = thisEntry.event.type === "DOUBLES"
            const totalEntryFee =
              ((isEarlyBird
                ? thisEntry?.event?.earlyBirdPricePerPlayer
                : thisEntry?.event?.pricePerPlayer) || 0) * (isDoubles ? 2 : 1)

            const paidValue = log.isFullyPaid
              ? totalEntryFee
              : payment.amount - totalFullyPaidFees

            const updatedEntry = await Entry.findByIdAndUpdate(
              log.entry,
              {
                $push: {
                  statuses: {
                    status: log.isFullyPaid
                      ? EntryStatus.PAYMENT_PAID
                      : EntryStatus.PAYMENT_PARTIALLY_PAID,
                    date: new Date(),
                    by: null,
                    reason: `${Number(paidValue).toLocaleString("en-US", {
                      style: "currency",
                      currency: thisEntry.event?.currency || "PHP",
                    })} - Payment Reference No.: ${payment.referenceNumber}`,
                  },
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
            pubsub.publish("ENTRY_CHANGED", {
              entryChanged: {
                type: log.isFullyPaid ? "PAID" : "PARTIALLY_PAID",
                entry: {
                  _id: updatedEntry?._id,
                  dateUpdated: new Date(),
                  entryNumber: updatedEntry?.entryNumber,
                  entryKey: updatedEntry?.entryKey,
                  playerList: {
                    player1Name:
                      updatedEntry?.player1Entry.firstName +
                      " " +
                      updatedEntry?.player1Entry.lastName,
                    player2Name: updatedEntry?.player2Entry
                      ? updatedEntry?.player2Entry.firstName +
                        " " +
                        updatedEntry?.player2Entry.lastName
                      : null,
                  },
                  eventName: updatedEntry?.event?.name,
                  tournamentName: updatedEntry?.event?.tournament?.name,
                  club: updatedEntry?.club,
                  isInSoftware: updatedEntry?.isInSoftware,
                  isEarlyBird: updatedEntry?.isEarlyBird,
                  currentStatus:
                    updatedEntry?.statuses[updatedEntry?.statuses?.length - 1]
                      ?.status || "PENDING",
                },
              },
            })
          })
        )

        // Notify via subscription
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

        // Email Details
        const tournament = existingEntries[0]?.event?.tournament
        const allPlayersEmails = existingEntries
          .flatMap((entry) => [
            entry.player1Entry.email,
            entry.player2Entry?.email,
          ])
          .filter(
            (email, index, self) => email && self.indexOf(email) === index
          ) // unique emails

        //Email user and admin about new entry 1
        await transporter.sendMail({
          from: `"${tournament?.name}" <${process.env.SMTP_USER}>`,
          to: allPlayersEmails.filter(Boolean).join(", "),
          cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
          subject: `${tournament?.name} | Payment Sent Under Review`,
          html: await render(
            createElement(PaymentSentEmail, {
              payment,
              entries: existingEntries,
              tournament: tournament as ITournament, // Ensure type matches or handle undefined
            })
          ),
        })

        return {
          ok: true,
          message: "Payment successfully saved",
        }
      } catch (error) {
        throw error
      }
    }),
    updatePayment: compose(
      validateAuth({
        allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
      })
      // validateInput(UpdateEntrySchema)
    )(async (_: any, args: { input: IPaymentInput }) => {
      try {
        const payment = await Payment.findByIdAndUpdate(
          args.input._id,
          args.input,
          {
            new: true,
          }
        )
        if (!payment)
          throw new GraphQLError("Payment not found", {
            extensions: { code: "NOT_FOUND" },
          })

        pubsub.publish(SUB_TRIGGER, {
          paymentChange: { type: "UPDATE", payment },
        })
        return {
          ok: true,
          message: "Payment updated successfully",
        }
      } catch (error) {
        throw error
      }
    }),
    transferPaymentToOtherEntry: compose(
      validateAuth({
        allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
      })
      // validateInput(UpdateEntrySchema)
    )(async (_: any, args: { input: IPaymentInput }) => {
      try {
        const payment = await Payment.findByIdAndUpdate(
          args.input._id,
          args.input,
          {
            new: true,
          }
        )
        if (!payment)
          throw new GraphQLError("Payment not found", {
            extensions: { code: "NOT_FOUND" },
          })

        pubsub.publish(SUB_TRIGGER, {
          paymentChange: { type: "UPDATE", payment },
        })
        return {
          ok: true,
          message: "Payment Transffered successfully",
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
        payment.statuses.push({
          status: PaymentStatus.VERIFIED,
          date: new Date(),
          by: ctx.user._id,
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
        // Notify via subscription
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

        const totalFullyPaidFees = existingEntries.reduce((total, entry) => {
          if (!fullyPaidEntryIds.includes(entry._id.toString())) return total
          const pendingAmount =
            entry.transactions?.[entry.transactions.length - 1]
              ?.pendingAmount || 0
          return total + pendingAmount
        }, 0)

        await Promise.all(
          payment.entryList.map(async (e) => {
            const fetchedEntry = await Entry.findById(e.entry._id).populate({
              path: "event",
              populate: { path: "tournament" },
            })
            if (!fetchedEntry) return

            if (e.isFullyPaid)
              fetchedEntry.statuses.push(
                {
                  status: EntryStatus.PAYMENT_VERIFIED,
                  date: new Date(),
                  by: ctx.user?._id,
                  reason: `Payment Reference No.: ${payment.referenceNumber}`,
                },
                {
                  status: EntryStatus.VERIFIED,
                  date: new Date(),
                  by: ctx.user?._id,
                }
              )

            const currentPendingAmount =
              fetchedEntry?.transactions?.[
                fetchedEntry?.transactions.length - 1
              ]?.pendingAmount || 0

            fetchedEntry?.transactions?.push({
              transactionId: payment._id.toString(),
              transactionType: TransactionType.BALANCE_PAYMENT,
              pendingAmount:
                currentPendingAmount -
                (e.isFullyPaid
                  ? currentPendingAmount
                  : payment.amount - totalFullyPaidFees),
              amountChanged: payment.amount,
              transactionDate: new Date(),
            })

            await fetchedEntry.save()

            const updatedEntry = await Entry.findById(
              fetchedEntry._id
            ).populate({
              path: "event",
              populate: { path: "tournament" },
            })
            if (!updatedEntry) return

            await transporter.sendMail({
              from: `"${updatedEntry?.event?.tournament?.name}" <${process.env.SMTP_USER}>`,
              to: [
                updatedEntry.player1Entry.email,
                updatedEntry.player2Entry?.email,
              ]
                .filter(Boolean)
                .join(", "),
              cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
              subject: `Entry Verified 🥳 | ${updatedEntry?.event?.tournament?.name}`,
              html: await render(
                createElement(VerifiedEmail, {
                  entry: updatedEntry,
                  event: updatedEntry.event,
                  tournament: updatedEntry.event.tournament,
                  entryEventAmountDetails:
                    await entryResolvers.Query.entryEventAmountDetails(
                      _,
                      {
                        referenceNumber: `${updatedEntry.entryNumber}_${updatedEntry.entryKey}`,
                      },
                      ctx
                    ),
                })
              ),
            })

            pubsub.publish("ENTRY_CHANGED", {
              entryChanged: {
                type: e.isFullyPaid ? "VERIFIED" : "PARTIALLY_PAID",
                entry: {
                  _id: fetchedEntry._id,
                  dateUpdated: new Date(),
                  entryNumber: fetchedEntry.entryNumber,
                  entryKey: fetchedEntry.entryKey,
                  playerList: {
                    player1Name:
                      fetchedEntry.player1Entry.firstName +
                      " " +
                      fetchedEntry.player1Entry.lastName,
                    player2Name: fetchedEntry.player2Entry
                      ? fetchedEntry.player2Entry.firstName +
                        " " +
                        fetchedEntry.player2Entry.lastName
                      : null,
                  },
                  eventName: fetchedEntry.event.name,
                  tournamentName: fetchedEntry.event.tournament.name,
                  club: fetchedEntry.club,
                  isInSoftware: fetchedEntry.isInSoftware,
                  isEarlyBird: fetchedEntry.isEarlyBird,
                  currentStatus:
                    fetchedEntry.statuses[fetchedEntry.statuses.length - 1]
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
        throw error
      }
    }),
    rejectPayment: compose(
      validateAuth({
        allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
      })
    )(async (_: any, args: { _id: string; reason?: string }, ctx: IContext) => {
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
        payment.statuses.push({
          status:
            args.reason == "DUPLICATE"
              ? PaymentStatus.DUPLICATE
              : PaymentStatus.REJECTED,
          date: new Date(),
          by: ctx.user._id,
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
        // Notify via subscription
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
              currentStatus:
                args.reason == "DUPLICATE"
                  ? PaymentStatus.DUPLICATE
                  : PaymentStatus.REJECTED,
              entries: existingEntries
                .map((entry) => entry.entryNumber)
                .join(", "),
            },
          },
        })

        // Email Details
        const tournament = existingEntries[0]?.event?.tournament
        const allPlayersEmails = existingEntries
          .flatMap((entry) => [
            entry.player1Entry.email,
            entry.player2Entry?.email,
          ])
          .filter(
            (email, index, self) => email && self.indexOf(email) === index
          ) // unique emails

        //Email user and admin about new entry 1
        await transporter.sendMail({
          from: `"${tournament?.name}" <${process.env.SMTP_USER}>`,
          to: allPlayersEmails.filter(Boolean).join(", "),
          cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
          subject: `${tournament?.name} | Payment Rejected`,
          html: await render(
            createElement(PaymentRejectedEmail, {
              payment,
              entries: existingEntries,
              tournament: tournament as ITournament, // Ensure type matches or handle undefined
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

            const latestStatus =
              entry.statuses[entry.statuses.length - 2]?.status

            if (e.isFullyPaid)
              entry.statuses.push(
                {
                  status: EntryStatus.PAYMENT_REJECTED,
                  date: new Date(),
                  by: ctx.user?._id,
                  reason: `Payment Reference No.: ${payment.referenceNumber}`,
                },
                {
                  status: latestStatus || EntryStatus.PAYMENT_PENDING,
                  date: new Date(),
                  by: ctx.user?._id,
                }
              )

            await entry.save()

            const updatedEntry = await Entry.findById(entry._id).populate({
              path: "event",
              populate: { path: "tournament" },
            })
            if (!updatedEntry) return

            pubsub.publish("ENTRY_CHANGED", {
              entryChanged: {
                type: e.isFullyPaid ? "VERIFIED" : "PARTIALLY_PAID",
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
                    entry.statuses[entry.statuses.length - 1]?.status ||
                    "PENDING",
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
