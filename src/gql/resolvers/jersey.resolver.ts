import { endOfDay, startOfDay } from "date-fns"
import { GraphQLError } from "graphql"
import { Types, type PipelineStage } from "mongoose"
import { pubsub } from "../../conf/pubsub.js"
import { fromCursor, toCursor } from "../../helpers/cursor.js"
import { compose, validateAuth, validateInput } from "../../helpers/validate.js"
import Jersey from "../../models/jersey.model.js"
import type { IDataTableInput } from "../../types/shared.interface.js"
import { Role } from "../../types/user.interface.js"
import {
  CreateJerseySchema,
  UpdateJerseySchema,
} from "../../validators/jersey.validator.js"
import type { IJerseyInput } from "../../types/jersey.interface.js"

const SUB_TRIGGER = "JERSEY_CHANGED"

export default {
  Query: {
    jersey: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
      })
    )(async (_: any, args: { _id: string }) => {
      try {
        const jersey = await Jersey.findById(args._id)

        if (!jersey)
          throw new GraphQLError("Jersey not found", {
            extensions: { code: "NOT_FOUND" },
          })
        return jersey
      } catch (error) {
        throw error
      }
    }),
    jerseys: compose(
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
              { playerName: { $regex: search, $options: "i" } },
              { tournamentName: { $regex: search, $options: "i" } },
              { jerseySize: { $regex: search, $options: "i" } },
              { currentStatus: { $regex: search, $options: "i" } },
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
            if (type !== "jersey") throw new Error("Invalid cursor")
            matchStage._id = {
              // If sort is provided, use it to determine the direction of pagination
              ...(sort && sort?.order === "ASC"
                ? { $gt: new Types.ObjectId(id) }
                : { $lt: new Types.ObjectId(id) }),
            }
          }

          // Aggregation Pipeline
          const pipeline: PipelineStage[] = [
            // Create a full name field for easier searching
            {
              $lookup: {
                from: "tournaments",
                localField: "tournament",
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
              $lookup: {
                from: "players",
                localField: "player",
                foreignField: "_id",
                as: "player",
              },
            },
            {
              $unwind: {
                path: "$player",
                preserveNullAndEmptyArrays: true,
              },
            },
            {
              $addFields: {
                tournamentName: "$tournament.name",
                playerName: {
                  $concat: ["$player.firstName", " ", "$player.lastName"],
                },
                currentStatus: { $arrayElemAt: ["$statuses.status", -1] },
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
                size: 1,
                currentStatus: 1,
                playerName: 1,
                tournamentName: 1,
              },
            },
          ]

          // Fetch from DB
          let data = await Jersey.aggregate(pipeline)

          const edges = data.slice(0, first).map((edge) => ({
            node: edge,
            // Encode the cursor
            cursor: toCursor("jersey", edge._id.toString()),
          }))

          // Get total count (remove id and count all documents that match other criteria)
          const total = await Jersey.aggregate([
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
  },
  Mutation: {
    createJersey: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      }),
      validateInput(CreateJerseySchema)
    )(async (_: any, args: { input: IJerseyInput }) => {
      try {
        const jersey = await Jersey.create(args.input)
        pubsub.publish(SUB_TRIGGER, {
          jerseyChanged: { type: "CREATE", jersey },
        })
        return {
          ok: true,
          message: "Jersey created successfully",
        }
      } catch (error) {
        throw error
      }
    }),
    updateJersey: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      }),
      validateInput(UpdateJerseySchema)
    )(async (_: any, args: { input: IJerseyInput }) => {
      try {
        const jersey = await Jersey.findByIdAndUpdate(
          args.input._id,
          args.input,
          {
            new: true,
          }
        )
        if (!jersey)
          throw new GraphQLError("Jersey not found", {
            extensions: { code: "NOT_FOUND" },
          })
        pubsub.publish(SUB_TRIGGER, {
          jerseyChanged: { type: "UPDATE", jersey },
        })
        return {
          ok: true,
          message: "Jersey updated successfully",
        }
      } catch (error) {
        throw error
      }
    }),
    deleteJersey: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      })
    )(async (_: any, args: { _id: string }) => {
      try {
        const jersey = await Jersey.findByIdAndDelete(args._id)
        if (!jersey)
          throw new GraphQLError("Jersey not found", {
            extensions: { code: "NOT_FOUND" },
          })
        pubsub.publish(SUB_TRIGGER, {
          jerseyChanged: { type: "DELETE", jersey },
        })
        return {
          ok: true,
          message: "Jersey deleted successfully",
        }
      } catch (error) {
        throw error
      }
    }),
  },
  Subscription: {
    jerseyChanged: {
      subscribe: () => pubsub.asyncIterableIterator(SUB_TRIGGER),
    },
  },
}
