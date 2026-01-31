import { endOfDay, startOfDay } from "date-fns"
import { GraphQLError } from "graphql"
import { Types, type PipelineStage } from "mongoose"
import { pubsub } from "../../conf/pubsub.js"
import { fromCursor, toCursor } from "../../helpers/cursor.js"
import { compose, validateAuth, validateInput } from "../../helpers/validate.js"
import Jersey from "../../models/jersey.model.js"
import type { IContext, IDataTableInput } from "../../types/shared.interface.js"
import { Role } from "../../types/user.interface.js"
import {
  CreateJerseySchema,
  UpdateJerseySchema,
} from "../../validators/jersey.validator.js"
import type { IJerseyInput } from "../../types/jersey.interface.js"
import Entry from "../../models/entry.model.js"
import type { IPlayerEntry } from "../../types/entry.interface.js"
import playerModel from "../../models/player.model.js"
import { transporter } from "../../lib/mailer.js"
import JerseyEmail from "../../../emails/jersey-email.js"
import { render } from "@react-email/components"
import { createElement } from "react"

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
          .populate("player")
          .populate("tournament")
          .populate("statuses")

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
    jerseysOptions: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
      })
    )(async (_: any) => {
      try {
        const jerseys = await Jersey.find()
          .populate('player')
          .populate('tournament')
          .lean()

        const options = jerseys.map(jersey => ({
          label: jersey.player
            ? `${jersey.player.firstName} ${jersey.player.lastName}`.trim()
            : 'Unknown Player',
          value: jersey._id.toString(),
          size: jersey.size,
          tournament: jersey.tournament?.name || 'Unknown Tournament'
        }))

        return options
      } catch (error) {
        console.error("Error fetching jersey options:", error)
        throw new GraphQLError("Failed to fetch jersey options", {
          extensions: { code: "INTERNAL_SERVER_ERROR" },
        })
      }
    }),
    playerPaymentStatuses: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
      })
    )(async (_, args: { playerId: string, tournamentId: string }) => {
      try {
        const player = await playerModel.findById(args.playerId);
        if (!player) {
          throw new GraphQLError("Player not found", {
            extensions: { code: "NOT_FOUND" },
          });
        }

        console.log("Looking for player:", player.firstName, player.lastName);
        console.log("Player ID:", args.playerId);

        const query = {
          $or: [
            { connectedPlayer1: args.playerId },
            { connectedPlayer2: args.playerId },
            {
              $and: [
                { "player1Entry.firstName": player.firstName },
                { "player1Entry.lastName": player.lastName }
              ]
            },
            {
              $and: [
                { "player2Entry.firstName": player.firstName },
                { "player2Entry.lastName": player.lastName }
              ]
            }
          ]
        };

        console.log("Query:", JSON.stringify(query, null, 2));

        const allPlayerEntries = await Entry.find(query)
          .populate({
            path: 'event',
            populate: { path: 'tournament' }
          })
          .populate('transactions')
          .lean();

        console.log("Total entries found:", allPlayerEntries.length);

        const entries = allPlayerEntries.filter(entry => {
          const tournamentId = entry.event?.tournament?._id?.toString();
          console.log("Entry tournament ID:", tournamentId, "Looking for:", args.tournamentId);
          return tournamentId === args.tournamentId;
        });

        console.log("Filtered entries for tournament:", entries.length);

        let hasFullyPaidEntry = false;
        let paidEntryNumber = "";
        let latestStatus: string | null = null;

        for (const entry of entries) {
          console.log("Checking entry:", entry.entryNumber);
          const latestTransaction = entry.transactions?.[entry.transactions.length - 1];
          console.log("Latest transaction type:", latestTransaction?.transactionType);
          console.log("Latest transaction pending amount:", latestTransaction?.pendingAmount);

          if (latestTransaction?.transactionType === 'BALANCE_PAYMENT' &&
            latestTransaction?.pendingAmount === 0) {
            hasFullyPaidEntry = true;
            paidEntryNumber = entry.entryNumber;
            latestStatus = entry.statuses[entry.statuses.length - 1]?.status ?? null;
            console.log("Found fully paid entry:", entry.entryNumber);
            break;
          }
        }

        console.log("Final result - hasFullyPaidEntry:", hasFullyPaidEntry);
        console.log("Final result - paidEntryNumber:", paidEntryNumber);

        return {
          playerId: args.playerId,
          tournamentId: args.tournamentId,
          hasFullyPaidEntry,
          paidEntryNumber,
          latestStatus,
          entries: entries.map(entry => {
            let playerEntry: IPlayerEntry | null = null;

            if (entry.connectedPlayer1?.toString() === args.playerId && entry.player1Entry) {
              playerEntry = entry.player1Entry as unknown as IPlayerEntry;
            }
            else if (entry.connectedPlayer2?.toString() === args.playerId && entry.player2Entry) {
              playerEntry = entry.player2Entry as unknown as IPlayerEntry;
            }
            else if (entry.player1Entry &&
              entry.player1Entry.firstName === player.firstName &&
              entry.player1Entry.lastName === player.lastName) {
              playerEntry = entry.player1Entry as unknown as IPlayerEntry;
            }
            else if (entry.player2Entry &&
              entry.player2Entry.firstName === player.firstName &&
              entry.player2Entry.lastName === player.lastName) {
              playerEntry = entry.player2Entry as unknown as IPlayerEntry;
            }

            return {
              entryNumber: entry.entryNumber,
              status: entry.statuses[entry.statuses.length - 1]?.status || "UNKNOWN",
              pendingAmount: entry.transactions?.[entry.transactions.length - 1]?.pendingAmount || 0,
              playerEntry: playerEntry ? {
                firstName: playerEntry.firstName,
                middleName: playerEntry.middleName || "",
                lastName: playerEntry.lastName,
                fullName: `${playerEntry.firstName} ${playerEntry.middleName ? playerEntry.middleName + ' ' : ''}${playerEntry.lastName}`
              } : null
            } as any;
          })
        };
      } catch (error) {
        console.error("Error in playerPaymentStatuses:", error);
        throw error;
      }
    }),
  },
  Mutation: {
    createJersey: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      }),
      validateInput(CreateJerseySchema)
    )(async (_: any, args: { input: IJerseyInput }, ctx: IContext) => {
      try {
        const jersey = await Jersey.create(args.input)
        const populatedJersey = await Jersey.findById(jersey._id)
          .populate("tournament")
          .populate("player")
          .populate("statuses")

        if (!populatedJersey)
          throw new GraphQLError("Jersey not found", {
            extensions: { code: "NOT_FOUND" },
          })

        pubsub.publish(SUB_TRIGGER, {
          jerseyChanged: {
            type: "CREATE",
            jersey: {
              ...populatedJersey.toObject(),
              playerName: populatedJersey.player
                ? `${populatedJersey.player.firstName || ''} ${populatedJersey.player.lastName || ''}`.trim()
                : 'Unknown Player'
            }
          },
        })

        const player = populatedJersey.player
        const tournament = populatedJersey.tournament

        let entryData: any = null

        if (player && tournament) {
          try {
            const entries = await Entry.find({
              $or: [
                { connectedPlayer1: player._id },
                { connectedPlayer2: player._id },
                {
                  $and: [
                    { "player1Entry.firstName": player.firstName },
                    { "player1Entry.lastName": player.lastName }
                  ]
                }
              ]
            })
              .populate({
                path: 'event',
                populate: { path: 'tournament' }
              })
              .lean()

            const foundEntry = entries.find(entry => {
              const entryTournamentId = entry.event?.tournament?._id?.toString()
              const targetTournamentId = tournament._id.toString()
              return entryTournamentId === targetTournamentId
            })

            entryData = foundEntry || null
          } catch (error) {
            entryData = null
          }
        }

        await transporter.sendMail({
          from: `"${tournament?.name || 'Tournament'}" <${process.env.SMTP_USER}>`,
          to: player.email,
          cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
          subject: `${tournament?.name} | Jersey Order Created - Pending Payment`,
          html: await render(
            createElement(JerseyEmail, {
              jersey: populatedJersey,
              player: player,
              tournament: tournament,
              entry: entryData,
            })
          ),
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
        ).populate("player").populate("tournament").populate("statuses")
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
        const populatedJersey = await Jersey.findById(args._id)
          .populate("tournament")
          .populate("player")
          .populate("statuses")

        if (!populatedJersey)
          throw new GraphQLError("Jersey not found", {
            extensions: { code: "NOT_FOUND" },
          })

        await Jersey.findByIdAndDelete(args._id)

        const jerseyForSubscription = {
          ...populatedJersey.toObject(),
          playerName: populatedJersey.player
            ? `${populatedJersey.player.firstName || ''} ${populatedJersey.player.lastName || ''}`.trim()
            : 'Unknown Player',
          tournamentName: populatedJersey.tournament?.name || 'Unknown Tournament',
          currentStatus: populatedJersey.statuses?.length > 0
            ? populatedJersey.statuses[populatedJersey.statuses.length - 1]?.status
            : 'UNKNOWN'
        }

        pubsub.publish(SUB_TRIGGER, {
          jerseyChanged: {
            type: "DELETE",
            jersey: jerseyForSubscription
          },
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
