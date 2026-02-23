import { pubsub } from "../../conf/pubsub.js"
import { compose, validateAuth, validateInput } from "../../helpers/validate.js"
import Conversation from "../../models/conversation.model.js"
import type {
  IConversation,
  IConversationInput as ICreateConversationInput,
} from "../../types/conversation.interface.js"
import type { IContext, IDataTableInput } from "../../types/shared.interface.js"
import { transporter } from "../../lib/mailer.js"
import { render } from "@react-email/components"
import { createElement } from "react"
import NewConversationEmail from "../../../emails/new-converstation-email.js"
import { GraphQLError } from "graphql"
import { addMinutes, endOfDay, startOfDay } from "date-fns"
import OTPEmail from "../../../emails/otp-email.js"
import { Sender } from "../../types/message.interface.js"
import Message from "../../models/message.model.js"
import { fromCursor, toCursor } from "../../helpers/cursor.js"
import { Types, type PipelineStage } from "mongoose"
import { Role } from "../../types/user.interface.js"
import { withFilter } from "graphql-subscriptions"

const SUB_TRIGGER = "CONVO_CHANGED"
const MESSAGE_TRIGGER = "NEW_MESSAGE"

export default {
  Query: {
    fetchDetailedConversation: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.SUPPORT],
      }),
    )(
      async (
        _: any,
        args: {
          _id: string
          first: number
        },
      ) => {
        try {
          const result = await Conversation.aggregate([
            {
              $lookup: {
                from: "messages",
                let: { convoId: "$_id" },
                pipeline: [
                  {
                    $match: {
                      $expr: { $eq: ["$conversation", "$$convoId"] },
                    },
                  },
                  {
                    $sort: { sentAt: -1 },
                  },
                  {
                    $limit: args.first,
                  },
                ],
                as: "messages",
              },
            },
            {
              $lookup: {
                from: "messages",
                let: { convoId: "$_id" },
                pipeline: [
                  {
                    $match: {
                      $expr: { $eq: ["$conversation", "$$convoId"] },
                    },
                  },
                  { $count: "count" },
                ],
                as: "messageCount",
              },
            },
            {
              $match: {
                _id: new Types.ObjectId(args._id),
              },
            },
            {
              $addFields: {
                messages: "$messages",
                totalMessages: {
                  $ifNull: [{ $arrayElemAt: ["$messageCount.count", 0] }, 0],
                },
              },
            },
            {
              $project: {
                conversation: {
                  _id: "$_id",
                  customer: "$customer",
                  status: "$status",
                  createdAt: "$createdAt",
                  updatedAt: "$updatedAt",
                },
                messages: 1,
                totalMessages: 1,
                _id: 0,
              },
            },
          ])
          console.log(result)

          return result[0] || null
        } catch (error) {
          throw error
        }
      },
    ),
    conversations: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
      }),
    )(
      async (
        _: any,
        { first, after, search, filter, sort }: IDataTableInput,
      ) => {
        try {
          const matchStage: Record<string, any> = {}

          // Handle global search
          if (search)
            matchStage.$or = [
              { name: { $regex: search, $options: "i" } },
              { email: { $regex: search, $options: "i" } },
              { role: { $regex: search, $options: "i" } },
              { contactNumber: { $regex: search, $options: "i" } },
              { username: { $regex: search, $options: "i" } },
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
            if (type !== "user") throw new Error("Invalid cursor")
            matchStage._id = {
              // If sort is provided, use it to determine the direction of pagination
              ...(sort && sort?.order === "ASC"
                ? { $gt: new Types.ObjectId(id) }
                : { $lt: new Types.ObjectId(id) }),
            }
          }

          // Aggregation Pipeline
          const pipeline: PipelineStage[] = [
            {
              $lookup: {
                from: "users",
                localField: "assignedAgent",
                foreignField: "_id",
                as: "user",
              },
            },
            {
              $unwind: {
                path: "$user",
                preserveNullAndEmptyArrays: true,
              },
            },
            {
              $lookup: {
                from: "messages",
                localField: "lastMessage",
                foreignField: "_id",
                as: "lastMessage",
              },
            },
            {
              $unwind: {
                path: "$lastMessage",
                preserveNullAndEmptyArrays: true,
              },
            },
            {
              $addFields: {
                customerName: "$customer.name",
                customerEmail: "$customer.email",
                assignedAgentName: "$user.name",
                lastMessageText: {
                  $concat: [
                    "(",
                    "$lastMessage.sender",
                    ") ",
                    "$lastMessage.text",
                  ],
                },
                sentAt: "$lastMessage.sentAt",
              },
            },
            { $match: matchStage },
            {
              $sort: {
                ...(sort
                  ? { [sort.key]: sort.order === "ASC" ? 1 : -1 }
                  : { _id: -1 }),
              },
            },
            { $limit: first + 1 },
            {
              $project: {
                customerName: 1,
                customerEmail: 1,
                assignedAgentName: 1,
                lastMessageText: 1,
                sentAt: 1,
              },
            },
          ]

          // Fetch from DB
          let data = await Conversation.aggregate(pipeline)

          const edges = data.slice(0, first).map((edge) => ({
            node: edge,
            // Encode the cursor
            cursor: toCursor("user", edge._id.toString()),
          }))

          // Get total count (remove id and count all documents that match other criteria)
          const total = await Conversation.aggregate([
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
      },
    ),
  },
  Mutation: {
    createConversation: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      }),
    )(
      async (
        _: any,
        args: { input: ICreateConversationInput },
        ctx: IContext,
      ) => {
        try {
          // Email already exists
          if (
            await Conversation.exists({
              "customer.email": args.input.customer.email,
            })
          )
            throw new GraphQLError("Email already exists", {
              extensions: { code: "EMAIL_EXISTS" },
            })

          const conversation = await Conversation.create({
            ...args.input,
            otps: [],
          })
          await transporter.sendMail({
            from: `"C-ONE Ticket Support" <${process.env.SMTP_USER}>`,
            to: [conversation.customer.email].filter(Boolean).join(", "),
            cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
            subject: `New Support Ticket | C-ONE Ticket Support`,
            html: await render(
              createElement(NewConversationEmail, {
                conversation,
              }),
            ),
          })

          return {
            ok: true,
            message: `New conversation created successfully.`,
          }
        } catch (error) {
          throw error
        }
      },
    ),
    sendOTP: compose(
      validateAuth({
        requireSignIn: false,
      }),
    )(async (_: any, args: { email: string }) => {
      try {
        // Generate OTP
        const otp = Math.floor(100000 + Math.random() * 900000).toString()
        await Conversation.findOne({
          "customer.email": args.email,
        }).then(async (convo: IConversation | null) => {
          const generatedOtp = {
            code: otp,
            expiresAt: addMinutes(new Date(), 15),
          }

          // Check if conv is already existing else create a new convo
          if (convo) {
            const pendingOtp = convo.otps.filter(
              (otp) => otp.expiresAt > new Date(),
            )
            if (pendingOtp.length >= 1) {
              console.log(pendingOtp)
              await transporter.sendMail({
                from: `"One-Time Password for Help Chat Access" <${process.env.SMTP_USER}>`,
                to: args.email,
                cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
                subject: `Send OTP`,
                html: await render(
                  createElement(OTPEmail, {
                    email: args.email,
                    otp: pendingOtp[0]?.code || "",
                  }),
                ),
              })
              return
            }
            await Conversation.findByIdAndUpdate(convo._id, {
              $push: {
                otps: generatedOtp,
              },
            })
          } else {
            await Conversation.create({
              customer: {
                name: "",
                email: args.email,
              },
              otps: [generatedOtp],
              assignedAgent: null,
              lastMessage: null,
            })
          }
          await transporter.sendMail({
            from: `"One-Time Password for Help Chat Access" <${process.env.SMTP_USER}>`,
            to: args.email,
            cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
            subject: `Send OTP`,
            html: await render(
              createElement(OTPEmail, { email: args.email, otp }),
            ),
          })
        })

        return {
          ok: true,
          message: "OTP has been sent to your email.",
        }
      } catch (error) {
        throw error
      }
    }),
    verifyOTP: compose(
      validateAuth({
        requireSignIn: false,
      }),
    )(async (_: any, args: { email: string; code: string }) => {
      try {
        const conversation = await Conversation.findOne({
          "customer.email": args.email,
        }).then(async (convo: IConversation | null) => {
          if (convo) {
            const isValid = convo.otps.some(
              (otp) => otp.code == args.code && otp.expiresAt > new Date(),
            )
            if (!isValid)
              throw new GraphQLError("Invalid or expired OTP", {
                extensions: { code: "INVALID_OTP" },
              })
          } else {
            throw new GraphQLError("Conversation not found", {
              extensions: { code: "NOT_FOUND" },
            })
          }
          return convo
        })

        return {
          ok: true,
          message: "OTP has been verified. You can now access the help chat.",
          conversation,
        }
      } catch (error) {
        throw error
      }
    }),
    assignConversationAgent: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.SUPPORT],
      }),
    )(async (_: any, args: { _id: string; agent?: string }) => {
      try {
        const updatedConversation = await Conversation.findByIdAndUpdate(
          args._id,
          {
            assignedAgent: args?.agent,
          },
          {
            new: true,
            populate: "assignedAgent",
          },
        )
        if (!updatedConversation)
          throw new GraphQLError("Invalid updated conversation", {
            extensions: {
              code: "NOT_FOUND",
            },
          })

        return {
          ok: true,
          message: updatedConversation?.assignedAgent
            ? `Assigned ${updatedConversation?.assignedAgent?.name} to conversation (${updatedConversation.customer.email}).`
            : `Unassigned agent from conversation (${updatedConversation.customer.email}).`,
        }
      } catch (error) {
        throw error
      }
    }),
    addCustomerName: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.SUPPORT],
      }),
    )(async (_: any, args: { email: string; name: string }) => {
      try {
        const updatedConversation = await Conversation.findOneAndUpdate(
          { "customer.email": args.email },
          {
            "customer.name": args.name,
          },
          {
            new: true,
            populate: "assignedAgent",
          },
        )
        if (!updatedConversation)
          throw new GraphQLError("Invalid updated conversation", {
            extensions: {
              code: "NOT_FOUND",
            },
          })

        return {
          ok: true,
          message: `Customer name updated for ${updatedConversation.customer.email}`,
        }
      } catch (error) {
        throw error
      }
    }),
    // Message
    sendMessage: compose(
      validateAuth({
        requireSignIn: false,
      }),
    )(
      async (
        _: any,
        args: {
          input: {
            conversation: string
            text: string
            sender: Sender
            // attachment: {
            //   url: string
            //   type: string
            //   size: number
            // }
          }
        },
        ctx: IContext,
      ) => {
        try {
          const conversation = await Conversation.findById(
            args.input.conversation,
          )
          if (!conversation)
            throw new GraphQLError("Invalid conversation", {
              extensions: {
                code: "NOT_FOUND",
              },
            })
          let latestMessage
          switch (args.input.sender) {
            case Sender.CUSTOMER:
              latestMessage = await Message.create(args.input)
              conversation.lastMessage = latestMessage
              await conversation.save()
              break
            case Sender.AGENT:
              if (!ctx.user) {
                throw new GraphQLError("Agent sender must be logged in.", {
                  extensions: { code: "MESSAGE_SENDING_ERROR" },
                })
              }
              latestMessage = await Message.create({
                ...args.input,
                agent: ctx.user._id,
              })
              conversation.lastMessage = latestMessage
              await conversation.save()
              break
          }

          await pubsub.publish(MESSAGE_TRIGGER, {
            newMessage: {
              convoId: conversation._id,
              latestMessage,
            },
          })

          return {
            ok: true,
            message:
              args.input.sender === Sender.AGENT
                ? `Message sent successfully to customer.`
                : `Message sent successfully by agent.`,
            conversation,
          }
        } catch (error) {
          throw error
        }
      },
    ),
  },
  Subscription: {
    newMessage: {
      subscribe: withFilter(
        () => pubsub.asyncIterableIterator(MESSAGE_TRIGGER),
        (payload, variables) => {
          console.log(payload.newMessage.convoId.toString(), variables._id)
          return payload.newMessage.convoId.toString() === variables._id
        },
      ),
      resolve: (payload: any) => {
        return payload.newMessage
      },
    },
  },
}
