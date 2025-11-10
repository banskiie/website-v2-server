import { addMinutes } from "date-fns"
import { GraphQLError } from "graphql"
import { compose, validateAuth } from "../../helpers/validate.js"

import { transporter } from "../../lib/mailer.js"
import { render } from "@react-email/components"
import { createElement } from "react"
import OTPEmail from "../../../emails/otp-email.js"
import Ticket from "../../models/ticket.model.js"
import { TicketSender } from "../../types/ticket.interface.js"
import type { IContext } from "../../types/shared.interface.js"
import { pubsub } from "../../conf/pubsub.js"
import { withFilter } from "graphql-subscriptions"
import User from "../../models/user.model.js"
import { Types, type PipelineStage } from "mongoose"
import { Role } from "../../types/user.interface.js"

const SUB_TRIGGER = "NEW_MESSAGE"

export default {
  Query: {
    ticket: compose(
      validateAuth({
        requireSignIn: false,
      })
    )(async (_: any, { _id, first = 10 }: { _id: string; first?: number }) => {
      try {
        // Only paginate the conversation array inside the ticket
        // Get total conversation count first
        const total = await Ticket.aggregate([
          { $match: { _id: new Types.ObjectId(_id) } },
          { $project: { total: { $size: "$conversation" } } },
        ]).then((res) => res[0]?.total ?? 0)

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

        return {
          ...result[0],
          total,
        }
      } catch (error) {
        throw error
      }
    }),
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
          const pendingOtps = existingTicket.otps.filter(
            (otp) => !otp.isVerified && new Date(otp.expiresAt) > new Date()
          )
          if (pendingOtps.length >= 1)
            throw new GraphQLError("You have a pending OTP request.", {
              extensions: { code: "PENDING_OTP" },
            })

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

        pubsub.publish(SUB_TRIGGER, {
          newMessage: {
            ticketId: ticket._id,
            latestMessage: newMessage,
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
              hasNewMessage: false,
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

          pubsub.publish(SUB_TRIGGER, {
            newMessage: {
              ticketId: ticket._id,
              latestMessage: {
                ...newMessage,
                agent,
              },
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
        () => pubsub.asyncIterableIterator(SUB_TRIGGER),
        (payload, variables) => {
          return payload.newMessage.ticketId.toString() === variables._id
        }
      ),
      resolve: (payload: any) => payload.newMessage,
    },
  },
}
