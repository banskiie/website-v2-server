import { addMinutes, endOfDay, startOfDay } from "date-fns"
import { GraphQLError } from "graphql"
import { compose, validateAuth } from "../../helpers/validate.js"

import { transporter } from "../../lib/mailer.js"
import { render } from "@react-email/components"
import { createElement } from "react"
import OTPEmail from "../../../emails/otp-email.js"
import Ticket from "../../models/ticket.model.js"
import { TicketSender } from "../../types/ticket.interface.js"
import type { IContext, IDataTableInput } from "../../types/shared.interface.js"
import { pubsub } from "../../conf/pubsub.js"
import { withFilter } from "graphql-subscriptions"
import User from "../../models/user.model.js"
import { Types, type PipelineStage } from "mongoose"
import { Role } from "../../types/user.interface.js"
import { fromCursor, toCursor } from "../../helpers/cursor.js"

const MESSAGE_TRIGGER = "NEW_MESSAGE"
const UPDATE_TRIGGER = "TICKET_UPDATED"

export default {
  Query: {
    ticket: compose(
      validateAuth({
        requireSignIn: false,
      }),
    )(
      async (
        _: any,
        {
          _id,
          first = 10,
          viewer,
        }: { _id: string; first?: number; viewer: "USER" | "SUPPORT" },
      ) => {
        try {
          await Ticket.findByIdAndUpdate(
            new Types.ObjectId(_id),
            {
              $addToSet: {
                "conversation.$[msg].readBy": viewer,
              },
            },
            {
              arrayFilters: [{ "msg.readBy": { $ne: viewer } }],
            },
          )

          // Only paginate the conversation array inside the ticket
          // Get total conversation count first
          const total = await Ticket.aggregate([
            { $match: { _id: new Types.ObjectId(_id) } },
            { $project: { total: { $size: "$conversation" } } },
          ]).then((res) => res[0]?.total ?? 0)

          const pipeline: PipelineStage[] = [
            {
              $lookup: {
                from: "users",
                localField: "assignedTo",
                foreignField: "_id",
                as: "assignedTo",
              },
            },
            {
              $unwind: {
                path: "$assignedTo",
                preserveNullAndEmptyArrays: true,
              },
            },
            { $match: { _id: new Types.ObjectId(_id) } },
            {
              $project: {
                email: 1,
                name: 1,
                conversation: {
                  $slice: [
                    {
                      $reverseArray: "$conversation",
                    },
                    0,
                    first,
                  ],
                },
                assignedTo: 1,
              },
            },
            {
              $unwind: {
                path: "$conversation",
                preserveNullAndEmptyArrays: true,
              },
            },
            {
              $lookup: {
                from: "users",
                localField: "conversation.agent",
                foreignField: "_id",
                as: "agent",
              },
            },
            {
              $addFields: {
                // Ensure readBy is always an array to avoid $in error
                "conversation.readBy": {
                  $cond: [
                    {
                      $in: [viewer, { $ifNull: ["$conversation.readBy", []] }],
                    },
                    { $ifNull: ["$conversation.readBy", []] },
                    {
                      $setUnion: [
                        { $ifNull: ["$conversation.readBy", []] },
                        [viewer],
                      ],
                    },
                  ],
                },
                "conversation.agent": { $arrayElemAt: ["$agent", 0] },
              },
            },
            {
              $group: {
                _id: "$_id",
                email: { $first: "$email" },
                name: { $first: "$name" },
                createdAt: { $first: "$createdAt" },
                updatedAt: { $first: "$updatedAt" },
                conversation: { $push: "$conversation" },
                assignedTo: { $first: "$assignedTo" },
              },
            },
          ]

          const result = await Ticket.aggregate(pipeline)
          let ticket = result[0]

          return {
            ...ticket,
            total,
          }
        } catch (error) {
          throw error
        }
      },
    ),
    ticketAgent: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
      }),
    )(async (_: any, { _id }: { _id: string }) => {
      try {
        const ticket = await Ticket.findById(_id).populate("assignedTo")
        if (!ticket) {
          throw new GraphQLError("Ticket not found.", {
            extensions: { code: "TICKET_NOT_FOUND" },
          })
        }
        return ticket
      } catch (error) {
        throw error
      }
    }),
    tickets: compose(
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
              { email: { $regex: search, $options: "i" } },
              { name: { $regex: search, $options: "i" } },
              {
                lastMessageSent: { $regex: search, $options: "i" },
              },
              {
                assignedAgent: { $regex: search, $options: "i" },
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
            if (type !== "ticket") throw new Error("Invalid cursor")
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
                localField: "assignedTo",
                foreignField: "_id",
                as: "assignedTo",
              },
            },
            {
              $addFields: {
                hasNewMessages: {
                  $anyElementTrue: {
                    $map: {
                      input: "$conversation",
                      as: "message",
                      in: { $not: { $in: ["SUPPORT", "$$message.readBy"] } },
                    },
                  },
                },
                lastMessageSent: {
                  $arrayElemAt: ["$conversation.message", -1],
                },
                lastMessageSentIsAttachment: {
                  $cond: {
                    if: {
                      $and: [
                        { $gt: [{ $size: "$conversation" }, 0] },
                        {
                          $ne: [
                            {
                              $arrayElemAt: ["$conversation.attachment", -1],
                            },
                            null,
                          ],
                        },
                      ],
                    },
                    then: true,
                    else: false,
                  },
                },
                assignedAgent: {
                  $arrayElemAt: ["$assignedTo.name", 0],
                },
              },
            },
            { $match: matchStage },
            {
              $sort: {
                ...(sort
                  ? { [sort.key]: sort.order === "ASC" ? 1 : -1 }
                  : { lastSentAt: -1 }), // Default to sorting by latest updatedAt if no sort is provided
              },
            },
            { $limit: first + 1 },
            {
              $project: {
                email: 1,
                name: 1,
                lastSentAt: 1,
                hasNewMessages: 1,
                lastMessageSent: 1,
                lastMessageSentIsAttachment: 1,
                assignedAgent: 1,
              },
            },
          ]

          // Fetch from DB
          let data = await Ticket.aggregate(pipeline)

          const edges = data.slice(0, first).map((edge) => ({
            node: edge,
            // Encode the cursor
            cursor: toCursor("ticket", edge._id.toString()),
          }))

          // Get total count (remove id and count all documents that match other criteria)
          const total = await Ticket.aggregate([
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
    addTicketUserName: compose(
      validateAuth({
        requireSignIn: false,
      }),
    )(async (_: any, args: { email: string; name: string }) => {
      try {
        const updatedTicket = await Ticket.findOneAndUpdate(
          { email: args.email },
          {
            name: args.name,
          },
        )
        if (!updatedTicket) {
          throw new GraphQLError("Ticket not found.", {
            extensions: { code: "TICKET_NOT_FOUND" },
          })
        }

        return {
          ok: true,
          message: "Name has been updated.",
        }
      } catch (error: any) {
        throw error
      }
    }),
    assignTicket: compose(
      validateAuth({
        requireSignIn: false,
      }),
    )(async (_: any, args: { _id: string; agentId: string }) => {
      try {
        const updatedTicket = await Ticket.findOneAndUpdate(
          { _id: args._id },
          {
            assignedTo: args.agentId,
          },
          {
            new: true,
          },
        )
        if (!updatedTicket) {
          throw new GraphQLError("Ticket not found.", {
            extensions: { code: "TICKET_NOT_FOUND" },
          })
        }

        pubsub.publish(UPDATE_TRIGGER, {
          ticketUpdated: {
            type: "UPDATE",
            ticket: {
              ...updatedTicket.toObject(),
              lastMessageSent:
                updatedTicket.conversation.slice(-1)[0]?.message || "",
              assignedAgent: await User.findById(args.agentId).then(
                (user) => user?.name || "",
              ),
              hasNewMessages: !!(await Ticket.exists({
                _id: updatedTicket._id,
                conversation: {
                  $elemMatch: {
                    sender: TicketSender.USER,
                    readBy: { $ne: TicketSender.SUPPORT },
                  },
                },
              })),
              lastMessageSentIsAttachment:
                false,
            },
          },
        })

        return {
          ok: true,
          message: "Assigned agent has been updated.",
        }
      } catch (error: any) {
        throw error
      }
    }),

    sendOTP: compose(
      validateAuth({
        requireSignIn: false,
      }),
    )(async (_: any, args: { email: string }) => {
      try {
        const otp = Math.floor(100000 + Math.random() * 900000).toString()
        const existingTicket = await Ticket.findOne({ email: args.email })

        // Add new OTP to ticket or create new ticket
        if (existingTicket) {
          existingTicket.otps.push({
            code: otp,
            expiresAt: addMinutes(new Date(), 15),
            isVerified: false,
          }) // expires in 15 min
          await existingTicket.save()
        } else {
          await Ticket.create({
            email: args.email,
            name: "",
            otps: [
              {
                code: otp,
                expiresAt: addMinutes(new Date(), 15),
                isVerified: false,
              },
            ],
            conversation: [],
          })
        }

        await transporter.sendMail({
          from: `"One-Time Password for Help Chat Access" <${process.env.SMTP_USER}>`,
          to: args.email,
          replyTo: [process.env.REPLY_TO, "badmintonchallenge@c-one.ph"].filter(Boolean).join(", "), cc: process.env.CC,
          subject: `Send OTP`,
          html: await render(
            createElement(OTPEmail, { email: args.email, otp }),
          ),
        })

        return {
          ok: true,
          message: "OTP has been sent to your email.",
        }
      } catch (error) {
        console.error(error)
        throw error
      }
    }),
    verifyOTP: compose(
      validateAuth({
        requireSignIn: false,
      }),
    )(async (_: any, args: { email: string; code: string }) => {
      try {
        const ticket = await Ticket.findOne({ email: args.email })
        if (!ticket)
          throw new GraphQLError("No OTP request found for this email.", {
            extensions: { code: "NO_OTP_REQUEST" },
          })

        const isValid = ticket.otps.some((otp) => {
          return otp.code === args.code && !otp.isVerified
        })
        if (!isValid)
          throw new GraphQLError("Invalid OTP. Please try again.", {
            extensions: { code: "INVALID_OTP" },
          })

        const isExpired = ticket.otps.some((otp) => {
          return new Date(otp.expiresAt) > new Date()
        })
        if (!isExpired)
          throw new GraphQLError(
            "Expired OTP. Please request another OTP code.",
            {
              extensions: { code: "EXPIRED_OTP" },
            },
          )

        // Mark OTP as verified
        ticket.otps.map((otp) => {
          if (otp.code === args.code) otp.isVerified = true
        })
        await ticket.save()

        return {
          ok: true,
          message: "OTP has been verified. You can now access the help chat.",
          ticket,
        }
      } catch (error) {
        throw error
      }
    }),
    sendUserMessage: compose(
      validateAuth({
        requireSignIn: false,
      }),
    )(
      async (
        _: any,
        args: {
          email: string
          message: string
          attachment?: { type: string; url: string }
        },
      ) => {
        try {
          await Ticket.findOneAndUpdate(
            {
              email: args.email,
            },
            {
              lastSentAt: new Date(),
              $push: {
                conversation: {
                  sender: TicketSender.USER,
                  message: args.message,
                  timestamp: new Date(),
                  readBy: [TicketSender.USER],
                  attachment: args.attachment || null,
                },
              },
            },
          )

          // Then, update the readBy field for existing messages
          const ticket = await Ticket.findOneAndUpdate(
            {
              email: args.email,
            },
            {
              $addToSet: {
                "conversation.$[msg].readBy": TicketSender.USER,
              },
            },
            {
              new: true,
              arrayFilters: [
                {
                  "msg.sender": TicketSender.SUPPORT,
                  "msg.readBy": { $ne: TicketSender.USER },
                },
              ],
            },
          )
          if (!ticket)
            throw new GraphQLError("Ticket not found.", {
              extensions: { code: "TICKET_NOT_FOUND" },
            })

          const updatedTicket = ticket.toObject()
          const newestMessage =
            updatedTicket.conversation[updatedTicket.conversation.length - 1]

          await pubsub.publish(MESSAGE_TRIGGER, {
            newMessage: {
              ticketId: ticket._id,
              latestMessage: {
                ...newestMessage,
              },
            },
          })
          await pubsub.publish(UPDATE_TRIGGER, {
            ticketUpdated: {
              type: "UPDATE",
              ticket: {
                ...updatedTicket,
                lastMessageSent: newestMessage?.message,
                assignedAgent: await User.findById(ticket.assignedTo).then(
                  (user) => user?.name || "",
                ),
                hasNewMessages: !!(await Ticket.exists({
                  _id: ticket._id,
                  conversation: {
                    $elemMatch: {
                      sender: TicketSender.USER,
                      readBy: { $ne: TicketSender.SUPPORT },
                    },
                  },
                })),
                lastMessageSentIsAttachment: !!args.attachment,
              },
            },
          })

          return {
            ok: true,
            message: "Your message has been sent to our support team.",
          }
        } catch (error) {
          throw error
        }
      },
    ),
    sendAgentMessage: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.SUPPORT],
      }),
    )(
      async (
        _: any,
        args: {
          _id: string
          agentId: string
          message: string
          attachment?: { type: string; url: string }
        },
        ctx: IContext,
      ) => {
        try {
          // First, push the new message to the conversation array
          await Ticket.findByIdAndUpdate(args._id, {
            lastSentAt: new Date(),
            $push: {
              conversation: {
                sender: TicketSender.SUPPORT,
                message: args.message,
                timestamp: new Date(),
                readBy: [TicketSender.SUPPORT],
                agent: args.agentId,
                attachment: args.attachment || null,
              },
            },
          })

          // Then, update the readBy field for existing messages
          const ticket = await Ticket.findByIdAndUpdate(
            args._id,
            {
              $addToSet: {
                "conversation.$[msg].readBy": TicketSender.SUPPORT,
              },
            },
            {
              new: true,
              arrayFilters: [
                {
                  "msg.sender": TicketSender.USER,
                  "msg.readBy": { $ne: TicketSender.SUPPORT },
                },
              ],
            },
          )
          if (!ticket)
            throw new GraphQLError("Ticket not found.", {
              extensions: { code: "TICKET_NOT_FOUND" },
            })

          const updatedTicket = ticket.toObject()
          const newestMessage =
            updatedTicket.conversation[updatedTicket.conversation.length - 1]

          await pubsub.publish(MESSAGE_TRIGGER, {
            newMessage: {
              ticketId: ticket._id,
              latestMessage: {
                ...newestMessage,
                agent: await User.findById(args.agentId),
              },
            },
          })

          await pubsub.publish(UPDATE_TRIGGER, {
            ticketUpdated: {
              type: "UPDATE",
              ticket: {
                ...updatedTicket,
                lastMessageSent: newestMessage?.message,
                assignedAgent: await User.findById(ticket.assignedTo).then(
                  (user) => user?.name || "",
                ),
                hasNewMessages: !!(await Ticket.exists({
                  _id: ticket._id,
                  conversation: {
                    $elemMatch: {
                      sender: TicketSender.USER,
                      readBy: { $ne: TicketSender.SUPPORT },
                    },
                  },
                })),
                lastMessageSentIsAttachment: !!args.attachment,
              },
            },
          })
          return {
            ok: true,
            message: "Your message has been sent to the user.",
          }
        } catch (error) {
          console.error(error)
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
          // console.log(payload, variables)
          return payload.newMessage.ticketId.toString() === variables._id
        },
      ),
      resolve: (payload: any) => payload.newMessage,
    },
    ticketUpdated: {
      subscribe: () => pubsub.asyncIterableIterator(UPDATE_TRIGGER),
    },
  },
}
