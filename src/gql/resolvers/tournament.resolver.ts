import { endOfDay, startOfDay } from "date-fns"
import { GraphQLError } from "graphql"
import { Types, type PipelineStage } from "mongoose"
import { pubsub } from "../../conf/pubsub.js"
import { fromCursor, toCursor } from "../../helpers/cursor.js"
import { compose, validateAuth, validateInput } from "../../helpers/validate.js"
import Tournament from "../../models/tournament.model.js"
import type { IContext, IDataTableInput } from "../../types/shared.interface.js"
import {
  type ITournament,
  type ICreateTournamentInput,
  type IUpdateTournamentInput,
} from "../../types/tournament.interface.js"
import { Role } from "../../types/user.interface.js"
import {
  CreateTournamentSchema,
  UpdateTournamentSchema,
} from "../../validators/tournament.validator.js"
import Event from "../../models/event.model.js"

const SUB_TRIGGER = "TOURNAMENT_CHANGED"

const generateTournamentNode = async (tournament: ITournament) => ({
  _id: tournament._id,
  name: tournament.name,
  hasEarlyBird: tournament.settings.hasEarlyBird,
  hasFreeJersey: tournament.settings.hasFreeJersey,
  hasGuidelines: tournament.settings.hasGuidelines,
  tournamentStart: tournament.dates.tournamentStart,
  tournamentEnd: tournament.dates.tournamentEnd,
  eventCount: await Event.countDocuments({
    tournament: tournament._id,
  }),
  isActive: tournament.isActive,
})

