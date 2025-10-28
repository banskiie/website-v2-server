import type { IPaymentInput } from "../../types/payment.interface.js"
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
import { PAYMONGO_TEST_API_KEY } from "../../conf/env.js"
// import { CreatePaymentSchema, UpdatePaymentSchema, TransferPaymentToOtherEntrySchema } from "../../validators/payment.validator.js"
import axios from "axios"
import { transporter } from "../../lib/mailer.js"
import { ObjectId } from "mongodb"

const SUB_TRIGGER = "ENTRY_CHANGED"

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
          .lean() // optional: improves performance if you don’t need mongoose methods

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
          const partial = await Payment.aggregate([
            { $match: { _id: new ObjectId("68facc17577059aaa607d555") } },
            {
              $lookup: {
                from: "entries",
                let: {
                  entryIds: {
                    $map: {
                      input: "$entryList",
                      as: "e",
                      in: { $toObjectId: "$$e.entry" },
                    },
                  },
                },
                pipeline: [
                  { $match: { $expr: { $in: ["$_id", "$$entryIds"] } } },
                ],
                as: "entryDocs",
              },
            },
            // 👇 stop here for now
            { $project: { entryList: 1, entryDocs: 1 } },
          ])

          console.log(JSON.stringify(partial, null, 2), "136")

          const pipeline: PipelineStage[] = [
            {
              $lookup: {
                from: "users",
                localField: "remarks.by",
                foreignField: "_id",
                as: "remarksBy",
              },
            },
            {
              $lookup: {
                from: "users",
                localField: "statuses.by",
                foreignField: "_id",
                as: "statusesBy",
              },
            },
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
                statuses: {
                  $map: {
                    input: "$statuses",
                    as: "status",
                    in: {
                      $mergeObjects: [
                        "$$status",
                        {
                          by: {
                            $arrayElemAt: [
                              {
                                $filter: {
                                  input: "$statusesBy",
                                  as: "user",
                                  cond: { $eq: ["$$user._id", "$$status.by"] },
                                },
                              },
                              0,
                            ],
                          },
                        },
                      ],
                    },
                  },
                },
                remarks: {
                  $map: {
                    input: "$remarks",
                    as: "remark",
                    in: {
                      $mergeObjects: [
                        "$$remark",
                        {
                          by: {
                            $arrayElemAt: [
                              {
                                $filter: {
                                  input: "$remarksBy",
                                  as: "user",
                                  cond: { $eq: ["$$user._id", "$$remark.by"] },
                                },
                              },
                              0,
                            ],
                          },
                        },
                      ],
                    },
                  },
                },
                entryList: {
                  $map: {
                    input: "$entryList",
                    as: "item",
                    in: {
                      isFullyPaid: "$$item.isFullyPaid",
                      entry: {
                        $let: {
                          vars: {
                            matched: {
                              $arrayElemAt: [
                                {
                                  $filter: {
                                    input: "$entryDocs",
                                    as: "entryDoc",
                                    cond: {
                                      $eq: ["$$entryDoc._id", "$$item.entry"],
                                    },
                                  },
                                },
                                0,
                              ],
                            },
                          },
                          in: {
                            _id: "$$matched._id",
                            entryNumber: "$$matched.entryNumber",
                            entryKey: "$$matched.entryKey",
                          },
                        },
                      },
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
                statuses: 1,
                proofOfPaymentURL: 1,
                paymentDate: 1,
                remarks: 1,
                entryList: 1,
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
        }).select("_id")

        // Convert them to string for easy comparison
        const existingIds = existingEntries.map((e) => e._id.toString())

        // Find missing IDs
        const missingIds = entryIds
          .map((id) => id.toString())
          .filter((id) => !existingIds.includes(id))

        // If there are missing entries, throw an error
        if (missingIds.length > 0) {
          throw new Error(
            `The following entry IDs do not exist: ${missingIds.join(", ")}`
          )
        }

        const payment = await Payment.create(args.input)
        // Notify via subscription
        pubsub.publish(SUB_TRIGGER, {
          paymentChanged: { type: "CREATE", payment },
        })

        // Email user and admin about new entry 1
        // await transporter.sendMail({
        //   from: `"${tournament.name}" <${process.env.SMTP_USER}>`,
        //   to: [entry.player1Entry.email, entry.player2Entry?.email]
        //     .filter(Boolean)
        //     .join(", "),
        //   cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
        //   subject: `${tournament.name} | Registration Under Review`,
        //   html: await render(
        //     createElement(RegistrationConfirmationEmail, {
        //       entry,
        //       event,
        //       tournament,
        //     })
        //   ),
        // })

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
        console.log(error, "294")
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
  },
  Subscription: {
    paymentChanged: {
      subscribe: () => pubsub.asyncIterableIterator(SUB_TRIGGER),
    },
  },
}
export default paymentResolvers
