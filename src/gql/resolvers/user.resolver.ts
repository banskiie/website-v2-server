import { endOfDay, startOfDay } from "date-fns"
import { GraphQLError } from "graphql"
import { Types, type PipelineStage } from "mongoose"
import { pubsub } from "../../conf/pubsub.js"
import { fromCursor, toCursor } from "../../helpers/cursor.js"
import { compose, validateAuth, validateInput } from "../../helpers/validate.js"
import User from "../../models/user.model.js"
import type { IContext, IDataTableInput } from "../../types/shared.interface.js"
import { Role, type IUserInput } from "../../types/user.interface.js"
import {
  CreateUserSchema,
  UpdateUserSchema,
} from "../../validators/user.validator.js"

const SUB_TRIGGER = "USER_CHANGED"

export default {
  Query: {
    user: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
      })
    )(async (_: any, args: { _id: string }) => {
      try {
        const user = await User.findById(args._id)

        if (!user)
          throw new GraphQLError("User not found", {
            extensions: { code: "NOT_FOUND" },
          })
        return user
      } catch (error) {
        throw error
      }
    }),
    users: compose(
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
              { email: { $regex: search, $options: "i" } },
              { role: { $regex: search, $options: "i" } },
              { contactNumber: { $regex: search, $options: "i" } },
              { username: { $regex: search, $options: "i" } },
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
            if (type !== "user") throw new Error("Invalid cursor")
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
                username: 1,
                email: 1,
                role: 1,
                isActive: 1,
              },
            },
          ]

          // Fetch from DB
          let data = await User.aggregate(pipeline)

          const edges = data.slice(0, first).map((edge) => ({
            node: edge,
            // Encode the cursor
            cursor: toCursor("user", edge._id.toString()),
          }))

          // Get total count (remove id and count all documents that match other criteria)
          const total = await User.aggregate([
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
    userOptions: compose(validateAuth())(async () => {
      try {
        const users = await User.find({ isActive: true }).select("_id name")
        if (!users)
          throw new GraphQLError("Users not found", {
            extensions: { code: "NOT_FOUND" },
          })

        return users.map((val) => ({ label: val.name, value: val._id }))
      } catch (error) {
        throw error
      }
    }),
  },
  Mutation: {
    createUser: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      }),
      validateInput(CreateUserSchema)
    )(async (_: any, args: { input: IUserInput }) => {
      try {
        const user = await User.create(args.input)
        pubsub.publish(SUB_TRIGGER, { userChanged: { type: "CREATE", user } })
        return {
          ok: true,
          message: `New user (${user.name}) created successfully.`,
        }
      } catch (error) {
        throw error
      }
    }),
    updateUser: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      }),
      validateInput(UpdateUserSchema)
    )(async (_: any, args: { input: IUserInput }) => {
      try {
        const user = await User.findByIdAndUpdate(args.input._id, args.input, {
          new: true,
        })
        if (!user)
          throw new GraphQLError("User not found", {
            extensions: { code: "NOT_FOUND" },
          })
        pubsub.publish(SUB_TRIGGER, { userChanged: { type: "UPDATE", user } })
        return {
          ok: true,
          message: `User (${user.name}) updated successfully.`,
        }
      } catch (error) {
        throw error
      }
    }),
    changeUserStatus: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      })
    )(async (_: any, args: { _id: string }, ctx: IContext) => {
      try {
        const user = await User.findById(args._id).then((user) => {
          if (!user)
            throw new GraphQLError("User not found", {
              extensions: { code: "NOT_FOUND" },
            })
          user.isActive = !user.isActive
          user.save()
          return user
        })
        if (ctx.user?._id.toString() === args._id) {
          throw new GraphQLError("You cannot change your own account status.", {
            extensions: { code: "FORBIDDEN" },
          })
        }
        pubsub.publish(SUB_TRIGGER, { userChanged: { type: "UPDATE", user } })
        return {
          ok: true,
          message: `User (${user.name}) account ${user.isActive ? "activated" : "deactivated"} successfully.`,
        }
      } catch (error) {
        throw error
      }
    }),
    batchChangeUserStatus: compose(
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

          // Update many users' isActive status
          const result = await User.updateMany(
            { _id: { $in: filteredIds } },
            { $set: { isActive: args.input.isActive } }
          )

          // Fetch updated users for pubsub and response
          const users = await User.find({ _id: { $in: filteredIds } })

          pubsub.publish(SUB_TRIGGER, {
            userChanged: { type: "BATCH_UPDATE", users },
          })

          return {
            ok: true,
            message: `Users (${users.map((u) => u.name).join(", ")}) account(s) ${args.input.isActive ? "activated" : "deactivated"} successfully.`,
          }
        } catch (error) {
          throw error
        }
      }
    ),
    deleteUser: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      })
    )(async (_: any, args: { _id: string }) => {
      try {
        const user = await User.findByIdAndDelete(args._id)
        if (!user)
          throw new GraphQLError("User not found", {
            extensions: { code: "NOT_FOUND" },
          })
        pubsub.publish(SUB_TRIGGER, { userChanged: { type: "DELETE", user } })
        return {
          ok: true,
          message: "User deleted successfully",
        }
      } catch (error) {
        throw error
      }
    }),
  },
  Subscription: {
    userChanged: {
      subscribe: () => pubsub.asyncIterableIterator(SUB_TRIGGER),
    },
  },
}
