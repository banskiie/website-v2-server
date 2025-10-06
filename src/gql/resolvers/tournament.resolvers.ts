import { endOfDay, startOfDay } from "date-fns"
import { GraphQLError } from "graphql"
import { Types, type PipelineStage } from "mongoose"
import { pubsub } from "../../conf/pubsub.js"
import { fromCursor, toCursor } from "../../helpers/cursor.js"
import { compose, validateAuth, validateInput } from "../../helpers/validate.js"
import Tournament from "../../models/tournament.model.js"
import type { IDataTableInput } from "../../types/shared.interface.js"
import { type ITournament } from "../../types/tournament.interface.js"
import { Role } from "../../types/user.interface.js"
import {
  CreateTournamentSchema,
  UpdateTournamentSchema,
} from "./../../validators/tournament.validator.js"

const SUB_TRIGGER = "TOURNAMENT_CHANGED"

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

        return tournament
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
            if (type !== "name") throw new Error("Invalid cursor")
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
                  : { _id: -1 }), // Default to sorting by latest _id if no sort is provided
              },
            },
            { $limit: first + 1 },
            {
              $project: {
                name: 1,
                "settings.hasEarlyBird": 1,
                "settings.hasFreeJersey": 1,
                "dates.registrationStart": 1,
                "dates.registrationEnd": 1,
                "dates.registrationPaymentEnd": 1,
                "dates.tournamentStart": 1,
                "dates.tournamentEnd": 1,
                createdAt: 1,
                updatedAt: 1,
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
                ? edges[edges.length - 1]?.cursor ?? null
                : null,
              hasNextPage: data.length > first,
            },
          }
        } catch (error) {
          throw error
        }
      }
    ),
    tournamentOptions: compose(validateAuth())(async () => {
      try {
        const tournaments = await Tournament.find({ isActive: true }).select(
          "_id name"
        )
        if (!tournaments)
          throw new GraphQLError("Tournaments not found", {
            extensions: { code: "NOT_FOUND" },
          })

        return tournaments.map((u) => ({ label: u.name, value: u._id }))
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
    )(async (_: any, args: { input: ITournament }) => {
      try {
        const tournament = await Tournament.create(args.input)
        pubsub.publish(SUB_TRIGGER, {
          tournamentChanged: { type: "CREATE", tournament },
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
    )(async (_: any, args: { input: ITournament }) => {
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
          tournamentChanged: { type: "UPDATE", tournament },
        })
        return {
          ok: true,
          message: "Tournament updated successfully",
        }
      } catch (error) {
        throw error
      }
    }),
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
