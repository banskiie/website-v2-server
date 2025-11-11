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
      })
    )(
      async (
        _: any,
        {
          _id,
          first = 10,
          viewer,
        }: { _id: string; first?: number; viewer: "USER" | "SUPPORT" }
      ) => {
        try {
          // Only paginate the conversation array inside the ticket
          // Get total conversation count first
          const total = await Ticket.aggregate([
            { $match: { _id: new Types.ObjectId(_id) } },
            { $project: { total: { $size: "$conversation" } } },
          ]).then((res) => res[0]?.total ?? 0)

          console.log(viewer)

          const pipeline: PipelineStage[] = [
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
                createdAt: 1,
                updatedAt: 1,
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
              },
            },
          ]

          const result = await Ticket.aggregate(pipeline)
          const ticket = result[0]

          const lastSender =
            ticket.conversation[ticket.conversation.length - 1]?.sender

          if (lastSender && viewer && lastSender !== viewer) {
            ticket.hasNewMessage = false
            await Ticket.findByIdAndUpdate(_id, {
              hasNewMessage: false,
            })
          }

          return {
            ...ticket,
            total,
          }
        } catch (error) {
          throw error
        }
      }
    ),
    tickets: compose(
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
              { email: { $regex: search, $options: "i" } },
              { name: { $regex: search, $options: "i" } },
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
            { $match: matchStage },
            {
              $sort: {
                ...(sort
                  ? { [sort.key]: sort.order === "ASC" ? 1 : -1 }
                  : { updatedAt: -1 }), // Default to sorting by latest updatedAt if no sort is provided
              },
            },
            { $limit: first + 1 },
            {
              $project: {
                email: 1,
                name: 1,
                lastSentAt: 1,
                hasNewMessage: 1,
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
      }
    ),
  },
  Mutation: {
    addTicketUserName: compose(
      validateAuth({
        requireSignIn: false,
      })
    )(async (_: any, args: { email: string; name: string }) => {
      try {
        const updatedTicket = await Ticket.findOneAndUpdate(
          { email: args.email },
          {
            name: args.name,
          }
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
    sendOTP: compose(
      validateAuth({
        requireSignIn: false,
      })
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
          cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
          subject: `Send OTP`,
          html: await render(
            createElement(OTPEmail, { email: args.email, otp })
          ),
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
      })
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
            }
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
      })
    )(async (_: any, args: { email: string; message: string }) => {
      try {
        const newMessage = {
          sender: TicketSender.USER,
          message: args.message,
          timestamp: new Date(),
        }

        const ticket = await Ticket.findOneAndUpdate(
          { email: args.email },
          {
            hasNewMessage: true,
            lastSentAt: newMessage.timestamp,
          },
          { new: true }
        )
        if (!ticket)
          throw new GraphQLError("Ticket not found.", {
            extensions: { code: "TICKET_NOT_FOUND" },
          })

        ticket.conversation.push(newMessage)
        await ticket.save()

        pubsub.publish(MESSAGE_TRIGGER, {
          newMessage: {
            ticketId: ticket._id,
            latestMessage: newMessage,
          },
        })
        pubsub.publish(UPDATE_TRIGGER, {
          ticketUpdated: {
            type: "UPDATE",
            ticket,
          },
        })

        return {
          ok: true,
          message: "Your message has been sent to our support team.",
        }
      } catch (error) {
        throw error
      }
    }),
    sendAgentMessage: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.SUPPORT],
      })
    )(
      async (
        _: any,
        args: { _id: string; agentId: string; message: string },
        ctx: IContext
      ) => {
        try {
          const ticket = await Ticket.findByIdAndUpdate(
            args._id,
            {
              hasNewMessage: true,
              lastSentAt: new Date(),
            },
            { new: true }
          )
          if (!ticket)
            throw new GraphQLError("Ticket not found.", {
              extensions: { code: "TICKET_NOT_FOUND" },
            })

          const newMessage = {
            sender: TicketSender.SUPPORT,
            agent: args.agentId as any, // replace with actual user lookup if needed
            message: args.message,
            timestamp: new Date(),
          }

          ticket.conversation.push(newMessage)
          await ticket.save()

          const agent = await User.findById(args.agentId)

          pubsub.publish(MESSAGE_TRIGGER, {
            newMessage: {
              ticketId: ticket._id,
              latestMessage: {
                ...newMessage,
                agent,
              },
            },
          })
          pubsub.publish(UPDATE_TRIGGER, {
            ticketUpdated: {
              type: "UPDATE",
              ticket,
            },
          })

          return {
            ok: true,
            message: "Your message has been sent to the user.",
          }
        } catch (error) {
          throw error
        }
      }
    ),
  },
  Subscription: {
    newMessage: {
      subscribe: withFilter(
        () => pubsub.asyncIterableIterator(MESSAGE_TRIGGER),
        (payload, variables) => {
          return payload.newMessage.ticketId.toString() === variables._id
        }
      ),
      resolve: (payload: any) => payload.newMessage,
    },
    ticketUpdated: {
      subscribe: () => pubsub.asyncIterableIterator(UPDATE_TRIGGER),
    },
  },
}
