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
    createRefund: compose(
      validateAuth({
        requireSignIn: false,
      }),
      validateInput(CreateRefundSchema)
    )(async (_: any, args: { input: IRefundInput }, ctx: IContext) => {
      try {
        const refundedEntries = await Entry.find({
          entryNumber: { $in: args.input.entryList },
        }).populate([
          {
            path: "event",
            populate: { path: "tournament" },
          },
        ])

        const refund = await Refund.create({
          ...args.input,
          entryList: refundedEntries.map((entry) => entry._id),
          uploadedBy: ctx.user?._id || "68ef09c3ea3253c9ca6ab7b6",
        })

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
              entries: refundedEntries
                .map((entry) => entry.entryNumber)
                .join(", "),
            },
          },
        })

        const tournament = refundedEntries[0]?.event?.tournament
        const allPlayersEmails = refundedEntries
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
          subject: `${tournament?.name} | Refund Sent`,
          html: await render(
            createElement(RefundEmail, {
              refund,
              entries: refundedEntries,
              tournament: tournament as ITournament,
            })
          ),
        })

        return {
          ok: true,
          message: "Refund successfully saved",
        }
      } catch (error) {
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