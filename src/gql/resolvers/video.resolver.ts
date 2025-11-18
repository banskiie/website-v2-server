import { endOfDay, startOfDay } from "date-fns"
import { GraphQLError } from "graphql"
import { Types, type PipelineStage } from "mongoose"
import { pubsub } from "../../conf/pubsub.js"
import { fromCursor, toCursor } from "../../helpers/cursor.js"
import { compose, validateAuth, validateInput } from "../../helpers/validate.js"
import Video from "../../models/video.model.js"
import type { IContext, IDataTableInput } from "../../types/shared.interface.js"
import { type IVideoInput } from "../../types/video.interface.js"
import { UploadVideoSchema } from "../../validators/video.validator.js"
import { Role } from "../../types/user.interface.js"

const SUB_TRIGGER = "VIDEO_CHANGED"

export default {
  Query: {
    video: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
      })
    )(async (_: any, args: { _id: string }) => {
      try {
        const video = await Video.findById(args._id).populate(
          "uploadedBy players comments.by"
        )

        if (!video)
          throw new GraphQLError("Video not found", {
            extensions: { code: "NOT_FOUND" },
          })
        return video
      } catch (error) {
        throw error
      }
    }),
    videos: compose(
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
              { title: { $regex: search, $options: "i" } },
              {
                playerNames: { $elemMatch: { $regex: search, $options: "i" } },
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
            if (type !== "video") throw new Error("Invalid cursor")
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
                from: "players",
                localField: "players",
                foreignField: "_id",
                as: "players",
              },
            },
            {
              $addFields: {
                players: {
                  $ifNull: ["$players", []],
                },
                playerNames: {
                  $map: {
                    input: "$players",
                    as: "player",
                    in: {
                      $concat: [
                        { $ifNull: ["$$player.firstName", ""] },
                        " ",
                        { $ifNull: ["$$player.lastName", ""] },
                      ],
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
                  : { _id: -1 }),
              },
            },
            { $limit: first + 1 },
            {
              $project: {
                title: 1,
                youtubeId: 1,
                dateUploaded: 1,
                players: 1,
              },
            },
          ]

          // Fetch from DB
          let data = await Video.aggregate(pipeline)

          const edges = data.slice(0, first).map((edge) => ({
            node: edge,
            // Encode the cursor
            cursor: toCursor("video", edge._id.toString()),
          }))

          // Get total count (remove id and count all documents that match other criteria)
          const total = await Video.aggregate([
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
    uploadVideo: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      }),
      validateInput(UploadVideoSchema)
    )(async (_: any, args: { input: IVideoInput }, ctx: IContext) => {
      try {
        const video = await Video.create({
          ...args.input,
          dateUploaded: new Date(),
          uploadedBy: ctx.user.id, // Replace with actual user ID if available
          comments: [],
        })
        pubsub.publish(SUB_TRIGGER, { videoChanged: { type: "UPLOAD", video } })
        return {
          ok: true,
          message: `New video (${video.title}) uploaded successfully.`,
        }
      } catch (error) {
        throw error
      }
    }),
  },
  Subscription: {
    videoChanged: {
      subscribe: () => pubsub.asyncIterableIterator(SUB_TRIGGER),
    },
  },
}
