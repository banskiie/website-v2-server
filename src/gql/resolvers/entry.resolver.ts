import { addDays, endOfDay, startOfDay } from "date-fns"
import { GraphQLError } from "graphql"
import { Types, type PipelineStage } from "mongoose"
import { pubsub } from "../../conf/pubsub.js"
import { fromCursor, toCursor } from "../../helpers/cursor.js"
import { compose, validateAuth, validateInput } from "../../helpers/validate.js"
import Entry from "../../models/entry.model.js"
import type { IContext, IDataTableInput } from "../../types/shared.interface.js"
import { Role } from "../../types/user.interface.js"
import {
  AssignPlayersSchema,
  CreateEntrySchema,
  RegisterEntrySchema,
  UpdateEntrySchema,
} from "../../validators/entry.validator.js"
import type {
  IAssignPlayersInput,
  IEntryInput,
} from "../../types/entry.interface.js"
import { transporter } from "../../lib/mailer.js"
import Tournament from "../../models/tournament.model.js"
import Event from "../../models/event.model.js"
import { render } from "@react-email/components"
import RegistrationConfirmationEmail from "../../../emails/registration-email.js"
import { createElement } from "react"
import Player from "../../models/player.model.js"

const SUB_TRIGGER = "ENTRY_CHANGED"