export default {
  Query: {
    tournament: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
      })
    )(async (_: any, args: { _id: string }) => {
      try {
        const tournament = await Tournament.findById(args._id)

        if (!tournament)
          throw new GraphQLError("Tournament not found", {
            extensions: { code: "NOT_FOUND" },
          })

        return {
          ...tournament.toObject(),
          events: await Event.find({ tournament: tournament._id }), // Add events
        }
      } catch (error) {
        throw error
      }
    }),
    tournaments: compose(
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
            matchStage.$or = [{ name: { $regex: search, $options: "i" } }]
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
                  const [start, end] = value.split("_").map((date, index) => {
                    if (index === 0) return startOfDay(new Date(date)) // Start
                    if (index === 1) return endOfDay(new Date(date))
                  })
                  if (!start || !end) return
                  if (key === "tournamentDates") {
                    return {
                      $or: [
                        { tournamentStart: { $gte: start, $lte: end } },
                        { tournamentEnd: { $gte: start, $lte: end } },
                      ],
                    }
                  }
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
            if (type !== "tournament") throw new Error("Invalid cursor")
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
                localField: "_id",
                foreignField: "tournament",
                as: "events",
              },
            },
            {
              $addFields: {
                eventCount: { $size: "$events" },
                hasFreeJersey: "$settings.hasFreeJersey",
                hasEarlyBird: "$settings.hasEarlyBird",
                hasGuidelines: "$settings.hasGuidelines",
                tournamentStart: "$dates.tournamentStart",
                tournamentEnd: "$dates.tournamentEnd",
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
                name: 1,
                hasEarlyBird: 1,
                hasFreeJersey: 1,
                hasGuidelines: 1,
                tournamentStart: 1,
                tournamentEnd: 1,
                eventCount: 1,
                isActive: 1,
              },
            },
          ]

          // Fetch from DB
          let data = await Tournament.aggregate(pipeline)

          const edges = data.slice(0, first).map((edge) => ({
            node: edge,
            // Encode the cursor
            cursor: toCursor("tournament", edge._id.toString()),
          }))

          // Get total count (remove id and count all documents that match other criteria)
          const total = await Tournament.aggregate([
            {
              $lookup: {
                from: "events",
                localField: "_id",
                foreignField: "tournament",
                as: "events",
              },
            },
            {
              $addFields: {
                eventCount: { $size: "$events" },
                hasFreeJersey: "$settings.hasFreeJersey",
                hasEarlyBird: "$settings.hasEarlyBird",
                tournamentStart: "$dates.tournamentStart",
                tournamentEnd: "$dates.tournamentEnd",
              },
            },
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
    tournamentOptions: compose()(async () => {
      return await Tournament.find({ isActive: true })
        .select(
          "_id name settings.hasEarlyBird settings.hasFreeJersey settings.ticket settings.maxEntriesPerPlayer dates.registrationStart dates.registrationEnd dates.earlyBirdRegistrationEnd dates.earlyBirdPaymentEnd dates.registrationPaymentEnd dates.tournamentStart dates.tournamentEnd"
        )
        .then((response) =>
          response.map((val) => ({
            label: val.name,
            value: val._id,
            hasEarlyBird: val.settings.hasEarlyBird,
            hasFreeJersey: val.settings.hasFreeJersey,
            hasGuidelines: val.settings.hasGuidelines,
            ticket: val.settings.ticket,
            maxEntriesPerPlayer: val.settings.maxEntriesPerPlayer,
            earlyBirdRegistrationEnd: val.dates.earlyBirdRegistrationEnd,
            earlyBirdPaymentEnd: val.dates.earlyBirdPaymentEnd,
            registrationStart: val.dates.registrationStart,
            registrationEnd: val.dates.registrationEnd,
            registrationPaymentEnd: val.dates.registrationPaymentEnd,
            tournamentStart: val.dates.tournamentStart,
            tournamentEnd: val.dates.tournamentEnd,
          }))
        )
    }),
    publicTournaments: compose(
      validateAuth({
        requireSignIn: false,
      })
    )(async () => {
      try {
        const tournaments = await Tournament.find({ isActive: true })
        if (!tournaments)
          throw new GraphQLError("Tournaments not found", {
            extensions: { code: "NOT_FOUND" },
          })

        return tournaments.map(async (val) => ({
          ...val.toObject(),
          events: await Event.find({ tournament: val._id }),
        }))
      } catch (error) {
        throw error
      }
    }),
  },
  Mutation: {
    createTournament: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      }),
      validateInput(CreateTournamentSchema)
    )(async (_: any, args: { input: ICreateTournamentInput }) => {
      try {
        const tournament = await Tournament.create({
          ...args.input,
          dates: {
            registrationStart: startOfDay(args.input.dates.registrationStart),
            registrationEnd: endOfDay(args.input.dates.registrationEnd),
            earlyBirdRegistrationEnd: args.input.dates.earlyBirdRegistrationEnd
              ? endOfDay(args.input.dates.earlyBirdRegistrationEnd)
              : null,
            earlyBirdPaymentEnd: args.input.dates.earlyBirdPaymentEnd
              ? endOfDay(args.input.dates.earlyBirdPaymentEnd)
              : null,
            registrationPaymentEnd: endOfDay(
              args.input.dates.registrationPaymentEnd
            ),
            tournamentStart: startOfDay(args.input.dates.tournamentStart),
            tournamentEnd: endOfDay(args.input.dates.tournamentEnd),
          },
        })
        pubsub.publish(SUB_TRIGGER, {
          tournamentChanged: {
            type: "CREATE",
            tournament: await generateTournamentNode(tournament),
          },
        })
        return {
          ok: true,
          message: "Tournament created successfully",
        }
      } catch (error) {
        throw error
      }
    }),
    updateTournament: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      }),
      validateInput(UpdateTournamentSchema)
    )(async (_: any, args: { input: IUpdateTournamentInput }) => {
      try {
        const tournament = await Tournament.findByIdAndUpdate(
          args.input._id,
          args.input,
          { new: true }
        )
        if (!tournament)
          throw new GraphQLError("Tournament not found", {
            extensions: { code: "NOT_FOUND" },
          })
        pubsub.publish(SUB_TRIGGER, {
          tournamentChanged: {
            type: "UPDATE",
            tournament: await generateTournamentNode(tournament),
          },
        })
        return {
          ok: true,
          message: "Tournament updated successfully",
        }
      } catch (error) {
        throw error
      }
    }),
    changeTournamentStatus: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      })
    )(async (_: any, args: { _id: string }, ctx: IContext) => {
      try {
        const tournament = await Tournament.findById(args._id).then(
          (tournament) => {
            if (!tournament)
              throw new GraphQLError("Tournament not found", {
                extensions: { code: "NOT_FOUND" },
              })
            tournament.isActive = !tournament.isActive
            tournament.save()
            return tournament
          }
        )
        pubsub.publish(SUB_TRIGGER, {
          tournamentChanged: {
            type: "UPDATE",
            tournament: await generateTournamentNode(tournament),
          },
        })
        return {
          ok: true,
          message: `Tournament (${tournament.name}) ${tournament.isActive ? "activated" : "deactivated"} successfully.`,
        }
      } catch (error) {
        throw error
      }
    }),
    batchChangeTournamentStatus: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      })
    )(
      async (
        _: any,
        args: { input: { _ids: string[]; isActive: boolean } }
      ) => {
        try {
          await Tournament.updateMany(
            { _id: { $in: args.input._ids } },
            { $set: { isActive: args.input.isActive } }
          )

          const tournaments = await Tournament.find({
            _id: { $in: args.input._ids },
          })

          pubsub.publish(SUB_TRIGGER, {
            tournamentChanged: {
              type: "BATCH_UPDATE",
              tournaments: tournaments.map(
                async (tournament) => await generateTournamentNode(tournament)
              ),
            },
          })

          return {
            ok: true,
            message: `Tournaments (${tournaments.map((u) => u.name).join(", ")}) ${args.input.isActive ? "activated" : "deactivated"} successfully.`,
          }
        } catch (error) {
          throw error
        }
      }
    ),
    deleteTournament: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      })
    )(async (_: any, args: { _id: string }) => {
      try {
        const tournament = Tournament.findByIdAndDelete(args._id)
        if (!tournament)
          throw new GraphQLError("Tournament not found", {
            extensions: { code: "NOT_FOUND" },
          })
        pubsub.publish(SUB_TRIGGER, {
          tournamentChanged: { type: "DELETE", tournament },
        })
        return {
          ok: true,
          message: "Tournament deleted successfully",
        }
      } catch (error) {
        throw error
      }
    }),
  },
  Subscription: {
    tournamentChanged: {
      subscribe: () => pubsub.asyncIterableIterator(SUB_TRIGGER),
    },
  },
}
