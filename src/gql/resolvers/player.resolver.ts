import { endOfDay, startOfDay } from "date-fns"
import { GraphQLError } from "graphql"
import { Types, type PipelineStage } from "mongoose"
import { pubsub } from "../../conf/pubsub.js"
import { fromCursor, toCursor } from "../../helpers/cursor.js"
import { compose, validateAuth, validateInput } from "../../helpers/validate.js"
import Player from "../../models/player.model.js"
import type { IContext, IDataTableInput } from "../../types/shared.interface.js"
import { Role } from "../../types/user.interface.js"
import {
  CreatePlayerSchema,
  UpdatePlayerSchema,
} from "../../validators/player.validator.js"
import type { IPlayerInput } from "../../types/player.interface.js"
import Video from "../../models/video.model.js"

const SUB_TRIGGER = "PLAYER_CHANGED"

export default {
  Query: {
    player: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
      })
    )(async (_: any, args: { _id: string }) => {
      try {
        const player = await Player.findById(args._id)
        if (!player)
          throw new GraphQLError("Player not found", {
            extensions: { code: "NOT_FOUND" },
          })
        const videos = await Video.find({ players: player._id })
        if (!videos)
          throw new GraphQLError("Videos not found", {
            extensions: { code: "NOT_FOUND" },
          })
        return {
          ...player.toObject(),
          videos,
        }
      } catch (error) {
        throw error
      }
    }),
    players: compose(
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
              {
                $expr: {
                  $regexMatch: {
                    input: { $concat: ["$lastName", " ", "$firstName"] },
                    regex: search,
                    options: "i",
                  },
                },
              },
              { name: { $regex: search, $options: "i" } },
              { firstName: { $regex: search, $options: "i" } },
              { lastName: { $regex: search, $options: "i" } },
              { gender: { $regex: search, $options: "i" } },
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
            if (type !== "player") throw new Error("Invalid cursor")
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
              $addFields: {
                name: { $concat: ["$firstName", " ", "$lastName"] },
                currentLevel: { $arrayElemAt: ["$levels.level", -1] },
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
                currentLevel: 1,
                gender: 1,
                birthDate: 1,
                isActive: 1,
              },
            },
          ]

          // Fetch from DB
          let data = await Player.aggregate(pipeline)

          const edges = data.slice(0, first).map((edge) => ({
            node: edge,
            // Encode the cursor
            cursor: toCursor("player", edge._id.toString()),
          }))

          // Get total count (remove id and count all documents that match other criteria)
          const total = await Player.aggregate([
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
    playerOptions: compose(validateAuth())(async () => {
      try {
        const players = await Player.find().select("_id firstName lastName")
        if (!players)
          throw new GraphQLError("Players not found", {
            extensions: { code: "NOT_FOUND" },
          })

        return players.map((val) => ({
          label: `${val.firstName} ${val.lastName}`,
          value: val._id,
        }))
      } catch (error) {
        throw error
      }
    }),
  },
  Mutation: {
    createPlayer: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      }),
      validateInput(CreatePlayerSchema)
    )(async (_: any, args: { input: IPlayerInput }) => {
      try {
        const player = await Player.create(args.input)
        pubsub.publish(SUB_TRIGGER, {
          playerChanged: {
            type: "CREATE",
            player: {
              _id: player._id,
              name: `${player.firstName} ${player.lastName}`,
              currentLevel: !!(
                player?.levels &&
                player.levels.length &&
                player.levels[player.levels.length - 1]
              )
                ? player.levels[player.levels.length - 1]?.level
                : null,
              gender: player.gender,
              birthDate: player.birthDate,
              isActive: player.isActive,
            },
          },
        })
        return {
          ok: true,
          message: "Player created successfully",
        }
      } catch (error) {
        throw error
      }
    }),
    updatePlayer: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      }),
      validateInput(UpdatePlayerSchema)
    )(async (_: any, args: { input: IPlayerInput }) => {
      try {
        const player = await Player.findByIdAndUpdate(
          args.input._id,
          args.input,
          {
            new: true,
          }
        )
        if (!player)
          throw new GraphQLError("Player not found", {
            extensions: { code: "NOT_FOUND" },
          })
        pubsub.publish(SUB_TRIGGER, {
          playerChanged: {
            type: "UPDATE",
            player: {
              _id: player._id,
              name: `${player.firstName} ${player.lastName}`,
              currentLevel: !!(
                player?.levels &&
                player.levels.length &&
                player.levels[player.levels.length - 1]
              )
                ? player.levels[player.levels.length - 1]?.level
                : null,
              gender: player.gender,
              birthDate: player.birthDate,
              isActive: player.isActive,
            },
          },
        })
        return {
          ok: true,
          message: "Player updated successfully",
        }
      } catch (error) {
        throw error
      }
    }),
    changePlayerStatus: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      })
    )(async (_: any, args: { _id: string }, ctx: IContext) => {
      try {
        const player = await Player.findById(args._id).then(async (player) => {
          if (!player)
            throw new GraphQLError("User not found", {
              extensions: { code: "NOT_FOUND" },
            })
          player.isActive = !player.isActive
          await player.save()
          return player
        })
        if (ctx.user?._id.toString() === args._id) {
          throw new GraphQLError("You cannot change your own account status.", {
            extensions: { code: "FORBIDDEN" },
          })
        }
        pubsub.publish(SUB_TRIGGER, {
          playerChanged: {
            type: "UPDATE",
            player: {
              _id: player._id,
              name: `${player.firstName} ${player.lastName}`,
              currentLevel: !!(
                player?.levels &&
                player.levels.length &&
                player.levels[player.levels.length - 1]
              )
                ? player.levels[player.levels.length - 1]?.level
                : null,
              gender: player.gender,
              birthDate: player.birthDate,
              isActive: player.isActive,
            },
          },
        })
        return {
          ok: true,
          message: `Player (${player.firstName} ${player.lastName}) ${player.isActive ? "activated" : "deactivated"} successfully.`,
        }
      } catch (error) {
        throw error
      }
    }),
    batchChangePlayerStatus: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      })
    )(
      async (
        _: any,
        args: { input: { _ids: string[]; isActive: boolean } },
        ctx: IContext
      ) => {
        try {
          // Prevent changing own account status in batch
          // Filter out own user id from the list
          const filteredIds = args.input._ids.filter(
            (id) => id !== ctx.user?._id.toString()
          )

          // Update many players' isActive status
          await Player.updateMany(
            { _id: { $in: filteredIds } },
            { $set: { isActive: args.input.isActive } }
          )

          // Fetch updated players for pubsub and response
          const players = await Player.find({ _id: { $in: filteredIds } })

          pubsub.publish(SUB_TRIGGER, {
            playerChanged: {
              type: "BATCH_UPDATE",
              players: players.map((player) => ({
                _id: player._id,
                name: `${player.firstName} ${player.lastName}`,
                currentLevel: !!(
                  player?.levels &&
                  player.levels.length &&
                  player.levels[player.levels.length - 1]
                )
                  ? player.levels[player.levels.length - 1]?.level
                  : null,
                gender: player.gender,
                birthDate: player.birthDate,
                isActive: player.isActive,
              })),
            },
          })

          return {
            ok: true,
            message: `Players (${players.map((u) => `${u.firstName} ${u.lastName}`).join(", ")}) account(s) ${args.input.isActive ? "activated" : "deactivated"} successfully.`,
          }
        } catch (error) {
          throw error
        }
      }
    ),
    deletePlayer: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      })
    )(async (_: any, args: { _id: string }) => {
      try {
        const player = await Player.findByIdAndDelete(args._id)
        if (!player)
          throw new GraphQLError("Player not found", {
            extensions: { code: "NOT_FOUND" },
          })
        pubsub.publish(SUB_TRIGGER, {
          playerChanged: {
            type: "DELETE",
            player: {
              _id: player._id,
              name: `${player.firstName} ${player.lastName}`,
              currentLevel: !!(
                player?.levels &&
                player.levels.length &&
                player.levels[player.levels.length - 1]
              )
                ? player.levels[player.levels.length - 1]?.level
                : null,
              gender: player.gender,
              birthDate: player.birthDate,
              isActive: player.isActive,
            },
          },
        })
        return {
          ok: true,
          message: "Player deleted successfully",
        }
      } catch (error) {
        throw error
      }
    }),
  },
  Subscription: {
    playerChanged: {
      subscribe: () => pubsub.asyncIterableIterator(SUB_TRIGGER),
    },
  },
}