const entryResolvers = {
  Query: {
    entry: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
      })
    )(async (_: any, args: { _id: string }) => {
      try {
        const entry = await Entry.findById(args._id)

        if (!entry)
          throw new GraphQLError("Entry not found", {
            extensions: { code: "NOT_FOUND" },
          })
        return entry
      } catch (error) {
        throw error
      }
    }),
    entries: compose(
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
              { entryNumber: { $regex: search, $options: "i" } },
              { entryKey: { $regex: search, $options: "i" } },
              { referenceNumber: { $regex: search, $options: "i" } },
              { eventName: { $regex: search, $options: "i" } },
              { tournamentName: { $regex: search, $options: "i" } },
              { club: { $regex: search, $options: "i" } },
              {
                "playerList.player1Name": { $regex: search, $options: "i" },
              },
              {
                "playerList.player2Name": { $regex: search, $options: "i" },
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
            if (type !== "entry") throw new Error("Invalid cursor")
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
                from: "events",
                localField: "event",
                foreignField: "_id",
                as: "event",
              },
            },
            {
              $unwind: {
                path: "$event",
                preserveNullAndEmptyArrays: true,
              },
            },
            {
              $lookup: {
                from: "tournaments",
                localField: "event.tournament",
                foreignField: "_id",
                as: "tournament",
              },
            },
            {
              $unwind: {
                path: "$tournament",
                preserveNullAndEmptyArrays: true,
              },
            },
            {
              $addFields: {
                referenceNumber: {
                  $concat: ["$entryNumber", "_", "$entryKey"],
                },
                eventName: "$event.name",
                tournamentName: "$tournament.name",
                playerList: {
                  player1Name: {
                    $concat: [
                      "$player1Entry.firstName",
                      " ",
                      "$player1Entry.lastName",
                    ],
                  },
                  player2Name: {
                    $concat: [
                      "$player2Entry.firstName",
                      " ",
                      "$player2Entry.lastName",
                    ],
                  },
                },
                currentStatus: {
                  $arrayElemAt: ["$statuses.status", -1],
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
                entryNumber: 1,
                eventName: 1,
                tournamentName: 1,
                playerList: 1,
                club: 1,
                isInSoftware: 1,
                isEarlyBird: 1,
                currentStatus: 1,
              },
            },
          ]

          // Fetch from DB
          let data = await Entry.aggregate(pipeline)

          const edges = data.slice(0, first).map((edge) => ({
            node: edge,
            // Encode the cursor
            cursor: toCursor("entry", edge._id.toString()),
          }))

          // Get total count (remove id and count all documents that match other criteria)
          const total = await Entry.aggregate([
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
    entryEventAmount: compose(
      validateAuth({
        requireSignIn: false,
      })
    )(async (_: any, args: { referenceNumber: string }) => {
      try {
        let checkDate = undefined // date to check early bird against
        const [entryNumber, entryKey] = args.referenceNumber.split("_")
        const entry = await Entry.findOne({ entryNumber, entryKey }).populate(
          "event"
        )
        if (!entry)
          throw new GraphQLError("Entry not found", {
            extensions: { code: "NOT_FOUND" },
          })
        const tournament = await Tournament.findById(entry.event.tournament)
        if (!tournament)
          throw new GraphQLError("Tournament not found", {
            extensions: { code: "NOT_FOUND" },
          })

        const levelVerification = entry.statuses.find(
          (s) => s.status === "LEVEL_VERIFIED"
        )
        if (levelVerification)
          checkDate = addDays(endOfDay(levelVerification.date), 3) // 3 days after level verified date, still early bird

        const now = new Date()
        const { earlyBirdRegistrationEnd } = tournament.dates
        // Check if the entry is within the early bird registration period
        const isEarlyBird =
          (now <=
            // If check date is not undefined and is later than early bird end date, use check date
            (!!(checkDate != undefined && checkDate > earlyBirdRegistrationEnd!)
              ? checkDate
              : earlyBirdRegistrationEnd!) ||
            entry.isEarlyBird) &&
          tournament.settings.hasEarlyBird

        const eventAmount =
          (entry.event?.type === "DOUBLES" ? 2 : 1) *
          parseInt(
            String(
              // Get early bird price if applicable
              isEarlyBird
                ? entry.event.earlyBirdPricePerPlayer || 0
                : entry.event.pricePerPlayer || 0
            )
          )

        return eventAmount
      } catch (error) {
        console.error(error)
        throw error
      }
    }),
  },
  Mutation: {
    registerEntry: compose(
      validateAuth({
        requireSignIn: false,
      }),
      validateInput(RegisterEntrySchema)
    )(async (_: any, args: { input: IEntryInput }, ctx: IContext) => {
      try {
        const entry = await Entry.create(args.input)

        // Notify via subscription
        pubsub.publish(SUB_TRIGGER, {
          entryChanged: { type: "REGISTER", entry },
        })

        const event = await Event.findById(args.input.event)
        if (!event)
          throw new GraphQLError("Event not found", {
            extensions: { code: "NOT_FOUND" },
          })

        const tournament = await Tournament.findById(event.tournament!)
        if (!tournament)
          throw new GraphQLError("Tournament not found", {
            extensions: { code: "NOT_FOUND" },
          })

        return {
          ok: true,
          message: "Entry registered successfully",
        }
      } catch (error) {
        console.log(error)
        throw error
      }
    }),
    createEntry: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
      }),
      validateInput(CreateEntrySchema)
    )(async (_: any, args: { input: IEntryInput }, ctx: IContext) => {
      try {
        const entry = await Entry.create(args.input)

        // reusing another resolver
        await entryResolvers.Mutation.assignPlayers(
          _,
          {
            input: {
              entry: entry._id.toString(),
              isPlayer1New: !!args.input.isPlayer1New,
              isPlayer2New: !!args.input.isPlayer2New,
              connectedPlayer1: args.input.connectedPlayer1,
              connectedPlayer2: args.input.connectedPlayer2,
              migratePlayer1Data: args.input.migratePlayer1Data,
              migratePlayer2Data: args.input.migratePlayer2Data,
            },
          },
          ctx
        )

        const event = await Event.findById(args.input.event)
        if (!event)
          throw new GraphQLError("Event not found", {
            extensions: { code: "NOT_FOUND" },
          })

        const tournament = await Tournament.findById(event.tournament!)
        if (!tournament)
          throw new GraphQLError("Tournament not found", {
            extensions: { code: "NOT_FOUND" },
          })

        // Email user and admin about new entry 1
        await transporter.sendMail({
          from: `"${tournament.name}" <${process.env.SMTP_USER}>`,
          to: [entry.player1Entry.email, entry.player2Entry?.email]
            .filter(Boolean)
            .join(", "),
          cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
          subject: `${tournament.name} | Registration Under Review`,
          html: await render(
            createElement(RegistrationConfirmationEmail, {
              entry,
              event,
              tournament,
            })
          ),
        })

        // Notify via subscription
        pubsub.publish(SUB_TRIGGER, { entryChanged: { type: "CREATE", entry } })

        return {
          ok: true,
          message: "Entry created successfully",
        }
      } catch (error) {
        throw error
      }
    }),
    updateEntry: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
      }),
      validateInput(UpdateEntrySchema)
    )(async (_: any, args: { input: IEntryInput }) => {
      try {
        const entry = await Entry.findByIdAndUpdate(
          args.input._id,
          args.input,
          {
            new: true,
          }
        )
        if (!entry)
          throw new GraphQLError("Entry not found", {
            extensions: { code: "NOT_FOUND" },
          })
        pubsub.publish(SUB_TRIGGER, { entryChanged: { type: "UPDATE", entry } })
        return {
          ok: true,
          message: "Entry updated successfully",
        }
      } catch (error) {
        throw error
      }
    }),
    assignPlayers: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
      }),
      validateInput(AssignPlayersSchema)
    )(async (_: any, args: { input: IAssignPlayersInput }, ctx: IContext) => {
      try {
        const entry = await Entry.findById(args.input.entry)
        if (!entry)
          throw new GraphQLError("Entry not found", {
            extensions: { code: "NOT_FOUND" },
          })

        // Assign Player 1
        if (args.input.isPlayer1New && entry?.player1Entry) {
          const newPlayer1 = await Player.create({
            firstName: entry?.player1Entry.firstName,
            middleName: entry?.player1Entry.middleName || "",
            lastName: entry?.player1Entry.lastName,
            suffix: entry?.player1Entry.suffix || "",
            gender: entry?.player1Entry.gender,
            birthDate: entry?.player1Entry.birthDate,
            email: entry?.player1Entry.email,
          })
          entry?.set("connectedPlayer1", newPlayer1._id)
        } else if (!args.input.isPlayer1New && args.input.connectedPlayer1) {
          entry?.set("connectedPlayer1", args.input.connectedPlayer1)
        }

        // Migrate New Player 1 Data
        if (args.input.migratePlayer1Data && args.input.connectedPlayer1) {
          const player1 = await Player.findById(args.input.connectedPlayer1)
          if (!player1)
            throw new GraphQLError("Player 1 not found", {
              extensions: { code: "NOT_FOUND" },
            })
          const migrationPlayer1Data = Object.entries(
            args.input.migratePlayer1Data
          ).reduce(
            (acc, [key, value]) => {
              if (value) {
                acc[key] =
                  entry?.player1Entry[key as keyof typeof entry.player1Entry]
              }
              return acc
            },
            {} as Record<string, any>
          )
          console.log("Test")
          player1.set({ ...migrationPlayer1Data })
          await player1.save()
        }

        // Assign Player 2
        if (args.input.isPlayer2New && entry?.player2Entry) {
          const newPlayer2 = await Player.create({
            firstName: entry?.player2Entry.firstName,
            middleName: entry?.player2Entry.middleName || "",
            lastName: entry?.player2Entry.lastName,
            suffix: entry?.player2Entry.suffix || "",
            gender: entry?.player2Entry.gender,
            birthDate: entry?.player2Entry.birthDate,
            email: entry?.player2Entry.email,
          })
          entry?.set("connectedPlayer2", newPlayer2._id)
        } else if (!args.input.isPlayer2New && args.input.connectedPlayer2) {
          entry?.set("connectedPlayer2", args.input.connectedPlayer2)
        }

        // Migrate New Player 2 Data
        if (
          args.input.migratePlayer2Data &&
          args.input.connectedPlayer2 &&
          entry?.player2Entry
        ) {
          const player2 = await Player.findById(args.input.connectedPlayer2)
          if (!player2)
            throw new GraphQLError("Player 2 not found", {
              extensions: { code: "NOT_FOUND" },
            })
          const migrationPlayer2Data = Object.entries(
            args.input.migratePlayer2Data
          ).reduce(
            (acc, [key, value]) => {
              if (value && entry.player2Entry) {
                acc[key] =
                  entry.player2Entry[key as keyof typeof entry.player2Entry]
              }
              return acc
            },
            {} as Record<string, any>
          )
          player2.set({ ...migrationPlayer2Data })
          await player2.save()
        }

        entry?.set("statuses", [
          ...entry.statuses,
          {
            status: "ASSIGNED",
            date: new Date(),
            by: ctx.user ? ctx.user._id : null,
          },
        ])
        await entry?.save()

        pubsub.publish(SUB_TRIGGER, { entryChanged: { type: "ASSIGN", entry } })
        return {
          ok: true,
          message: "Players assigned successfully",
        }
      } catch (error) {
        throw error
      }
    }),
    deleteEntry: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      })
    )(async (_: any, args: { _id: string }) => {
      try {
        const entry = await Entry.findByIdAndDelete(args._id)
        if (!entry)
          throw new GraphQLError("Entry not found", {
            extensions: { code: "NOT_FOUND" },
          })
        pubsub.publish(SUB_TRIGGER, { entryChanged: { type: "DELETE", entry } })
        return {
          ok: true,
          message: "Entry deleted successfully",
        }
      } catch (error) {
        throw error
      }
    }),
  },
  Subscription: {
    entryChanged: {
      subscribe: () => pubsub.asyncIterableIterator(SUB_TRIGGER),
    },
  },
}

export default entryResolvers
