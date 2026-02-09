import { GraphQLError } from "graphql"
import { Types } from "mongoose"
import { pubsub } from "../../conf/pubsub.js"
import { fromCursor, toCursor } from "../../helpers/cursor.js"
import { compose, validateAuth, validateInput } from "../../helpers/validate.js"
import Log from "../../models/logs.model.js"
import type { IContext, IDataTableInput } from "../../types/shared.interface.js"
import { Role } from "../../types/user.interface.js"
import type { ILogInput } from "../../types/logs.interface.js"
import { endOfDay, startOfDay } from "date-fns"

const SUB_TRIGGER = "LOG_CHANGED"

export default {
    Query: {
        logs: compose(
            validateAuth({
                allowedRoles: [Role.ADMIN],
            })
        )(
            async (
                _: any,
                { first, after, search, filter, sort }: IDataTableInput
            ) => {
                try {
                    const matchStage: Record<string, any> = {}

                    if (search)
                        matchStage.$or = [
                            { action: { $regex: search, $options: "i" } },
                            { "user.email": { $regex: search, $options: "i" } },
                            { "user.firstName": { $regex: search, $options: "i" } },
                            { "user.lastName": { $regex: search, $options: "i" } },
                        ]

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

                    if (after) {
                        const { type, id } = fromCursor(after)
                        if (type !== "log") throw new Error("Invalid cursor")
                        matchStage._id = {
                            ...(sort && sort?.order === "ASC"
                                ? { $gt: new Types.ObjectId(id) }
                                : { $lt: new Types.ObjectId(id) }),
                        }
                    }

                    const pipeline: any[] = [
                        {
                            $lookup: {
                                from: "users",
                                localField: "user",
                                foreignField: "_id",
                                as: "user",
                            },
                        },
                        {
                            $unwind: {
                                path: "$user",
                                preserveNullAndEmptyArrays: true,
                            },
                        },
                        {
                            $addFields: {
                                userEmail: "$user.email",
                                userName: {
                                    $cond: {
                                        if: { $and: ["$user.firstName", "$user.lastName"] },
                                        then: { $concat: ["$user.firstName", " ", "$user.lastName"] },
                                        else: "$user.email"
                                    }
                                }
                            },
                        },
                        { $match: matchStage },
                        {
                            $sort: {
                                ...(sort
                                    ? { [sort.key]: sort.order === "ASC" ? 1 : -1 }
                                    : { createdAt: -1 }),
                            },
                        },
                        { $limit: first + 1 },
                        {
                            $project: {
                                _id: 1,
                                action: 1,
                                userEmail: 1,
                                userName: 1,
                                createdAt: 1,
                                updatedAt: 1,
                                user: {
                                    _id: "$user._id",
                                    email: "$user.email",
                                    name: "$user.name",
                                    contactNumber: "$user.contactNumber",
                                    username: "$user.username",
                                    role: "$user.role"
                                },
                            },
                        },
                    ]

                    let data = await Log.aggregate(pipeline)

                    const edges = data.slice(0, first).map((edge) => ({
                        node: edge,
                        cursor: toCursor("log", edge._id.toString()),
                    }))

                    const total = await Log.aggregate([
                        {
                            $lookup: {
                                from: "users",
                                localField: "user",
                                foreignField: "_id",
                                as: "user",
                            },
                        },
                        {
                            $unwind: {
                                path: "$user",
                                preserveNullAndEmptyArrays: true,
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
        log: compose(
            validateAuth({
                allowedRoles: [Role.ADMIN],
            })
        )(async (_: any, args: { _id: string }) => {
            try {
                const log = await Log.findById(args._id)
                    .populate({
                        path: "user",
                        select: "_id email firstName lastName"
                    })

                if (!log)
                    throw new GraphQLError("Log not found", {
                        extensions: { code: "NOT_FOUND" },
                    })
                return log
            } catch (error) {
                throw error
            }
        }),
    },
    Mutation: {
        createLog: compose(
            validateAuth({
                allowedRoles: [Role.ADMIN],
            })
        )(async (_: any, args: { input: ILogInput }, ctx: IContext) => {
            try {
                const userId = ctx.user?._id || args.input.user

                const logData = {
                    ...args.input,
                    user: userId
                }

                const log = await Log.create(logData)
                const populatedLog = await Log.findById(log._id)
                    .populate({
                        path: "user",
                        select: "_id name email contactNumber username role"
                    })

                if (!populatedLog)
                    throw new GraphQLError("Log not found", {
                        extensions: { code: "NOT_FOUND" },
                    })

                pubsub.publish(SUB_TRIGGER, {
                    logChanged: {
                        type: "CREATE",
                        log: populatedLog,
                    },
                })

                return populatedLog
            } catch (error) {
                throw error
            }
        }),
    },
    Subscription: {
        logChanged: {
            subscribe: () => pubsub.asyncIterableIterator(SUB_TRIGGER),
        },
    },
}