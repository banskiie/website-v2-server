import { endOfDay, startOfDay } from "date-fns"
import { GraphQLError } from "graphql"
import { Types, type PipelineStage } from "mongoose"
import { pubsub } from "../../conf/pubsub.js"
import { fromCursor, toCursor } from "../../helpers/cursor.js"
import { compose, validateAuth, validateInput } from "../../helpers/validate.js"
import Event from "../../models/event.model.js"
import type { IContext, IDataTableInput } from "../../types/shared.interface.js"
import { Role } from "../../types/user.interface.js"
import {
  CreateEventSchema,
  UpdateEventSchema,
} from "../../validators/event.validator.js"
import type { IEvent, IEventInput } from "../../types/event.interface.js"
import Tournament from "../../models/tournament.model.js"

const SUB_TRIGGER = "EVENT_CHANGED"

const generateEventNode = async (event: IEvent) => ({
  _id: event._id,
  name: event.name,
  gender: event.gender,
  type: event.type,
  location: event.location,
  tournamentName: await Tournament.findById(event.tournament).then(
    (tournament) => tournament?.name
  ),
  isDissolved: event.isDissolved,
})

export default {
  Query: {
    event: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
      })
    )(async (_: any, args: { _id: string }) => {
      try {
        const event = await Event.findById(args._id).populate("tournament")

        if (!event)
          throw new GraphQLError("Event not found", {
            extensions: { code: "NOT_FOUND" },
          })
        return event
      } catch (error) {
        throw error
      }
    }),
    events: compose(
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
              { name: { $regex: search, $options: "i" } },
              { gender: { $regex: search, $options: "i" } },
              { type: { $regex: search, $options: "i" } },
              { location: { $regex: search, $options: "i" } },
              { tournamentName: { $regex: search, $options: "i" } }, // This will now work after the $lookup stage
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
            if (type !== "event") throw new Error("Invalid cursor")
            matchStage._id = {
              // If sort is provided, use it to determine the direction of pagination
              ...(sort && sort?.order === "ASC"
                ? { $gt: new Types.ObjectId(id) }
                : { $lt: new Types.ObjectId(id) }),
            }
          }

          // Aggregation Pipeline
          const pipeline: PipelineStage[] = [
            // Populate tournament name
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
              $addFields: {
                tournamentName: "$tournament.name",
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
                gender: 1,
                type: 1,
                location: 1,
                tournamentName: "$tournament.name",
                isDissolved: 1,
                isActive: 1,
              },
            },
          ]

          // Fetch from DB
          let data = await Event.aggregate(pipeline)

          const edges = data.slice(0, first).map((edge) => ({
            node: edge,
            cursor: toCursor("event", edge._id.toString()),
          }))

          // Get total count (remove id and count all documents that match other criteria)
          const total = await Event.aggregate([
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
    eventOptions: compose(validateAuth())(async () => {
      try {
        const events = await Event.find({ isActive: true }).select("_id name")
        if (!events)
          throw new GraphQLError("Events not found", {
            extensions: { code: "NOT_FOUND" },
          })

        return events.map((u) => ({ label: u.name, value: u._id }))
      } catch (error) {
        throw error
      }
    }),
    // UPDATED: Include price fields in the response
    eventOptionsByTournament: compose(validateAuth())(
      async (_: any, args: { tournamentId: string }) => {
        try {
          const events = await Event.find({
            tournament: args.tournamentId,
          }).select("_id name type gender pricePerPlayer earlyBirdPricePerPlayer")

          if (!events)
            throw new GraphQLError("Events not found", {
              extensions: { code: "NOT_FOUND" },
            })

          return events.map((e) => ({
            label: e.name,
            value: e._id,
            type: e.type,
            gender: e.gender,
            pricePerPlayer: e.pricePerPlayer,
            earlyBirdPricePerPlayer: e.earlyBirdPricePerPlayer,
          }))
        } catch (error) {
          throw error
        }
      }
    ),
  },
  Mutation: {
    createEvent: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      }),
      validateInput(CreateEventSchema)
    )(async (_: any, args: { input: IEventInput }) => {
      try {
        const event = await Event.create(args.input)
        pubsub.publish(SUB_TRIGGER, {
          eventChanged: {
            type: "CREATE",
            event: await generateEventNode(event),
          },
        })
        return {
          ok: true,
          message: "Event created successfully",
        }
      } catch (error) {
        throw error
      }
    }),
    updateEvent: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      }),
      validateInput(UpdateEventSchema)
    )(async (_: any, args: { input: IEventInput }) => {
      try {
        const event = await Event.findByIdAndUpdate(
          args.input._id,
          args.input,
          {
            new: true,
          }
        )
        if (!event)
          throw new GraphQLError("Event not found", {
            extensions: { code: "NOT_FOUND" },
          })
        pubsub.publish(SUB_TRIGGER, {
          eventChanged: {
            type: "UPDATE",
            event: await generateEventNode(event),
          },
        })
        return {
          ok: true,
          message: "Event updated successfully",
        }
      } catch (error) {
        throw error
      }
    }),
    deleteEvent: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      })
    )(async (_: any, args: { _id: string }) => {
      try {
        const event = await Event.findByIdAndDelete(args._id)
        if (!event)
          throw new GraphQLError("Event not found", {
            extensions: { code: "NOT_FOUND" },
          })
        pubsub.publish(SUB_TRIGGER, {
          eventChanged: {
            type: "DELETE",
            event: await generateEventNode(event),
          },
        })
        return {
          ok: true,
          message: "Event deleted successfully",
        }
      } catch (error) {
        throw error
      }
    }),
    changeEventDissolveStatus: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      })
    )(async (_: any, args: { _id: string }, ctx: IContext) => {
      try {
        const event = await Event.findById(args._id).then((event) => {
          if (!event)
            throw new GraphQLError("Event not found", {
              extensions: { code: "NOT_FOUND" },
            })
          event.isDissolved = !event.isDissolved
          event.save()
          return event
        })
        pubsub.publish(SUB_TRIGGER, {
          eventChanged: {
            type: "UPDATE",
            event: await generateEventNode(event),
          },
        })
        return {
          ok: true,
          message: `Events (${event.name}) ${event.isDissolved ? "activated" : "deactivated"} successfully.`,
        }
      } catch (error) {
        throw error
      }
    }),
    batchChangeEventDissolveStatus: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      })
    )(
      async (
        _: any,
        args: { input: { _ids: string[]; isDissolved: boolean } }
      ) => {
        try {
          // Update many events' isDissolved status
          await Event.updateMany(
            { _id: { $in: args.input._ids } },
            { $set: { isDissolved: args.input.isDissolved } }
          )

          // Fetch updated events for pubsub and response
          const events = await Event.find({
            _id: { $in: args.input._ids },
          })

          pubsub.publish(SUB_TRIGGER, {
            eventChanged: {
              type: "BATCH_UPDATE",
              events: events.map(
                async (event) => await generateEventNode(event)
              ),
            },
          })

          return {
            ok: true,
            message: `Events (${events.map((u) => u.name).join(", ")}) ${args.input.isDissolved ? "dissolved" : "resolved"} successfully.`,
          }
        } catch (error) {
          throw error
        }
      }
    ),
  },
  Subscription: {
    eventChanged: {
      subscribe: () => pubsub.asyncIterableIterator(SUB_TRIGGER),
    },
  },
}