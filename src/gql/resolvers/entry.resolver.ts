import { addDays, endOfDay, format, startOfDay } from "date-fns";
import { GraphQLError } from "graphql";
import { Types, type PipelineStage } from "mongoose";
import { pubsub } from "../../conf/pubsub.js";
import { fromCursor, toCursor } from "../../helpers/cursor.js";
import {
  compose,
  validateAuth,
  validateInput,
} from "../../helpers/validate.js";
import Entry from "../../models/entry.model.js";
import type {
  IContext,
  IDataTableInput,
} from "../../types/shared.interface.js";
import { Role, type IUser } from "../../types/user.interface.js";
import {
  AssignPlayersSchema,
  CreateEntrySchema,
  RegisterEntrySchema,
  UpdateEntrySchema,
} from "../../validators/entry.validator.js";
import {
  EntryStatus,
  TransactionType,
  type IAssignPlayersInput,
  type IEntryInput,
  type IPlayerEntry,
} from "../../types/entry.interface.js";
import { transporter } from "../../lib/mailer.js";
import Tournament from "../../models/tournament.model.js";
import Event from "../../models/event.model.js";
import { render } from "@react-email/components";
import RegistrationConfirmationEmail from "../../../emails/registration-email.js";
import { createElement } from "react";
import Player from "../../models/player.model.js";
import User from "../../models/user.model.js";
import ApprovedEmail from "../../../emails/approved-email.js";
import RejectedEmail from "../../../emails/rejected-email.js";
import CancelledEmail from "../../../emails/cancelled-email.js";
import CheckStatusEmail from "../../../emails/check-status-email.js";
import Payment from "../../models/payment.model.js";
import type { IPayment } from "../../types/payment.interface.js";
import { JerseyStatus } from "../../types/jersey.interface.js";
import jerseyModel from "../../models/jersey.model.js";
import type { IValidDocument } from "../../types/player.interface.js";
import logsModel from "../../models/logs.model.js";
import type { IEvent } from "../../types/event.interface.js";
import JerseyEmail from "../../../emails/jersey-email.js";
import paymentModel from "../../models/payment.model.js";

const SUB_TRIGGER = "ENTRY_CHANGED";

const replacePlayerDocumentsInDB = async (
  playerId: Types.ObjectId | string,
  newDocuments: IValidDocument[],
  replaceAll: boolean = true,
) => {
  try {
    const player = await Player.findById(playerId);
    if (!player) return null;

    if (replaceAll) {
      player.validDocuments = newDocuments;
    } else {
      const documentsToKeep = player.validDocuments.filter(
        (existingDoc) =>
          !newDocuments.some(
            (newDoc) => newDoc.documentType === existingDoc.documentType,
          ),
      );

      player.validDocuments = [...documentsToKeep, ...newDocuments];
    }
    await player.save();
    return player;
  } catch (error) {
    console.error("Error replacing player documents in DB:", error);
    throw error;
  }
};

function getNestedValue(obj: any, path: string): string | undefined {
  return path.split(".").reduce((current: any, key: string) => {
    return current && current[key] !== undefined ? current[key] : undefined;
  }, obj);
}

const entryResolvers = {
  Query: {
    entry: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
      }),
    )(async (_: any, args: { _id: string }) => {
      try {
        const entry = await Entry.findById(args._id)
          .populate("event statuses.by connectedPlayer1 connectedPlayer2")
          .then(async (entry) => {
            if (!entry) return null;
            const parsedEntry: any = entry.toObject();

            return {
              ...parsedEntry,
              event: await Event.findById(parsedEntry.event._id).populate(
                "tournament",
              ),
            };
          });

        if (!entry)
          throw new GraphQLError("Entry not found", {
            extensions: { code: "NOT_FOUND" },
          });
        return entry;
      } catch (error) {
        throw error;
      }
    }),
    // entries: compose(
    //   validateAuth({
    //     allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
    //   }),
    // )(
    //   async (
    //     _: any,
    //     { first, after, search, filter, sort }: IDataTableInput,
    //   ) => {
    //     try {
    //       const matchStage: Record<string, any> = {}

    //       // Handle global search
    //       if (search)
    //         matchStage.$or = [
    //           { entryNumber: { $regex: search, $options: "i" } },
    //           { entryKey: { $regex: search, $options: "i" } },
    //           { referenceNumber: { $regex: search, $options: "i" } },
    //           { eventName: { $regex: search, $options: "i" } },
    //           { tournamentName: { $regex: search, $options: "i" } },
    //           { club: { $regex: search, $options: "i" } },
    //           {
    //             "playerList.player1Name": { $regex: search, $options: "i" },
    //           },
    //           {
    //             "playerList.player2Name": { $regex: search, $options: "i" },
    //           },
    //         ]

    //       // Handle filters
    //       if (filter && filter.length)
    //         matchStage.$and = filter.map(({ key, value, type }) => {
    //           switch (type) {
    //             case "TEXT":
    //               switch (key) {
    //                 case "players":
    //                   return {
    //                     $or: [
    //                       {
    //                         "playerList.player1Name": {
    //                           $regex: value,
    //                           $options: "i",
    //                         },
    //                       },
    //                       {
    //                         "playerList.player2Name": {
    //                           $regex: value,
    //                           $options: "i",
    //                         },
    //                       },
    //                       {
    //                         club: {
    //                           $regex: value,
    //                           $options: "i",
    //                         },
    //                       },
    //                     ],
    //                   }
    //                 case "entryDetails":
    //                   return {
    //                     $or: [
    //                       {
    //                         entryKey: {
    //                           $regex: value,
    //                           $options: "i",
    //                         },
    //                       },
    //                       {
    //                         entryNumber: {
    //                           $regex: value,
    //                           $options: "i",
    //                         },
    //                       },
    //                       {
    //                         referenceNumber: {
    //                           $regex: value,
    //                           $options: "i",
    //                         },
    //                       },
    //                     ],
    //                   }
    //                 case "event":
    //                   return {
    //                     $or: [
    //                       {
    //                         tournamentName: {
    //                           $regex: value,
    //                           $options: "i",
    //                         },
    //                       },
    //                       {
    //                         eventName: {
    //                           $regex: value,
    //                           $options: "i",
    //                         },
    //                       },
    //                     ],
    //                   }

    //                 default:
    //                   return { [key]: { $regex: value, $options: "i" } }
    //               }

    //             case "NUMBER":
    //               return { [key]: Number(value) }
    //             case "NUMBER_RANGE":
    //               const [min, max] = value.split(",").map(Number)
    //               return { [key]: { $gte: min, $lte: max } }
    //             case "DATE":
    //               const date = new Date(value)
    //               const startDate = startOfDay(date)
    //               const endDate = endOfDay(date)
    //               return { [key]: { $gte: startDate, $lte: endDate } }
    //             case "DATE_RANGE":
    //               const [start, end] = value.split("_").map((date, index) => {
    //                 if (index === 0) return startOfDay(new Date(date)) // Start
    //                 if (index === 1) return endOfDay(new Date(date))
    //               })
    //               if (!start || !end) return
    //               return {
    //                 [key]: {
    //                   $gte: startOfDay(start),
    //                   $lte: endOfDay(end),
    //                 },
    //               }
    //             case "BOOLEAN":
    //               return { [key]: value === "true" }
    //             default:
    //               return
    //           }
    //         })

    //       // Handle Cursor Pagination (using _id as cursor)
    //       if (after) {
    //         // Decode the cursor
    //         const { type, id } = fromCursor(after)
    //         if (type !== "entry") throw new Error("Invalid cursor")
    //         matchStage._id = {
    //           // If sort is provided, use it to determine the direction of pagination
    //           ...(sort && sort?.order === "ASC"
    //             ? { $gt: new Types.ObjectId(id) }
    //             : { $lt: new Types.ObjectId(id) }),
    //         }
    //       }

    //       // Aggregation Pipeline
    //       const pipeline: PipelineStage[] = [
    //         {
    //           $lookup: {
    //             from: "events",
    //             localField: "event",
    //             foreignField: "_id",
    //             as: "event",
    //           },
    //         },
    //         {
    //           $unwind: {
    //             path: "$event",
    //             preserveNullAndEmptyArrays: true,
    //           },
    //         },
    //         {
    //           $lookup: {
    //             from: "tournaments",
    //             localField: "event.tournament",
    //             foreignField: "_id",
    //             as: "tournament",
    //           },
    //         },
    //         {
    //           $unwind: {
    //             path: "$tournament",
    //             preserveNullAndEmptyArrays: true,
    //           },
    //         },
    //         {
    //           $addFields: {
    //             dateUpdated: "$updatedAt",
    //             referenceNumber: {
    //               $concat: ["$entryNumber", "_", "$entryKey"],
    //             },
    //             eventName: {
    //               $concat: ["$event.name", " (", "$event.type", ")"],
    //             },
    //             tournamentName: "$tournament.name",
    //             playerList: {
    //               player1Name: {
    //                 $concat: [
    //                   "$player1Entry.firstName",
    //                   " ",
    //                   "$player1Entry.lastName",
    //                 ],
    //               },
    //               player2Name: {
    //                 $concat: [
    //                   "$player2Entry.firstName",
    //                   " ",
    //                   "$player2Entry.lastName",
    //                 ],
    //               },
    //             },
    //             currentStatus: {
    //               $arrayElemAt: ["$statuses.status", -1],
    //             },
    //           },
    //         },
    //         { $match: matchStage },
    //         {
    //           $sort: {
    //             ...(sort
    //               ? { [sort.key]: sort.order === "ASC" ? 1 : -1 }
    //               : { _id: -1 }), // Default to sorting by latest _id if no sort is provided
    //           },
    //         },
    //         { $limit: first + 1 },
    //         {
    //           $project: {
    //             dateUpdated: 1,
    //             entryNumber: 1,
    //             entryKey: 1,
    //             eventName: 1,
    //             tournamentName: 1,
    //             playerList: 1,
    //             club: 1,
    //             isInSoftware: 1,
    //             isEarlyBird: 1,
    //             currentStatus: 1,
    //           },
    //         },
    //       ]

    //       // Fetch from DB
    //       let data = await Entry.aggregate(pipeline)

    //       const edges = data.slice(0, first).map((edge) => ({
    //         node: edge,
    //         // Encode the cursor
    //         cursor: toCursor("entry", edge._id.toString()),
    //       }))

    //       // Get total count (remove id and count all documents that match other criteria)
    //       const total = await Entry.aggregate([
    //         {
    //           $match: (() => {
    //             const { _id, ...rest } = matchStage
    //             return rest
    //           })(),
    //         },
    //         { $count: "total" },
    //       ]).then((res) => (res[0] ? res[0].total : 0))

    //       return {
    //         total,
    //         pages: Math.ceil(total / first),
    //         edges,
    //         pageInfo: {
    //           endCursor: edges.length
    //             ? (edges[edges.length - 1]?.cursor ?? null)
    //             : null,
    //           hasNextPage: data.length > first,
    //         },
    //       }
    //     } catch (error) {
    //       throw error
    //     }
    //   },
    // ),

    // entries: compose(
    //   validateAuth({
    //     allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
    //   }),
    // )(
    //   async (
    //     _: any,
    //     { first, after, search, filter, sort }: IDataTableInput,
    //   ) => {
    //     try {
    //       const matchStage: Record<string, any> = {}

    //       // Handle global search
    //       if (search)
    //         matchStage.$or = [
    //           { entryNumber: { $regex: search, $options: "i" } },
    //           { entryKey: { $regex: search, $options: "i" } },
    //           { referenceNumber: { $regex: search, $options: "i" } },
    //           { eventName: { $regex: search, $options: "i" } },
    //           { tournamentName: { $regex: search, $options: "i" } },
    //           { club: { $regex: search, $options: "i" } },
    //           {
    //             "playerList.player1Name": { $regex: search, $options: "i" },
    //           },
    //           {
    //             "playerList.player2Name": { $regex: search, $options: "i" },
    //           },
    //         ]

    //       // Handle filters
    //       if (filter && filter.length)
    //         matchStage.$and = filter.map(({ key, value, type }) => {
    //           switch (type) {
    //             case "TEXT":
    //               switch (key) {
    //                 case "players":
    //                   return {
    //                     $or: [
    //                       {
    //                         "playerList.player1Name": {
    //                           $regex: value,
    //                           $options: "i",
    //                         },
    //                       },
    //                       {
    //                         "playerList.player2Name": {
    //                           $regex: value,
    //                           $options: "i",
    //                         },
    //                       },
    //                       {
    //                         club: {
    //                           $regex: value,
    //                           $options: "i",
    //                         },
    //                       },
    //                     ],
    //                   }
    //                 case "entryDetails":
    //                   return {
    //                     $or: [
    //                       {
    //                         entryKey: {
    //                           $regex: value,
    //                           $options: "i",
    //                         },
    //                       },
    //                       {
    //                         entryNumber: {
    //                           $regex: value,
    //                           $options: "i",
    //                         },
    //                       },
    //                       {
    //                         referenceNumber: {
    //                           $regex: value,
    //                           $options: "i",
    //                         },
    //                       },
    //                     ],
    //                   }
    //                 case "event":
    //                   return {
    //                     $or: [
    //                       {
    //                         tournamentName: {
    //                           $regex: value,
    //                           $options: "i",
    //                         },
    //                       },
    //                       {
    //                         eventName: {
    //                           $regex: value,
    //                           $options: "i",
    //                         },
    //                       },
    //                     ],
    //                   }

    //                 default:
    //                   return { [key]: { $regex: value, $options: "i" } }
    //               }

    //             case "NUMBER":
    //               return { [key]: Number(value) }
    //             case "NUMBER_RANGE":
    //               const [min, max] = value.split(",").map(Number)
    //               return { [key]: { $gte: min, $lte: max } }
    //             case "DATE":
    //               const date = new Date(value)
    //               const startDate = startOfDay(date)
    //               const endDate = endOfDay(date)
    //               return { [key]: { $gte: startDate, $lte: endDate } }
    //             case "DATE_RANGE":
    //               const [start, end] = value.split("_").map((date, index) => {
    //                 if (index === 0) return startOfDay(new Date(date)) // Start
    //                 if (index === 1) return endOfDay(new Date(date))
    //               })
    //               if (!start || !end) return
    //               return {
    //                 [key]: {
    //                   $gte: startOfDay(start),
    //                   $lte: endOfDay(end),
    //                 },
    //               }
    //             case "BOOLEAN":
    //               return { [key]: value === "true" }
    //             default:
    //               return
    //           }
    //         })

    //       // Handle Cursor Pagination (using _id as cursor)
    //       if (after) {
    //         // Decode the cursor
    //         const { type, id } = fromCursor(after)
    //         if (type !== "entry") throw new Error("Invalid cursor")
    //         matchStage._id = {
    //           // If sort is provided, use it to determine the direction of pagination
    //           ...(sort && sort?.order === "ASC"
    //             ? { $gt: new Types.ObjectId(id) }
    //             : { $lt: new Types.ObjectId(id) }),
    //         }
    //       }

    //       // Aggregation Pipeline
    //       const pipeline: PipelineStage[] = [
    //         {
    //           $lookup: {
    //             from: "events",
    //             localField: "event",
    //             foreignField: "_id",
    //             as: "event",
    //           },
    //         },
    //         {
    //           $unwind: {
    //             path: "$event",
    //             preserveNullAndEmptyArrays: true,
    //           },
    //         },
    //         {
    //           $lookup: {
    //             from: "tournaments",
    //             localField: "event.tournament",
    //             foreignField: "_id",
    //             as: "tournament",
    //           },
    //         },
    //         {
    //           $unwind: {
    //             path: "$tournament",
    //             preserveNullAndEmptyArrays: true,
    //           },
    //         },
    //         {
    //           $addFields: {
    //             dateUpdated: "$updatedAt",
    //             referenceNumber: {
    //               $concat: ["$entryNumber", "_", "$entryKey"],
    //             },
    //             eventName: {
    //               $concat: ["$event.name", " (", "$event.type", ")"],
    //             },
    //             tournamentName: "$tournament.name",
    //             playerList: {
    //               player1Name: {
    //                 $concat: [
    //                   "$player1Entry.firstName",
    //                   " ",
    //                   "$player1Entry.lastName",
    //                 ],
    //               },
    //               player2Name: {
    //                 $concat: [
    //                   "$player2Entry.firstName",
    //                   " ",
    //                   "$player2Entry.lastName",
    //                 ],
    //               },
    //             },
    //             currentStatus: {
    //               $arrayElemAt: ["$statuses.status", -1],
    //             },
    //             pendingAmount: {
    //               $ifNull: [
    //                 { $arrayElemAt: ["$transactions.pendingAmount", -1] },
    //                 0
    //               ]
    //             },
    //             latestPaymentAmount: {
    //               $ifNull: [
    //                 {
    //                   $let: {
    //                     vars: {
    //                       balancePayments: {
    //                         $filter: {
    //                           input: { $ifNull: ["$transactions", []] },
    //                           as: "t",
    //                           cond: {
    //                             $eq: ["$$t.transactionType", "BALANCE_PAYMENT"]
    //                           }
    //                         }
    //                       }
    //                     },
    //                     in: {
    //                       $arrayElemAt: [
    //                         {
    //                           $map: {
    //                             input: {
    //                               $sortArray: {
    //                                 input: "$$balancePayments",
    //                                 sortBy: { transactionDate: -1 }
    //                               }
    //                             },
    //                             as: "t",
    //                             in: "$$t.amountChanged"
    //                           }
    //                         },
    //                         0
    //                       ]
    //                     }
    //                   }
    //                 },
    //                 0
    //               ]
    //             },
    //             hasOverpayment: {
    //               $gt: [
    //                 {
    //                   $size: {
    //                     $filter: {
    //                       input: { $ifNull: ["$transactions", []] },
    //                       as: "transaction",
    //                       cond: {
    //                         $and: [
    //                           { $eq: ["$$transaction.transactionType", "BALANCE_PAYMENT"] },
    //                           { $lt: ["$$transaction.pendingAmount", 0] }
    //                         ]
    //                       }
    //                     }
    //                   }
    //                 },
    //                 0
    //               ]
    //             },
    //             totalExcess: {
    //               $sum: {
    //                 $map: {
    //                   input: {
    //                     $filter: {
    //                       input: { $ifNull: ["$transactions", []] },
    //                       as: "transaction",
    //                       cond: {
    //                         $and: [
    //                           { $eq: ["$$transaction.transactionType", "BALANCE_PAYMENT"] },
    //                           { $lt: ["$$transaction.pendingAmount", 0] }
    //                         ]
    //                       }
    //                     }
    //                   },
    //                   as: "t",
    //                   in: { $abs: "$$t.pendingAmount" }
    //                 }
    //               }
    //             }
    //           }
    //         },
    //         { $match: matchStage },
    //         {
    //           $sort: {
    //             ...(sort
    //               ? { [sort.key]: sort.order === "ASC" ? 1 : -1 }
    //               : { _id: -1 }), // Default to sorting by latest _id if no sort is provided
    //           },
    //         },
    //         { $limit: first + 1 },
    //         {
    //           $project: {
    //             dateUpdated: 1,
    //             entryNumber: 1,
    //             entryKey: 1,
    //             eventName: 1,
    //             tournamentName: 1,
    //             playerList: 1,
    //             club: 1,
    //             isInSoftware: 1,
    //             isEarlyBird: 1,
    //             currentStatus: 1,
    //             hasOverpayment: 1,
    //             totalExcess: 1,
    //             pendingAmount: 1,
    //             latestPaymentAmount: 1,
    //           },
    //         },
    //       ]

    //       // Fetch from DB
    //       let data = await Entry.aggregate(pipeline)

    //       const edges = data.slice(0, first).map((edge) => ({
    //         node: edge,
    //         // Encode the cursor
    //         cursor: toCursor("entry", edge._id.toString()),
    //       }))

    //       // Get total count (remove id and count all documents that match other criteria)
    //       const total = await Entry.aggregate([
    //         {
    //           $match: (() => {
    //             const { _id, ...rest } = matchStage
    //             return rest
    //           })(),
    //         },
    //         { $count: "total" },
    //       ]).then((res) => (res[0] ? res[0].total : 0))

    //       return {
    //         total,
    //         pages: Math.ceil(total / first),
    //         edges,
    //         pageInfo: {
    //           endCursor: edges.length
    //             ? (edges[edges.length - 1]?.cursor ?? null)
    //             : null,
    //           hasNextPage: data.length > first,
    //         },
    //       }
    //     } catch (error) {
    //       throw error
    //     }
    //   },
    // ),
    entries: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
      }),
    )(
      async (
        _: any,
        { first, after, search, filter, sort }: IDataTableInput,
      ) => {
        try {
          const matchStage: Record<string, any> = {};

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
            ];

          // Handle filters
          if (filter && filter.length)
            matchStage.$and = filter.map(({ key, value, type }) => {
              switch (type) {
                case "TEXT":
                  switch (key) {
                    case "players":
                      return {
                        $or: [
                          {
                            "playerList.player1Name": {
                              $regex: value,
                              $options: "i",
                            },
                          },
                          {
                            "playerList.player2Name": {
                              $regex: value,
                              $options: "i",
                            },
                          },
                          {
                            club: {
                              $regex: value,
                              $options: "i",
                            },
                          },
                        ],
                      };
                    case "entryDetails":
                      return {
                        $or: [
                          {
                            entryKey: {
                              $regex: value,
                              $options: "i",
                            },
                          },
                          {
                            entryNumber: {
                              $regex: value,
                              $options: "i",
                            },
                          },
                          {
                            referenceNumber: {
                              $regex: value,
                              $options: "i",
                            },
                          },
                        ],
                      };
                    case "event":
                      return {
                        $or: [
                          {
                            tournamentName: {
                              $regex: value,
                              $options: "i",
                            },
                          },
                          {
                            eventName: {
                              $regex: value,
                              $options: "i",
                            },
                          },
                        ],
                      };

                    default:
                      return { [key]: { $regex: value, $options: "i" } };
                  }

                case "NUMBER":
                  return { [key]: Number(value) };
                case "NUMBER_RANGE":
                  const [min, max] = value.split(",").map(Number);
                  return { [key]: { $gte: min, $lte: max } };
                case "DATE":
                  const date = new Date(value);
                  const startDate = startOfDay(date);
                  const endDate = endOfDay(date);
                  return { [key]: { $gte: startDate, $lte: endDate } };
                case "DATE_RANGE":
                  const [start, end] = value.split("_").map((date, index) => {
                    if (index === 0) return startOfDay(new Date(date)); // Start
                    if (index === 1) return endOfDay(new Date(date));
                  });
                  if (!start || !end) return;
                  return {
                    [key]: {
                      $gte: startOfDay(start),
                      $lte: endOfDay(end),
                    },
                  };
                case "BOOLEAN":
                  return { [key]: value === "true" };
                default:
                  return;
              }
            });

          // Handle Cursor Pagination (using _id as cursor)
          if (after) {
            // Decode the cursor
            const { type, id } = fromCursor(after);
            if (type !== "entry") throw new Error("Invalid cursor");
            matchStage._id = {
              // If sort is provided, use it to determine the direction of pagination
              ...(sort && sort?.order === "ASC"
                ? { $gt: new Types.ObjectId(id) }
                : { $lt: new Types.ObjectId(id) }),
            };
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
                dateUpdated: "$updatedAt",
                referenceNumber: {
                  $concat: ["$entryNumber", "_", "$entryKey"],
                },
                eventName: {
                  $concat: ["$event.name", " (", "$event.type", ")"],
                },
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
                pendingAmount: {
                  $ifNull: [
                    { $arrayElemAt: ["$transactions.pendingAmount", -1] },
                    0,
                  ],
                },
                // Get the latest BALANCE_PAYMENT amount
                latestPaymentAmount: {
                  $ifNull: [
                    {
                      $let: {
                        vars: {
                          balancePayments: {
                            $filter: {
                              input: { $ifNull: ["$transactions", []] },
                              as: "t",
                              cond: {
                                $eq: ["$$t.transactionType", "BALANCE_PAYMENT"],
                              },
                            },
                          },
                        },
                        in: {
                          $arrayElemAt: [
                            {
                              $map: {
                                input: {
                                  $sortArray: {
                                    input: "$$balancePayments",
                                    sortBy: { transactionDate: -1 },
                                  },
                                },
                                as: "t",
                                in: "$$t.amountChanged",
                              },
                            },
                            0,
                          ],
                        },
                      },
                    },
                    0,
                  ],
                },
                // Calculate total refund amount from REFUND_PAYMENT transactions
                totalRefundAmount: {
                  $sum: {
                    $map: {
                      input: {
                        $filter: {
                          input: { $ifNull: ["$transactions", []] },
                          as: "t",
                          cond: {
                            $eq: ["$$t.transactionType", "REFUND_PAYMENT"],
                          },
                        },
                      },
                      as: "t",
                      in: { $abs: "$$t.amountChanged" },
                    },
                  },
                },
                totalPaid: {
                  $sum: {
                    $map: {
                      input: {
                        $filter: {
                          input: { $ifNull: ["$transactions", []] },
                          as: "t",
                          cond: {
                            $and: [
                              {
                                $eq: ["$$t.transactionType", "BALANCE_PAYMENT"],
                              },
                              { $gt: ["$$t.amountChanged", 0] },
                            ],
                          },
                        },
                      },
                      as: "t",
                      in: "$$t.amountChanged",
                    },
                  },
                },
                // Check if there are any refunds
                hasRefunds: {
                  $gt: [
                    {
                      $size: {
                        $filter: {
                          input: { $ifNull: ["$transactions", []] },
                          as: "t",
                          cond: {
                            $eq: ["$$t.transactionType", "REFUND_PAYMENT"],
                          },
                        },
                      },
                    },
                    0,
                  ],
                },
                hasOverpayment: {
                  $gt: [
                    {
                      $size: {
                        $filter: {
                          input: { $ifNull: ["$transactions", []] },
                          as: "transaction",
                          cond: {
                            $and: [
                              {
                                $eq: [
                                  "$$transaction.transactionType",
                                  "BALANCE_PAYMENT",
                                ],
                              },
                              { $lt: ["$$transaction.pendingAmount", 0] },
                            ],
                          },
                        },
                      },
                    },
                    0,
                  ],
                },
                totalExcess: {
                  $sum: {
                    $map: {
                      input: {
                        $filter: {
                          input: { $ifNull: ["$transactions", []] },
                          as: "transaction",
                          cond: {
                            $and: [
                              {
                                $eq: [
                                  "$$transaction.transactionType",
                                  "BALANCE_PAYMENT",
                                ],
                              },
                              { $lt: ["$$transaction.pendingAmount", 0] },
                            ],
                          },
                        },
                      },
                      as: "t",
                      in: { $abs: "$$t.pendingAmount" },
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
                  : { _id: -1 }), // Default to sorting by latest _id if no sort is provided
              },
            },
            { $limit: first + 1 },
            {
              $project: {
                dateUpdated: 1,
                entryNumber: 1,
                entryKey: 1,
                eventName: 1,
                tournamentName: 1,
                playerList: 1,
                club: 1,
                isInSoftware: 1,
                isEarlyBird: 1,
                currentStatus: 1,
                hasOverpayment: 1,
                totalExcess: 1,
                pendingAmount: 1,
                latestPaymentAmount: 1,
                totalRefundAmount: 1,
                hasRefunds: 1,
                totalPaid: 1,
                transactions: 1,
              },
            },
          ];

          let data = await Entry.aggregate(pipeline);

          const edges = data.slice(0, first).map((edge) => ({
            node: edge,
            cursor: toCursor("entry", edge._id.toString()),
          }));

          const total = await Entry.aggregate([
            {
              $match: (() => {
                const { _id, ...rest } = matchStage;
                return rest;
              })(),
            },
            { $count: "total" },
          ]).then((res) => (res[0] ? res[0].total : 0));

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
          };
        } catch (error) {
          throw error;
        }
      },
    ),
    entryEventAmountDetails: compose(
      validateAuth({
        requireSignIn: false,
      }),
    )(async (_: any, args: { referenceNumber: string }) => {
      try {
        let checkDate: Date | undefined = undefined; // date to check early bird against
        const [entryNumber, entryKey] = args.referenceNumber.split("_");
        const entry = await Entry.findOne({ entryNumber, entryKey }).populate(
          "event",
        );
        if (!entry)
          throw new GraphQLError("Entry not found", {
            extensions: { code: "NOT_FOUND" },
          });
        const tournament = await Tournament.findById(entry.event.tournament);
        if (!tournament)
          throw new GraphQLError("Tournament not found", {
            extensions: { code: "NOT_FOUND" },
          });

        const levelApproved = entry.statuses.find(
          (s: any) => s.status === "LEVEL_APPROVED",
        );
        if (levelApproved) checkDate = addDays(endOfDay(levelApproved.date), 3); // 3 days after level approved date, still early bird

        const now = new Date();
        const { earlyBirdRegistrationEnd, registrationPaymentEnd } =
          tournament.dates;
        // Check if the entry is within the early bird registration period
        checkDate = !!(
          checkDate != undefined && checkDate > earlyBirdRegistrationEnd!
        )
          ? checkDate
          : earlyBirdRegistrationEnd!;
        const isEarlyBird = entry.isEarlyBird;

        // const amount =
        //   (entry.event?.type === "DOUBLES" ? 2 : 1) *
        //   parseInt(
        //     String(
        //       // Get early bird price if applicable
        //       isEarlyBird
        //         ? entry.event.earlyBirdPricePerPlayer || 0
        //         : entry.event.pricePerPlayer || 0
        //     )
        //   )

        const amount =
          entry?.transactions?.[entry?.transactions?.length - 1]
            ?.pendingAmount || 0;

        return {
          amount,
          deadline: isEarlyBird ? checkDate! : registrationPaymentEnd!,
          isEarlyBird,
          entry,
        };
      } catch (error) {
        console.error(error);
        throw error;
      }
    }),
    paymentRemarksByEntryId: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.SUPPORT, Role.ACCOUNTING],
      }),
    )(async (_: any, args: { entryId: string }) => {
      try {
        const entry = await Entry.findById(args.entryId);

        if (!entry) {
          throw new GraphQLError("Entry not found", {
            extensions: { code: "NOT_FOUND" },
          });
        }

        const payments = await Payment.find({
          "entryList.entry": new Types.ObjectId(args.entryId),
        })
          .populate({
            path: "remarks.by",
            model: "User",
          })
          .sort({ paymentDate: -1 });

        const paymentRemarks = payments.flatMap((payment) =>
          (payment.remarks || []).map((remark) => ({
            paymentId: payment._id,
            paymentReferenceNumber: payment.referenceNumber,
            payerName: payment.payerName,
            amount: payment.amount,
            remark: remark.remark,
            date: remark.date,
            by: remark.by,
          })),
        );

        return paymentRemarks.sort(
          (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
        );
      } catch (error) {
        throw error;
      }
    }),
    entryStatusHistory: compose(
      validateAuth({
        requireSignIn: false,
      }),
    )(async (_: any, args: { referenceNumber: string }) => {
      try {
        const [entryNumber, entryKey] = args.referenceNumber.split("_");
        const entry = await Entry.findOne({ entryNumber, entryKey }).populate([
          { path: "statuses.by" },
          { path: "event", populate: { path: "tournament" } },
        ]);

        if (!entry)
          throw new GraphQLError("Entry not found", {
            extensions: { code: "NOT_FOUND" },
          });

        const payments = await Payment.find({
          "entryList.entry": entry?._id,
        })
          .select("statuses entryList amount referenceNumber")
          .populate("entryList.entry");

        const paymentStatuses = payments.length
          ? payments.reduce((acc: any[], p: IPayment) => {
              p.statuses.forEach(({ status, date, by }) => {
                acc.push({
                  status: status == "SENT" ? "PAYMENT_SENT" : status,
                  date: date,
                  by: by || null,
                  reason: `Payment of ₱${p.amount} for [${p.entryList.map((e) => e.entry.entryNumber).join(", ")}] (Ref: ${p.referenceNumber})`,
                });
              });
              return acc;
            }, [])
          : [];

        const mergedStatuses = [...entry.statuses, ...paymentStatuses].sort(
          (a, b) => a.date.getTime() - b.date.getTime(),
        );

        await transporter.sendMail({
          from: `"${entry.event.tournament.name}" <${process.env.SMTP_USER}>`,
          to: [entry.player1Entry.email, entry.player2Entry?.email]
            .filter(Boolean)
            .join(", "),
          cc: process.env.CC,
          subject: `Check Entry Status | ${entry.event.tournament.name}`,
          html: await render(
            createElement(CheckStatusEmail, {
              entry: {
                ...entry.toObject(),
                statuses: mergedStatuses,
              } as any,
              event: entry.event,
              tournament: entry.event.tournament,
            }),
          ),
        });

        return mergedStatuses;
      } catch (error) {
        throw error;
      }
    }),
    activePaymentEntryOptions: compose(
      validateAuth({
        requireSignIn: false,
      }),
    )(async () => {
      try {
        const activeEntries = await Entry.find({
          $expr: {
            $in: [
              { $arrayElemAt: ["$statuses.status", -1] },
              [
                "PAYMENT_PENDING",
                "PAYMENT_PARTIALLY_PAID",
                "PAYMENT_PAID",
                "PAYMENT_VERIFIED",
              ],
            ],
          },
        })
          .populate({
            path: "event",
            populate: {
              path: "tournament",
            },
          })
          .sort({ createdAt: -1 })
          .then(
            (entries) =>
              entries.filter((entry) => !!entry.event?.tournament?.isActive), // Filter out entries without a tournament
          );

        return activeEntries.map((entry) => ({
          entryNumber: entry.entryNumber,
          eventName: entry.event.name,
          players: [
            {
              firstName: entry.player1Entry.firstName,
              lastName: entry.player1Entry.lastName,
            },
            ...(entry.player2Entry
              ? [
                  {
                    firstName: entry.player2Entry.firstName,
                    lastName: entry.player2Entry.lastName,
                  },
                ]
              : []),
          ],
          currentStatus: entry.statuses[entry.statuses.length - 1]?.status,
          remainingFee:
            entry.transactions?.[entry?.transactions.length - 1]?.pendingAmount,
        }));
      } catch (error) {
        throw error;
      }
    }),
    // activeRefundEntryOptions: compose(
    //   validateAuth({
    //     requireSignIn: false,
    //   }),
    // )(async () => {
    //   try {
    //     // First, find all entries that have at least one transaction with amountChanged not 0
    //     const activeEntries = await Entry.find({
    //       $and: [
    //         {
    //           statuses: {
    //             $elemMatch: {
    //               status: {
    //                 $in: [
    //                   // "VERIFIED",
    //                   // "REJECTED",
    //                   // "PAYMENT_VERIFIED",
    //                   // "PAYMENT_PARTIALLY_PAID",
    //                   // "PAYMENT_PAID",
    //                   "CANCELLED",
    //                 ],
    //               },
    //             },
    //           },
    //         },
    //         {
    //           "transactions": {
    //             $elemMatch: {
    //               "amountChanged": { $ne: 0 }
    //             }
    //           }
    //         }
    //       ]
    //     })
    //       .populate({
    //         path: "event",
    //         populate: {
    //           path: "tournament",
    //         },
    //       })
    //       .lean()

    //     // Filter entries with active tournaments
    //     const filteredEntries = activeEntries.filter(
    //       (entry) => !!entry.event?.tournament?.isActive
    //     )

    //     const entriesWithPaymentInfo = await Promise.all(
    //       filteredEntries.map(async (entry) => {
    //         // Get all non-zero transactions for logging/information
    //         const nonZeroTransactions = entry.transactions?.filter(
    //           t => t.amountChanged !== 0
    //         ) || []

    //         const latestTransaction = entry.transactions?.[entry.transactions.length - 1]

    //         const payments = await paymentModel.find({
    //           "entryList.entry": entry._id,
    //           statuses: {
    //             $elemMatch: {
    //               status: { $in: ["VERIFIED", "SENT"] }
    //             }
    //           }
    //         })

    //         const totalPaid = payments.reduce((sum, p) => sum + p.amount, 0)
    //         const currentPendingAmount = latestTransaction?.pendingAmount || 0
    //         const refundableAmount = totalPaid - currentPendingAmount

    //         const latestPayment = payments.length > 0
    //           ? payments.sort((a, b) =>
    //             new Date(b.paymentDate).getTime() - new Date(a.paymentDate).getTime()
    //           )[0]
    //           : null

    //         const currentStatus = entry.statuses?.[entry.statuses.length - 1]?.status || null

    //         return {
    //           entryNumber: entry.entryNumber,
    //           eventName: entry.event.name,
    //           players: [
    //             {
    //               firstName: entry.player1Entry.firstName,
    //               lastName: entry.player1Entry.lastName,
    //             },
    //             ...(entry.player2Entry
    //               ? [
    //                 {
    //                   firstName: entry.player2Entry.firstName,
    //                   lastName: entry.player2Entry.lastName,
    //                 },
    //               ]
    //               : []),
    //           ],
    //           currentStatus: currentStatus,
    //           remainingFee: currentPendingAmount,
    //           // Add transaction info for debugging/display if needed
    //           transactionCount: nonZeroTransactions.length,
    //           hasNonZeroTransactions: nonZeroTransactions.length > 0,
    //           paymentInfo: {
    //             totalPaid,
    //             currentPendingAmount,
    //             refundableAmount,
    //             latestPayment: latestPayment ? {
    //               amount: latestPayment.amount,
    //               referenceNumber: latestPayment.referenceNumber,
    //               method: latestPayment.method,
    //               date: latestPayment.paymentDate,
    //             } : null,
    //             payments: payments.map(p => ({
    //               amount: p.amount,
    //               referenceNumber: p.referenceNumber,
    //               method: p.method,
    //               date: p.paymentDate,
    //             })),
    //           },
    //         }
    //       })
    //     )

    //     // Optional: Filter out entries where refundableAmount is 0
    //     // Uncomment if you only want entries with actual refundable amounts
    //     // const entriesWithRefundableAmount = entriesWithPaymentInfo.filter(
    //     //   entry => entry.paymentInfo.refundableAmount > 0
    //     // )

    //     return entriesWithPaymentInfo
    //   } catch (error) {
    //     throw error
    //   }
    // }),
    activeRefundEntryOptions: compose(
      validateAuth({
        requireSignIn: false,
      }),
    )(async () => {
      try {
        const activeEntries = await Entry.find({
          $and: [
            {
              statuses: {
                $elemMatch: {
                  status: {
                    $in: ["VERIFIED", "PAYMENT_VERIFIED", "CANCELLED"],
                  },
                },
              },
            },
            {
              transactions: {
                $elemMatch: {
                  amountChanged: { $ne: 0 },
                },
              },
            },
          ],
        })
          .populate({
            path: "event",
            populate: {
              path: "tournament",
            },
          })
          .sort({ createdAt: -1 })
          .lean();

        const filteredEntries = activeEntries.filter(
          (entry) => !!entry.event?.tournament?.isActive,
        );

        const entriesWithPaymentInfo = await Promise.all(
          filteredEntries.map(async (entry) => {
            const nonZeroTransactions =
              entry.transactions?.filter((t) => t.amountChanged !== 0) || [];

            const latestTransaction =
              entry.transactions?.[entry.transactions.length - 1];
            const currentPendingAmount = latestTransaction?.pendingAmount || 0;

            const payments = await paymentModel.find({
              "entryList.entry": entry._id,
              statuses: {
                $elemMatch: {
                  status: { $in: ["VERIFIED", "SENT"] },
                },
              },
            });

            const totalPaid = payments.reduce((sum, p) => sum + p.amount, 0);
            const isCancelled = entry.statuses?.some(
              (s) => s.status === "CANCELLED",
            );

            const totalRefunded =
              entry.transactions
                ?.filter(
                  (t) => t.transactionType === TransactionType.REFUND_PAYMENT,
                )
                .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

            let refundableAmount = 0;

            if (isCancelled) {
              refundableAmount = totalPaid - totalRefunded;
              console.log(
                `Cancelled entry ${entry.entryNumber}: totalPaid=${totalPaid}, totalRefunded=${totalRefunded}, refundableAmount=${refundableAmount}`,
              );
            } else {
              if (currentPendingAmount < 0) {
                refundableAmount = Math.abs(currentPendingAmount);
              } else {
                refundableAmount = 0;
              }
              console.log(
                `Active entry ${entry.entryNumber}: currentPendingAmount=${currentPendingAmount}, refundableAmount=${refundableAmount}, totalPaid=${totalPaid}`,
              );
            }

            const eventPrice =
              entry.event.type === "DOUBLES"
                ? entry.isEarlyBird
                  ? (entry.event.earlyBirdPricePerPlayer || 0) * 2
                  : (entry.event.pricePerPlayer || 0) * 2
                : entry.isEarlyBird
                  ? entry.event.earlyBirdPricePerPlayer || 0
                  : entry.event.pricePerPlayer || 0;

            const overpaymentAmount =
              totalPaid > eventPrice ? totalPaid - eventPrice : 0;
            const hasOverpayment = overpaymentAmount > 0;

            const latestPayment =
              payments.length > 0
                ? payments.sort(
                    (a, b) =>
                      new Date(b.paymentDate).getTime() -
                      new Date(a.paymentDate).getTime(),
                  )[0]
                : null;

            const currentStatus =
              entry.statuses?.[entry.statuses.length - 1]?.status || null;

            return {
              entryNumber: entry.entryNumber,
              eventName: entry.event.name,
              players: [
                {
                  firstName: entry.player1Entry.firstName,
                  lastName: entry.player1Entry.lastName,
                },
                ...(entry.player2Entry
                  ? [
                      {
                        firstName: entry.player2Entry.firstName,
                        lastName: entry.player2Entry.lastName,
                      },
                    ]
                  : []),
              ],
              currentStatus: currentStatus,
              remainingFee: currentPendingAmount,
              createdAt:
                entry._id.getTimestamp() ||
                entry.statuses?.[0]?.date ||
                new Date(),
              transactionCount: nonZeroTransactions.length,
              hasNonZeroTransactions: nonZeroTransactions.length > 0,
              paymentInfo: {
                totalPaid,
                currentPendingAmount,
                refundableAmount,
                totalRefunded,
                overpayment: {
                  hasOverpayment,
                  amount: overpaymentAmount,
                  percentage:
                    eventPrice > 0
                      ? ((overpaymentAmount / eventPrice) * 100).toFixed(1)
                      : 0,
                },
                eventPrice,
                latestPayment: latestPayment
                  ? {
                      amount: latestPayment.amount,
                      referenceNumber: latestPayment.referenceNumber,
                      method: latestPayment.method,
                      date: latestPayment.paymentDate,
                    }
                  : null,
                payments: payments.map((p) => ({
                  amount: p.amount,
                  referenceNumber: p.referenceNumber,
                  method: p.method,
                  date: p.paymentDate,
                })),
              },
            };
          }),
        );

        const filteredResults = entriesWithPaymentInfo.filter((entry) => {
          if (entry.currentStatus === "CANCELLED") {
            return true;
          }
          return entry.paymentInfo.refundableAmount > 0;
        });

        return filteredResults;
      } catch (error) {
        console.error("Error in activeRefundEntryOptions:", error);
        throw error;
      }
    }),

    entryCountByEvent: compose(
      validateAuth({
        requireSignIn: false,
      }),
    )(async (_: any, args: { eventId: string }) => {
      try {
        const count = await Entry.countDocuments({
          event: args.eventId,
          statuses: {
            $not: {
              $elemMatch: {
                status: { $in: ["CANCELLED", "REJECTED"] },
              },
            },
          },
        });
        return count;
      } catch (error) {
        console.error("Error counting entries for event:", error);
        throw error;
      }
    }),

    verifiedEntriesByTournament: compose(
      validateAuth({
        requireSignIn: false,
      }),
    )(async (_: any, args: { tournamentId: string }) => {
      try {
        const verifiedEntries = await Event.find({
          tournament: args.tournamentId,
        }).then(async (e) => {
          const ids = e.map((ev) => ev._id);
          const verified = await Entry.aggregate([
            {
              $match: {
                event: { $in: ids },
              },
            },
            {
              $lookup: {
                from: "events",
                localField: "event",
                foreignField: "_id",
                as: "event",
              },
            },
            {
              $unwind: "$event",
            },
            {
              $addFields: {
                latestStatus: { $arrayElemAt: ["$statuses", -1] },
              },
            },
            {
              $match: {
                "latestStatus.status": "VERIFIED",
              },
            },
            {
              $group: {
                _id: "$event",
                eventId: { $first: "$event._id" },
                eventName: { $first: "$event.name" },
                totalEntries: { $sum: 1 },
                entryNumbers: { $push: "$entryNumber" },
              },
            },
            {
              $project: {
                _id: 0,
                eventId: 1,
                eventName: 1,
                totalEntries: 1,
                entryNumbers: 1,
              },
            },
          ]);
          return verified || [];
        });
        return verifiedEntries;
      } catch (error) {
        console.error(error);
        throw error;
      }
    }),
    exportEntries: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
      }),
    )(async (_: any, args: { tournamentId: string }, ctx: IContext) => {
      try {
        const result = await Event.find({
          tournament: args.tournamentId,
        })
          .populate("tournament")
          .then(async (e: IEvent[]) => {
            const sortedEvents = await Entry.aggregate([
              {
                $match: {
                  event: { $in: e.map((ev) => ev._id) },
                },
              },
              {
                $lookup: {
                  from: "events",
                  localField: "event",
                  foreignField: "_id",
                  as: "event",
                },
              },
              {
                $unwind: "$event",
              },
              {
                $addFields: {
                  latestStatus: { $arrayElemAt: ["$statuses.status", -1] },
                },
              },
              {
                $group: {
                  _id: "$event",
                  eventName: { $first: "$event.name" },
                  total: { $sum: 1 },
                  pending: {
                    $sum: {
                      $cond: {
                        if: {
                          $in: [
                            "$latestStatus",
                            ["PENDING", "ASSIGNED", "LEVEL_PENDING"],
                          ],
                        },
                        then: 1,
                        else: 0,
                      },
                    },
                  },
                  approved: {
                    $sum: {
                      $cond: {
                        if: {
                          $in: [
                            "$latestStatus",
                            [
                              "LEVEL_APPROVED",
                              "PAYMENT_PENDING",
                              "PAYMENT_REJECTED",
                              "PAYMENT_PARTIALLY_PAID",
                            ],
                          ],
                        },
                        then: 1,
                        else: 0,
                      },
                    },
                  },
                  paid: {
                    $sum: {
                      $cond: {
                        if: {
                          $in: [
                            "$latestStatus",
                            ["PAYMENT_PAID", "PAYMENT_VERIFIED", "VERIFIED"],
                          ],
                        },
                        then: 1,
                        else: 0,
                      },
                    },
                  },
                },
              },
              {
                $project: {
                  _id: 0,
                  eventName: 1,
                  total: 1,
                  pending: 1,
                  approved: 1,
                  paid: 1,
                },
              },
            ]);

            return {
              tournament: e[0]?.tournament.name || "",
              events: sortedEvents,
            };
          });
        if (!result) {
          throw new GraphQLError("No entries found for the tournament", {
            extensions: { code: "NOT_FOUND" },
          });
        }
        return result;
      } catch (error) {
        throw error;
      }
    }),
  },
  Mutation: {
    // registerEntry: compose(
    //   validateAuth({
    //     requireSignIn: false,
    //   }),
    //   validateInput(RegisterEntrySchema),
    // )(async (_: any, args: { input: IEntryInput }) => {
    //   try {
    //     const event = await Event.findById(args.input.event).populate(
    //       "tournament",
    //     )

    //     if (!event) {
    //       throw new GraphQLError("Event not found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })
    //     }

    //     if (!event.tournament) {
    //       throw new GraphQLError("Tournament not found for this event", {
    //         extensions: { code: "NOT_FOUND" },
    //       })
    //     }

    //     const hasEarlyBird = event.tournament.settings?.hasEarlyBird || false
    //     const { earlyBirdRegistrationEnd } = event.tournament.dates

    //     const now = new Date()
    //     const isEarlyBird =
    //       hasEarlyBird && earlyBirdRegistrationEnd
    //         ? now <= new Date(earlyBirdRegistrationEnd)
    //         : false

    //     // console.log("=== EARLY BIRD DEBUG ===");
    //     // console.log("Tournament:", event.tournament.name);
    //     // console.log("hasEarlyBird setting:", hasEarlyBird);
    //     // console.log("earlyBirdRegistrationEnd:", earlyBirdRegistrationEnd);
    //     // console.log("Current date:", now);
    //     // console.log("Is early bird active:", isEarlyBird);
    //     // console.log("========================");

    //     const input = {
    //       ...args.input,
    //       player1Entry: {
    //         ...args.input.player1Entry,
    //         phoneNumber: args.input.player1Entry.phoneNumber
    //       },
    //       ...(args.input.player2Entry && {
    //         player2Entry: {
    //           ...args.input.player2Entry,
    //           phoneNumber: args.input.player2Entry.phoneNumber
    //         }
    //       })
    //     }

    //     const pricePerPlayer =
    //       isEarlyBird && event.earlyBirdPricePerPlayer
    //         ? event.earlyBirdPricePerPlayer
    //         : event.pricePerPlayer

    //     const pendingAmount =
    //       event.type === "DOUBLES" ? 2 * pricePerPlayer : pricePerPlayer

    //     const entry = await Entry.create({
    //       ...input,
    //       isEarlyBird,
    //       statuses: [
    //         {
    //           status: "PENDING",
    //           date: new Date(),
    //           by: null,
    //         },
    //       ],
    //       transactions: [
    //         {
    //           transactionId: null,
    //           transactionType: TransactionType.INITIAL_FEE,
    //           pendingAmount: pendingAmount,
    //           amountChanged: 0,
    //           transactionDate: new Date(),
    //         },
    //       ],
    //     })

    //     if (!entry) {
    //       throw new GraphQLError("Failed to create entry", {
    //         extensions: { code: "INTERNAL_SERVER_ERROR" },
    //       })
    //     }

    //     try {
    //       await transporter.sendMail({
    //         from: `"${event.tournament.name}" <${process.env.SMTP_USER}>`,
    //         to: [entry.player1Entry.email, entry.player2Entry?.email]
    //           .filter(Boolean)
    //           .join(", "),
    //         replyTo: process.env.REPLY_TO,
    //         cc: process.env.CC,
    //         subject: `${event.tournament.name} | Registration Under Review`,
    //         html: await render(
    //           createElement(RegistrationConfirmationEmail, {
    //             entry,
    //             event,
    //             tournament: event.tournament,
    //           }),
    //         ),
    //       })
    //     } catch (emailError) {
    //       console.error("Failed to send registration email:", emailError)
    //     }

    //     pubsub.publish(SUB_TRIGGER, {
    //       entryChanged: {
    //         type: "CREATE",
    //         entry: {
    //           _id: entry._id,
    //           dateUpdated: new Date(),
    //           entryNumber: entry.entryNumber,
    //           entryKey: entry.entryKey,
    //           playerList: {
    //             player1Name:
    //               entry.player1Entry.firstName +
    //               " " +
    //               entry.player1Entry.lastName,
    //             player2Name: entry.player2Entry
    //               ? entry.player2Entry.firstName +
    //               " " +
    //               entry.player2Entry.lastName
    //               : null,
    //           },
    //           eventName: event.name,
    //           tournamentName: event.tournament.name,
    //           club: entry.club,
    //           isInSoftware: entry.isInSoftware || false,
    //           isEarlyBird: entry.isEarlyBird,
    //           currentStatus:
    //             entry?.statuses[entry?.statuses?.length - 1]?.status ||
    //             "PENDING",
    //           pendingAmount: pendingAmount,
    //           hasOverpayment: false,
    //           totalExcess: 0,
    //           totalPaid: 0,
    //           totalRefundAmount: 0,
    //           hasRefunds: false,
    //           latestPaymentAmount: 0,
    //         },
    //       },
    //     })

    //     return {
    //       ok: true,
    //       message: isEarlyBird
    //         ? "Entry registered successfully with early bird discount!"
    //         : "Entry registered successfully",
    //     }
    //   } catch (error) {
    //     console.error("Register entry error:", error)
    //     throw error
    //   }
    // }),

    updateEntryDocumentUrls: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
      }),
    )(async (_: any, args: { input: any }, ctx: IContext) => {
      try {
        const { entryId, player1Id, player2Id, updates } = args.input;

        const entry = await Entry.findById(entryId);
        if (!entry) {
          throw new GraphQLError("Entry not found", {
            extensions: { code: "NOT_FOUND" },
          });
        }

        // Update entry document URLs
        for (const update of updates) {
          const { documentType, oldUrl, newUrl, playerType } = update;

          if (playerType === "player1" && entry.player1Entry?.validDocuments) {
            const validDocs = entry.player1Entry.validDocuments;
            const docIndex = validDocs.findIndex(
              (doc: any) =>
                doc.documentType === documentType && doc.documentURL === oldUrl,
            );
            if (docIndex !== -1 && validDocs[docIndex]) {
              validDocs[docIndex].documentURL = newUrl;
            }
          }

          if (playerType === "player2" && entry.player2Entry?.validDocuments) {
            const validDocs = entry.player2Entry.validDocuments;
            const docIndex = validDocs.findIndex(
              (doc: any) =>
                doc.documentType === documentType && doc.documentURL === oldUrl,
            );
            if (docIndex !== -1 && validDocs[docIndex]) {
              validDocs[docIndex].documentURL = newUrl;
            }
          }
        }

        await entry.save();

        // Update player documents
        if (player1Id) {
          const player1 = await Player.findById(player1Id);
          if (player1?.validDocuments) {
            const validDocs = player1.validDocuments;
            for (const update of updates) {
              if (update.playerType === "player1") {
                const docIndex = validDocs.findIndex(
                  (doc: any) =>
                    doc.documentType === update.documentType &&
                    doc.documentURL === update.oldUrl,
                );
                if (docIndex !== -1 && validDocs[docIndex]) {
                  validDocs[docIndex].documentURL = update.newUrl;
                }
              }
            }
            await player1.save();
          }
        }

        if (player2Id) {
          const player2 = await Player.findById(player2Id);
          if (player2?.validDocuments) {
            const validDocs = player2.validDocuments;
            for (const update of updates) {
              if (update.playerType === "player2") {
                const docIndex = validDocs.findIndex(
                  (doc: any) =>
                    doc.documentType === update.documentType &&
                    doc.documentURL === update.oldUrl,
                );
                if (docIndex !== -1 && validDocs[docIndex]) {
                  validDocs[docIndex].documentURL = update.newUrl;
                }
              }
            }
            await player2.save();
          }
        }

        return {
          ok: true,
          message: `Updated ${updates.length} document URL(s)`,
        };
      } catch (error) {
        console.error("Error updating document URLs:", error);
        throw error;
      }
    }),

    registerEntry: compose(
      validateAuth({
        requireSignIn: false,
      }),
      validateInput(RegisterEntrySchema),
    )(async (_: any, args: { input: IEntryInput }) => {
      try {
        const event = await Event.findById(args.input.event).populate(
          "tournament",
        );

        if (!event) {
          throw new GraphQLError("Event not found", {
            extensions: { code: "NOT_FOUND" },
          });
        }

        if (!event.tournament) {
          throw new GraphQLError("Tournament not found for this event", {
            extensions: { code: "NOT_FOUND" },
          });
        }

        const hasEarlyBird = event.tournament.settings?.hasEarlyBird || false;
        const { earlyBirdRegistrationEnd } = event.tournament.dates;

        const now = new Date();
        const isEarlyBird =
          hasEarlyBird && earlyBirdRegistrationEnd
            ? now <= new Date(earlyBirdRegistrationEnd)
            : false;

        const input = {
          ...args.input,
          player1Entry: {
            ...args.input.player1Entry,
            phoneNumber: args.input.player1Entry.phoneNumber,
          },
          ...(args.input.player2Entry && {
            player2Entry: {
              ...args.input.player2Entry,
              phoneNumber: args.input.player2Entry.phoneNumber,
            },
          }),
        };

        const pricePerPlayer =
          isEarlyBird && event.earlyBirdPricePerPlayer
            ? event.earlyBirdPricePerPlayer
            : event.pricePerPlayer;

        const pendingAmount =
          event.type === "DOUBLES" ? 2 * pricePerPlayer : pricePerPlayer;

        const entry = await Entry.create({
          ...input,
          isEarlyBird,
          statuses: [
            {
              status: "PENDING",
              date: new Date(),
              by: null,
            },
          ],
          transactions: [
            {
              transactionId: null,
              transactionType: TransactionType.INITIAL_FEE,
              pendingAmount: pendingAmount,
              amountChanged: 0,
              transactionDate: new Date(),
            },
          ],
        });

        if (!entry) {
          throw new GraphQLError("Failed to create entry", {
            extensions: { code: "INTERNAL_SERVER_ERROR" },
          });
        }

        try {
          await transporter.sendMail({
            from: `"${event.tournament.name}" <${process.env.SMTP_USER}>`,
            to: [entry.player1Entry.email, entry.player2Entry?.email]
              .filter(Boolean)
              .join(", "),
            replyTo: process.env.REPLY_TO,
            cc: process.env.CC,
            subject: `${event.tournament.name} | Registration Under Review`,
            html: await render(
              createElement(RegistrationConfirmationEmail, {
                entry,
                event,
                tournament: event.tournament,
              }),
            ),
          });
        } catch (emailError) {
          console.error("Failed to send registration email:", emailError);
        }

        pubsub.publish(SUB_TRIGGER, {
          entryChanged: {
            type: "CREATE",
            entry: {
              _id: entry._id,
              dateUpdated: new Date(),
              entryNumber: entry.entryNumber,
              entryKey: entry.entryKey,
              playerList: {
                player1Name:
                  entry.player1Entry.firstName +
                  " " +
                  entry.player1Entry.lastName,
                player2Name: entry.player2Entry
                  ? entry.player2Entry.firstName +
                    " " +
                    entry.player2Entry.lastName
                  : null,
              },
              eventName: event.name,
              tournamentName: event.tournament.name,
              club: entry.club,
              isInSoftware: entry.isInSoftware || false,
              isEarlyBird: entry.isEarlyBird,
              currentStatus:
                entry?.statuses[entry?.statuses?.length - 1]?.status ||
                "PENDING",
              pendingAmount: pendingAmount,
              hasOverpayment: false,
              totalExcess: 0,
              totalPaid: 0,
              totalRefundAmount: 0,
              hasRefunds: false,
              latestPaymentAmount: 0,
            },
          },
        });

        return {
          ok: true,
          message: isEarlyBird
            ? "Entry registered successfully with early bird discount!"
            : "Entry registered successfully",
        };
      } catch (error) {
        console.error("Register entry error:", error);
        throw error;
      }
    }),

    // createEntry: compose(
    //   validateAuth({
    //     allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
    //   }),
    //   validateInput(CreateEntrySchema),
    // )(async (_: any, args: { input: IEntryInput }, ctx: IContext) => {
    //   try {
    //     const event = await Event.findById(args.input.event)
    //     if (!event) {
    //       throw new GraphQLError("Event not found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })
    //     }

    //     const tournament = await Tournament.findById(event.tournament!)
    //     if (!tournament) {
    //       throw new GraphQLError("Tournament not found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })
    //     }

    //     const player1Documents: IValidDocument[] = args.input.player1Entry
    //       .validDocuments
    //       ? args.input.player1Entry.validDocuments.map((doc) => ({
    //         documentURL: doc.documentURL,
    //         documentType: doc.documentType,
    //         dateUploaded: doc.dateUploaded || new Date(),
    //       }))
    //       : []

    //     const player2Documents: IValidDocument[] = args.input.player2Entry
    //       ?.validDocuments
    //       ? args.input.player2Entry.validDocuments.map((doc) => ({
    //         documentURL: doc.documentURL,
    //         documentType: doc.documentType,
    //         dateUploaded: doc.dateUploaded || new Date(),
    //       }))
    //       : []

    //     // Handle player creation/connection during entry creation
    //     let connectedPlayer1Id = args.input.connectedPlayer1
    //     let connectedPlayer2Id = args.input.connectedPlayer2
    //     let shouldHaveAssignedStatus = false

    //     // Handle Player 1
    //     if (args.input.isPlayer1New) {
    //       // Create new player from player1Entry data
    //       const newPlayer1 = await Player.create({
    //         firstName: args.input.player1Entry.firstName,
    //         middleName: args.input.player1Entry.middleName || "",
    //         lastName: args.input.player1Entry.lastName,
    //         suffix: args.input.player1Entry.suffix || "",
    //         gender: args.input.player1Entry.gender,
    //         birthDate: args.input.player1Entry.birthDate,
    //         email: args.input.player1Entry.email,
    //         phoneNumber: `+63${args.input.player1Entry.phoneNumber}`,
    //         jerseySize: args.input.player1Entry.jerseySize,
    //         validDocuments: player1Documents,
    //       })
    //       connectedPlayer1Id = newPlayer1._id
    //       shouldHaveAssignedStatus = true
    //     } else if (args.input.connectedPlayer1) {
    //       if (args.input.migratePlayer1Data) {
    //         const updateData: any = {}

    //         // Map migration fields
    //         Object.entries(args.input.migratePlayer1Data).forEach(
    //           ([key, value]) => {
    //             if (value && key in args.input.player1Entry) {
    //               updateData[key] =
    //                 args.input.player1Entry[
    //                 key as keyof typeof args.input.player1Entry
    //                 ]
    //             }
    //           },
    //         )

    //         // Add documents if requested
    //         if (
    //           player1Documents.length > 0 &&
    //           args.input.migratePlayer1Data.validDocuments
    //         ) {
    //           const player1 = await Player.findById(args.input.connectedPlayer1)
    //           if (player1) {
    //             const existingDocumentURLs = new Set(
    //               player1.validDocuments.map((doc) => doc.documentURL),
    //             )
    //             const newDocuments = player1Documents.filter(
    //               (doc) => !existingDocumentURLs.has(doc.documentURL),
    //             )

    //             if (newDocuments.length > 0) {
    //               updateData.$push = { validDocuments: { $each: newDocuments } }
    //             }
    //           }
    //         }

    //         if (Object.keys(updateData).length > 0) {
    //           await Player.findByIdAndUpdate(
    //             args.input.connectedPlayer1,
    //             updateData,
    //           )
    //         }
    //       }
    //       shouldHaveAssignedStatus = true
    //     }

    //     // Handle Player 2 (if exists)
    //     if (args.input.player2Entry) {
    //       if (args.input.isPlayer2New) {
    //         // Create new player from player2Entry data
    //         const newPlayer2 = await Player.create({
    //           firstName: args.input.player2Entry.firstName,
    //           middleName: args.input.player2Entry.middleName || "",
    //           lastName: args.input.player2Entry.lastName,
    //           suffix: args.input.player2Entry.suffix || "",
    //           gender: args.input.player2Entry.gender,
    //           birthDate: args.input.player2Entry.birthDate,
    //           email: args.input.player2Entry.email,
    //           phoneNumber: `+63${args.input.player2Entry.phoneNumber}`,
    //           jerseySize: args.input.player2Entry.jerseySize,
    //           validDocuments: player2Documents,
    //         })
    //         connectedPlayer2Id = newPlayer2._id
    //         shouldHaveAssignedStatus = true
    //       } else if (args.input.connectedPlayer2) {
    //         // Update existing player if migrate data is requested
    //         if (args.input.migratePlayer2Data) {
    //           const updateData: any = {}

    //           // Map migration fields
    //           Object.entries(args.input.migratePlayer2Data).forEach(
    //             ([key, value]) => {
    //               if (
    //                 value &&
    //                 args.input.player2Entry &&
    //                 key in args.input.player2Entry
    //               ) {
    //                 updateData[key] =
    //                   args.input.player2Entry[
    //                   key as keyof typeof args.input.player2Entry
    //                   ]
    //               }
    //             },
    //           )

    //           // Add documents if requested
    //           if (
    //             player2Documents.length > 0 &&
    //             args.input.migratePlayer2Data.validDocuments
    //           ) {
    //             const player2 = await Player.findById(
    //               args.input.connectedPlayer2,
    //             )
    //             if (player2) {
    //               const existingDocumentURLs = new Set(
    //                 player2.validDocuments.map((doc) => doc.documentURL),
    //               )
    //               const newDocuments = player2Documents.filter(
    //                 (doc) => !existingDocumentURLs.has(doc.documentURL),
    //               )

    //               if (newDocuments.length > 0) {
    //                 updateData.$push = {
    //                   validDocuments: { $each: newDocuments },
    //                 }
    //               }
    //             }
    //           }

    //           if (Object.keys(updateData).length > 0) {
    //             await Player.findByIdAndUpdate(
    //               args.input.connectedPlayer2,
    //               updateData,
    //             )
    //           }
    //         }
    //         shouldHaveAssignedStatus = true
    //       }
    //     }

    //     // Prepare entry data
    //     const entryData: any = {
    //       ...args.input,
    //       connectedPlayer1: connectedPlayer1Id,
    //       connectedPlayer2: connectedPlayer2Id,
    //       isEarlyBird: args.input.isEarlyBird,
    //       player1Entry: {
    //         ...args.input.player1Entry,
    //         validDocuments: player1Documents,
    //       },
    //       ...(args.input.player2Entry && {
    //         player2Entry: {
    //           ...args.input.player2Entry,
    //           validDocuments: player2Documents,
    //         },
    //       }),
    //       statuses: [
    //         {
    //           status: "PENDING",
    //           date: new Date(),
    //           by: null,
    //         },
    //         ...(shouldHaveAssignedStatus
    //           ? [
    //             {
    //               status: "ASSIGNED",
    //               date: new Date(),
    //               by: ctx.user,
    //             },
    //             {
    //               status: "LEVEL_PENDING",
    //               date: new Date(),
    //               by: ctx.user,
    //             },
    //           ]
    //           : []),
    //       ],
    //       transactions: [
    //         {
    //           transactionId: null,
    //           transactionType: TransactionType.INITIAL_FEE,
    //           pendingAmount:
    //             event.type === "DOUBLES"
    //               ? 2 *
    //               (args.input.isEarlyBird
    //                 ? event.earlyBirdPricePerPlayer
    //                 : event.pricePerPlayer)
    //               : args.input.isEarlyBird
    //                 ? event.earlyBirdPricePerPlayer
    //                 : event.pricePerPlayer,
    //           amountChanged: 0,
    //           transactionDate: new Date(),
    //         },
    //       ],
    //     }

    //     delete entryData.migratePlayer1Data
    //     delete entryData.migratePlayer2Data
    //     delete entryData.isPlayer1New
    //     delete entryData.isPlayer2New

    //     const entry = await Entry.create(entryData)

    //     if (!entry) {
    //       throw new GraphQLError("Failed to create entry", {
    //         extensions: { code: "INTERNAL_SERVER_ERROR" },
    //       })
    //     }

    //     try {
    //       const Log = logsModel

    //       const player1Name = `${args.input.player1Entry.firstName} ${args.input.player1Entry.lastName}`
    //       const player2Name = args.input.player2Entry
    //         ? `${args.input.player2Entry.firstName} ${args.input.player2Entry.lastName}`
    //         : null

    //       const eventTypeDisplay =
    //         event.type === "SINGLES" ? "Singles" : "Doubles"

    //       await Log.create({
    //         user: ctx.user._id,
    //         action: `Created ${eventTypeDisplay} entry ${entry.entryNumber} for ${tournament.name} - ${event.name}`,
    //         metadata: {
    //           entryNumber: entry.entryNumber,
    //           tournamentName: tournament.name,
    //           eventName: event.name,
    //           eventType: event.type,
    //           player1: player1Name,
    //           player2: player2Name,
    //           isEarlyBird: args.input.isEarlyBird,
    //           createdBy: {
    //             userId: ctx.user._id,
    //             email: ctx.user.email,
    //             name: ctx.user.name,
    //           },
    //         },
    //       })
    //     } catch (logError) {
    //       console.error("Failed to create log entry:", logError)
    //     }

    //     try {
    //       await transporter.sendMail({
    //         from: `"${tournament.name}" <${process.env.SMTP_USER}>`,
    //         to: [entry.player1Entry.email, entry.player2Entry?.email]
    //           .filter(Boolean)
    //           .join(", "),
    //         replyTo: process.env.REPLY_TO,
    //  cc: process.env.CC,
    //         subject: `${tournament.name} | Registration Under Review`,
    //         html: await render(
    //           createElement(RegistrationConfirmationEmail, {
    //             entry,
    //             event,
    //             tournament,
    //           }),
    //         ),
    //       })
    //     } catch (emailError) {
    //       console.error("Failed to send email:", emailError)
    //     }

    //     const populatedEntry = await Entry.findById(entry._id)
    //       .populate({
    //         path: "event",
    //         populate: { path: "tournament" },
    //       })
    //       .lean()

    //     const currentStatus = shouldHaveAssignedStatus
    //       ? EntryStatus.LEVEL_PENDING
    //       : EntryStatus.PENDING

    //     pubsub.publish(SUB_TRIGGER, {
    //       entryChanged: {
    //         type: "CREATE",
    //         entry: {
    //           _id: entry._id,
    //           dateUpdated: new Date(),
    //           entryNumber: entry.entryNumber,
    //           entryKey: entry.entryKey,
    //           playerList: {
    //             player1Name:
    //               entry.player1Entry.firstName +
    //               " " +
    //               entry.player1Entry.lastName,
    //             player2Name: entry.player2Entry
    //               ? entry.player2Entry.firstName +
    //               " " +
    //               entry.player2Entry.lastName
    //               : null,
    //           },
    //           eventName: event.name,
    //           tournamentName: tournament.name,
    //           club: entry.club,
    //           isInSoftware: entry.isInSoftware,
    //           isEarlyBird: entry.isEarlyBird,
    //           currentStatus,
    //         },
    //       },
    //     })

    //     return {
    //       ok: true,
    //       message: "Entry created successfully",
    //     }
    //   } catch (error) {
    //     console.error("Create entry error:", error)
    //     throw error
    //   }
    // }),

    // createEntry: compose(
    //   validateAuth({
    //     allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
    //   }),
    //   validateInput(CreateEntrySchema),
    // )(async (_: any, args: { input: IEntryInput }, ctx: IContext) => {
    //   try {

    //     const event = await Event.findById(args.input.event)
    //     if (!event) {
    //       throw new GraphQLError("Event not found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })
    //     }

    //     const tournament = await Tournament.findById(event.tournament!)
    //     if (!tournament) {
    //       throw new GraphQLError("Tournament not found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })
    //     }

    //     const player1Documents: IValidDocument[] = args.input.player1Entry
    //       .validDocuments
    //       ? args.input.player1Entry.validDocuments.map((doc) => ({
    //         documentURL: doc.documentURL,
    //         documentType: doc.documentType,
    //         dateUploaded: doc.dateUploaded || new Date(),
    //       }))
    //       : []

    //     const player2Documents: IValidDocument[] = args.input.player2Entry
    //       ?.validDocuments
    //       ? args.input.player2Entry.validDocuments.map((doc) => ({
    //         documentURL: doc.documentURL,
    //         documentType: doc.documentType,
    //         dateUploaded: doc.dateUploaded || new Date(),
    //       }))
    //       : []

    //     let connectedPlayer1Id = args.input.connectedPlayer1
    //     let connectedPlayer2Id = args.input.connectedPlayer2
    //     let shouldHaveAssignedStatus = false

    //     if (args.input.isPlayer1New) {
    //       const newPlayer1 = await Player.create({
    //         firstName: args.input.player1Entry.firstName,
    //         middleName: args.input.player1Entry.middleName || "",
    //         lastName: args.input.player1Entry.lastName,
    //         suffix: args.input.player1Entry.suffix || "",
    //         gender: args.input.player1Entry.gender,
    //         birthDate: args.input.player1Entry.birthDate,
    //         email: args.input.player1Entry.email,
    //         phoneNumber: `0${args.input.player1Entry.phoneNumber}`,
    //         jerseySize: args.input.player1Entry.jerseySize,
    //         validDocuments: player1Documents,
    //       })
    //       connectedPlayer1Id = newPlayer1._id
    //       shouldHaveAssignedStatus = true
    //     } else if (args.input.connectedPlayer1) {
    //       if (args.input.migratePlayer1Data) {
    //         const updateData: any = {}

    //         Object.entries(args.input.migratePlayer1Data).forEach(
    //           ([key, value]) => {
    //             if (value && key in args.input.player1Entry) {
    //               updateData[key] =
    //                 args.input.player1Entry[
    //                 key as keyof typeof args.input.player1Entry
    //                 ]
    //             }
    //           },
    //         )

    //         if (
    //           player1Documents.length > 0 &&
    //           args.input.migratePlayer1Data.validDocuments
    //         ) {
    //           const player1 = await Player.findById(args.input.connectedPlayer1)
    //           if (player1) {
    //             const existingDocumentURLs = new Set(
    //               player1.validDocuments.map((doc) => doc.documentURL),
    //             )
    //             const newDocuments = player1Documents.filter(
    //               (doc) => !existingDocumentURLs.has(doc.documentURL),
    //             )

    //             if (newDocuments.length > 0) {
    //               updateData.$push = { validDocuments: { $each: newDocuments } }
    //             }
    //           }
    //         }

    //         if (Object.keys(updateData).length > 0) {
    //           await Player.findByIdAndUpdate(
    //             args.input.connectedPlayer1,
    //             updateData,
    //           )
    //         }
    //       }
    //       shouldHaveAssignedStatus = true
    //     }

    //     if (args.input.player2Entry) {
    //       if (args.input.isPlayer2New) {
    //         const newPlayer2 = await Player.create({
    //           firstName: args.input.player2Entry.firstName,
    //           middleName: args.input.player2Entry.middleName || "",
    //           lastName: args.input.player2Entry.lastName,
    //           suffix: args.input.player2Entry.suffix || "",
    //           gender: args.input.player2Entry.gender,
    //           birthDate: args.input.player2Entry.birthDate,
    //           email: args.input.player2Entry.email,
    //           phoneNumber: `0${args.input.player2Entry.phoneNumber}`,
    //           jerseySize: args.input.player2Entry.jerseySize,
    //           validDocuments: player2Documents,
    //         })
    //         connectedPlayer2Id = newPlayer2._id
    //         shouldHaveAssignedStatus = true
    //       } else if (args.input.connectedPlayer2) {
    //         if (args.input.migratePlayer2Data) {
    //           const updateData: any = {}

    //           Object.entries(args.input.migratePlayer2Data).forEach(
    //             ([key, value]) => {
    //               if (
    //                 value &&
    //                 args.input.player2Entry &&
    //                 key in args.input.player2Entry
    //               ) {
    //                 updateData[key] =
    //                   args.input.player2Entry[
    //                   key as keyof typeof args.input.player2Entry
    //                   ]
    //               }
    //             },
    //           )

    //           if (
    //             player2Documents.length > 0 &&
    //             args.input.migratePlayer2Data.validDocuments
    //           ) {
    //             const player2 = await Player.findById(
    //               args.input.connectedPlayer2,
    //             )
    //             if (player2) {
    //               const existingDocumentURLs = new Set(
    //                 player2.validDocuments.map((doc) => doc.documentURL),
    //               )
    //               const newDocuments = player2Documents.filter(
    //                 (doc) => !existingDocumentURLs.has(doc.documentURL),
    //               )

    //               if (newDocuments.length > 0) {
    //                 updateData.$push = {
    //                   validDocuments: { $each: newDocuments },
    //                 }
    //               }
    //             }
    //           }

    //           if (Object.keys(updateData).length > 0) {
    //             await Player.findByIdAndUpdate(
    //               args.input.connectedPlayer2,
    //               updateData,
    //             )
    //           }
    //         }
    //         shouldHaveAssignedStatus = true
    //       }
    //     }

    //     const pricePerPlayer = args.input.isEarlyBird && event.earlyBirdPricePerPlayer
    //       ? event.earlyBirdPricePerPlayer
    //       : event.pricePerPlayer;

    //     const pendingAmount = event.type === "DOUBLES"
    //       ? 2 * pricePerPlayer
    //       : pricePerPlayer;

    //     const entryData: any = {
    //       ...args.input,
    //       connectedPlayer1: connectedPlayer1Id,
    //       connectedPlayer2: connectedPlayer2Id,
    //       isEarlyBird: args.input.isEarlyBird,
    //       player1Entry: {
    //         ...args.input.player1Entry,
    //         validDocuments: player1Documents,
    //       },
    //       ...(args.input.player2Entry && {
    //         player2Entry: {
    //           ...args.input.player2Entry,
    //           validDocuments: player2Documents,
    //         },
    //       }),
    //       statuses: [
    //         {
    //           status: "PENDING",
    //           date: new Date(),
    //           by: null,
    //         },
    //         ...(shouldHaveAssignedStatus
    //           ? [
    //             {
    //               status: "ASSIGNED",
    //               date: new Date(),
    //               by: ctx.user,
    //             },
    //             {
    //               status: "LEVEL_PENDING",
    //               date: new Date(),
    //               by: ctx.user,
    //             },
    //           ]
    //           : []),
    //       ],
    //       transactions: [
    //         {
    //           transactionId: null,
    //           transactionType: TransactionType.INITIAL_FEE,
    //           pendingAmount: pendingAmount,
    //           amountChanged: 0,
    //           transactionDate: new Date(),
    //         },
    //       ],
    //     }

    //     delete entryData.migratePlayer1Data
    //     delete entryData.migratePlayer2Data
    //     delete entryData.isPlayer1New
    //     delete entryData.isPlayer2New

    //     const entry = await Entry.create(entryData)

    //     if (!entry) {
    //       throw new GraphQLError("Failed to create entry", {
    //         extensions: { code: "INTERNAL_SERVER_ERROR" },
    //       })
    //     }

    //     try {
    //       const Log = logsModel

    //       const player1Name = `${args.input.player1Entry.firstName} ${args.input.player1Entry.lastName}`
    //       const player2Name = args.input.player2Entry
    //         ? `${args.input.player2Entry.firstName} ${args.input.player2Entry.lastName}`
    //         : null

    //       const eventTypeDisplay =
    //         event.type === "SINGLES" ? "Singles" : "Doubles"

    //       await Log.create({
    //         user: ctx.user._id,
    //         action: `Created ${eventTypeDisplay} entry ${entry.entryNumber} for ${tournament.name} - ${event.name}`,
    //         metadata: {
    //           entryNumber: entry.entryNumber,
    //           tournamentName: tournament.name,
    //           eventName: event.name,
    //           eventType: event.type,
    //           player1: player1Name,
    //           player2: player2Name,
    //           isEarlyBird: args.input.isEarlyBird,
    //           amount: pendingAmount, // Log the amount for debugging
    //           createdBy: {
    //             userId: ctx.user._id,
    //             email: ctx.user.email,
    //             name: ctx.user.name,
    //           },
    //         },
    //       })
    //     } catch (logError) {
    //       console.error("Failed to create log entry:", logError)
    //     }

    //     try {
    //       await transporter.sendMail({
    //         from: `"${tournament.name}" <${process.env.SMTP_USER}>`,
    //         to: [entry.player1Entry.email, entry.player2Entry?.email]
    //           .filter(Boolean)
    //           .join(", "),
    //         replyTo: process.env.REPLY_TO,
    // cc: process.env.CC,
    //         subject: `${tournament.name} | Registration Under Review`,
    //         html: await render(
    //           createElement(RegistrationConfirmationEmail, {
    //             entry,
    //             event,
    //             tournament,
    //           }),
    //         ),
    //       })
    //     } catch (emailError) {
    //       console.error("Failed to send email:", emailError)
    //     }

    //     const populatedEntry = await Entry.findById(entry._id)
    //       .populate({
    //         path: "event",
    //         populate: { path: "tournament" },
    //       })
    //       .lean()

    //     const currentStatus = shouldHaveAssignedStatus
    //       ? EntryStatus.LEVEL_PENDING
    //       : EntryStatus.PENDING

    //     pubsub.publish(SUB_TRIGGER, {
    //       entryChanged: {
    //         type: "CREATE",
    //         entry: {
    //           _id: entry._id,
    //           dateUpdated: new Date(),
    //           entryNumber: entry.entryNumber,
    //           entryKey: entry.entryKey,
    //           playerList: {
    //             player1Name:
    //               entry.player1Entry.firstName +
    //               " " +
    //               entry.player1Entry.lastName,
    //             player2Name: entry.player2Entry
    //               ? entry.player2Entry.firstName +
    //               " " +
    //               entry.player2Entry.lastName
    //               : null,
    //           },
    //           eventName: event.name,
    //           tournamentName: tournament.name,
    //           club: entry.club,
    //           isInSoftware: entry.isInSoftware,
    //           isEarlyBird: entry.isEarlyBird,
    //           currentStatus,
    //         },
    //       },
    //     })

    //     return {
    //       ok: true,
    //       message: "Entry created successfully",
    //     }
    //   } catch (error) {
    //     console.error("Create entry error:", error)
    //     throw error
    //   }
    // }),

    // createEntry: compose(
    //   validateAuth({
    //     allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
    //   }),
    //   validateInput(CreateEntrySchema),
    // )(async (_: any, args: { input: IEntryInput }, ctx: IContext) => {
    //   try {
    //     const event = await Event.findById(args.input.event)
    //     if (!event) {
    //       throw new GraphQLError("Event not found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })
    //     }

    //     const tournament = await Tournament.findById(event.tournament!)
    //     if (!tournament) {
    //       throw new GraphQLError("Tournament not found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })
    //     }

    //     // Format phone numbers at the beginning - THIS IS THE KEY FIX
    //     const formattedInput = {
    //       ...args.input,
    //       player1Entry: {
    //         ...args.input.player1Entry,
    //         phoneNumber: args.input.player1Entry.phoneNumber
    //           ? args.input.player1Entry.phoneNumber.startsWith("0")
    //             ? args.input.player1Entry.phoneNumber
    //             : `0${args.input.player1Entry.phoneNumber}`
    //           : args.input.player1Entry.phoneNumber,
    //       },
    //       ...(args.input.player2Entry && {
    //         player2Entry: {
    //           ...args.input.player2Entry,
    //           phoneNumber: args.input.player2Entry.phoneNumber
    //             ? args.input.player2Entry.phoneNumber.startsWith("0")
    //               ? args.input.player2Entry.phoneNumber
    //               : `0${args.input.player2Entry.phoneNumber}`
    //             : args.input.player2Entry.phoneNumber,
    //         },
    //       }),
    //     }

    //     const player1Documents: IValidDocument[] = formattedInput.player1Entry
    //       .validDocuments
    //       ? formattedInput.player1Entry.validDocuments.map((doc) => ({
    //         documentURL: doc.documentURL,
    //         documentType: doc.documentType,
    //         dateUploaded: doc.dateUploaded || new Date(),
    //       }))
    //       : []

    //     const player2Documents: IValidDocument[] = formattedInput.player2Entry
    //       ?.validDocuments
    //       ? formattedInput.player2Entry.validDocuments.map((doc) => ({
    //         documentURL: doc.documentURL,
    //         documentType: doc.documentType,
    //         dateUploaded: doc.dateUploaded || new Date(),
    //       }))
    //       : []

    //     let connectedPlayer1Id = formattedInput.connectedPlayer1
    //     let connectedPlayer2Id = formattedInput.connectedPlayer2
    //     let shouldHaveAssignedStatus = false

    //     // Handle Player 1
    //     if (formattedInput.isPlayer1New) {
    //       // Create new player from player1Entry data
    //       const newPlayer1 = await Player.create({
    //         firstName: formattedInput.player1Entry.firstName,
    //         middleName: formattedInput.player1Entry.middleName || "",
    //         lastName: formattedInput.player1Entry.lastName,
    //         suffix: formattedInput.player1Entry.suffix || "",
    //         gender: formattedInput.player1Entry.gender,
    //         birthDate: formattedInput.player1Entry.birthDate,
    //         email: formattedInput.player1Entry.email,
    //         phoneNumber: formattedInput.player1Entry.phoneNumber, // Already formatted
    //         jerseySize: formattedInput.player1Entry.jerseySize,
    //         validDocuments: player1Documents,
    //       })
    //       connectedPlayer1Id = newPlayer1._id
    //       shouldHaveAssignedStatus = true
    //     } else if (formattedInput.connectedPlayer1) {
    //       if (formattedInput.migratePlayer1Data) {
    //         const updateData: any = {}

    //         // Map migration fields
    //         Object.entries(formattedInput.migratePlayer1Data).forEach(
    //           ([key, value]) => {
    //             if (value && key in formattedInput.player1Entry) {
    //               updateData[key] =
    //                 formattedInput.player1Entry[
    //                 key as keyof typeof formattedInput.player1Entry
    //                 ]
    //             }
    //           },
    //         )

    //         // Add documents if requested
    //         if (
    //           player1Documents.length > 0 &&
    //           formattedInput.migratePlayer1Data.validDocuments
    //         ) {
    //           const player1 = await Player.findById(
    //             formattedInput.connectedPlayer1,
    //           )
    //           if (player1) {
    //             const existingDocumentURLs = new Set(
    //               player1.validDocuments.map((doc) => doc.documentURL),
    //             )
    //             const newDocuments = player1Documents.filter(
    //               (doc) => !existingDocumentURLs.has(doc.documentURL),
    //             )

    //             if (newDocuments.length > 0) {
    //               updateData.$push = { validDocuments: { $each: newDocuments } }
    //             }
    //           }
    //         }

    //         if (Object.keys(updateData).length > 0) {
    //           await Player.findByIdAndUpdate(
    //             formattedInput.connectedPlayer1,
    //             updateData,
    //           )
    //         }
    //       }
    //       shouldHaveAssignedStatus = true
    //     }

    //     // Handle Player 2 (if exists)
    //     if (formattedInput.player2Entry) {
    //       if (formattedInput.isPlayer2New) {
    //         // Create new player from player2Entry data
    //         const newPlayer2 = await Player.create({
    //           firstName: formattedInput.player2Entry.firstName,
    //           middleName: formattedInput.player2Entry.middleName || "",
    //           lastName: formattedInput.player2Entry.lastName,
    //           suffix: formattedInput.player2Entry.suffix || "",
    //           gender: formattedInput.player2Entry.gender,
    //           birthDate: formattedInput.player2Entry.birthDate,
    //           email: formattedInput.player2Entry.email,
    //           phoneNumber: formattedInput.player2Entry.phoneNumber, // Already formatted
    //           jerseySize: formattedInput.player2Entry.jerseySize,
    //           validDocuments: player2Documents,
    //         })
    //         connectedPlayer2Id = newPlayer2._id
    //         shouldHaveAssignedStatus = true
    //       } else if (formattedInput.connectedPlayer2) {
    //         // Update existing player if migrate data is requested
    //         if (formattedInput.migratePlayer2Data) {
    //           const updateData: any = {}

    //           // Map migration fields
    //           Object.entries(formattedInput.migratePlayer2Data).forEach(
    //             ([key, value]) => {
    //               if (
    //                 value &&
    //                 formattedInput.player2Entry &&
    //                 key in formattedInput.player2Entry
    //               ) {
    //                 updateData[key] =
    //                   formattedInput.player2Entry[
    //                   key as keyof typeof formattedInput.player2Entry
    //                   ]
    //               }
    //             },
    //           )

    //           // Add documents if requested
    //           if (
    //             player2Documents.length > 0 &&
    //             formattedInput.migratePlayer2Data.validDocuments
    //           ) {
    //             const player2 = await Player.findById(
    //               formattedInput.connectedPlayer2,
    //             )
    //             if (player2) {
    //               const existingDocumentURLs = new Set(
    //                 player2.validDocuments.map((doc) => doc.documentURL),
    //               )
    //               const newDocuments = player2Documents.filter(
    //                 (doc) => !existingDocumentURLs.has(doc.documentURL),
    //               )

    //               if (newDocuments.length > 0) {
    //                 updateData.$push = {
    //                   validDocuments: { $each: newDocuments },
    //                 }
    //               }
    //             }
    //           }

    //           if (Object.keys(updateData).length > 0) {
    //             await Player.findByIdAndUpdate(
    //               formattedInput.connectedPlayer2,
    //               updateData,
    //             )
    //           }
    //         }
    //         shouldHaveAssignedStatus = true
    //       }
    //     }

    //     // FIX: Calculate the correct pending amount based on isEarlyBird
    //     const pricePerPlayer =
    //       formattedInput.isEarlyBird && event.earlyBirdPricePerPlayer
    //         ? event.earlyBirdPricePerPlayer
    //         : event.pricePerPlayer

    //     const pendingAmount =
    //       event.type === "DOUBLES" ? 2 * pricePerPlayer : pricePerPlayer

    //     const entryData: any = {
    //       ...formattedInput, // Use formattedInput here instead of args.input
    //       connectedPlayer1: connectedPlayer1Id,
    //       connectedPlayer2: connectedPlayer2Id,
    //       isEarlyBird: formattedInput.isEarlyBird,
    //       player1Entry: {
    //         ...formattedInput.player1Entry, // Use formattedInput
    //         validDocuments: player1Documents,
    //       },
    //       ...(formattedInput.player2Entry && {
    //         player2Entry: {
    //           ...formattedInput.player2Entry, // Use formattedInput
    //           validDocuments: player2Documents,
    //         },
    //       }),
    //       statuses: [
    //         {
    //           status: "PENDING",
    //           date: new Date(),
    //           by: null,
    //         },
    //         ...(shouldHaveAssignedStatus
    //           ? [
    //             {
    //               status: "ASSIGNED",
    //               date: new Date(),
    //               by: ctx.user,
    //             },
    //             {
    //               status: "LEVEL_PENDING",
    //               date: new Date(),
    //               by: ctx.user,
    //             },
    //           ]
    //           : []),
    //       ],
    //       transactions: [
    //         {
    //           transactionId: null,
    //           transactionType: TransactionType.INITIAL_FEE,
    //           pendingAmount: pendingAmount,
    //           amountChanged: 0,
    //           transactionDate: new Date(),
    //         },
    //       ],
    //     }

    //     delete entryData.migratePlayer1Data
    //     delete entryData.migratePlayer2Data
    //     delete entryData.isPlayer1New
    //     delete entryData.isPlayer2New

    //     const entry = await Entry.create(entryData)

    //     if (!entry) {
    //       throw new GraphQLError("Failed to create entry", {
    //         extensions: { code: "INTERNAL_SERVER_ERROR" },
    //       })
    //     }

    //     try {
    //       const Log = logsModel

    //       const player1Name = `${formattedInput.player1Entry.firstName} ${formattedInput.player1Entry.lastName}`
    //       const player2Name = formattedInput.player2Entry
    //         ? `${formattedInput.player2Entry.firstName} ${formattedInput.player2Entry.lastName}`
    //         : null

    //       const eventTypeDisplay =
    //         event.type === "SINGLES" ? "Singles" : "Doubles"

    //       await Log.create({
    //         user: ctx.user._id,
    //         action: `Created ${eventTypeDisplay} entry ${entry.entryNumber} for ${tournament.name} - ${event.name}`,
    //         metadata: {
    //           entryNumber: entry.entryNumber,
    //           tournamentName: tournament.name,
    //           eventName: event.name,
    //           eventType: event.type,
    //           player1: player1Name,
    //           player2: player2Name,
    //           isEarlyBird: formattedInput.isEarlyBird,
    //           amount: pendingAmount,
    //           createdBy: {
    //             userId: ctx.user._id,
    //             email: ctx.user.email,
    //             name: ctx.user.name,
    //           },
    //         },
    //       })
    //     } catch (logError) {
    //       console.error("Failed to create log entry:", logError)
    //     }

    //     try {
    //       await transporter.sendMail({
    //         from: `"${tournament.name}" <${process.env.SMTP_USER}>`,
    //         to: [entry.player1Entry.email, entry.player2Entry?.email]
    //           .filter(Boolean)
    //           .join(", "),
    //         replyTo: process.env.REPLY_TO,
    //         cc: process.env.CC,
    //         subject: `${tournament.name} | Registration Under Review`,
    //         html: await render(
    //           createElement(RegistrationConfirmationEmail, {
    //             entry,
    //             event,
    //             tournament,
    //           }),
    //         ),
    //       })
    //     } catch (emailError) {
    //       console.error("Failed to send email:", emailError)
    //     }

    //     const populatedEntry = await Entry.findById(entry._id)
    //       .populate({
    //         path: "event",
    //         populate: { path: "tournament" },
    //       })
    //       .lean()

    //     const currentStatus = shouldHaveAssignedStatus
    //       ? EntryStatus.LEVEL_PENDING
    //       : EntryStatus.PENDING

    //     pubsub.publish(SUB_TRIGGER, {
    //       entryChanged: {
    //         type: "CREATE",
    //         entry: {
    //           _id: entry._id,
    //           dateUpdated: new Date(),
    //           entryNumber: entry.entryNumber,
    //           entryKey: entry.entryKey,
    //           playerList: {
    //             player1Name:
    //               entry.player1Entry.firstName +
    //               " " +
    //               entry.player1Entry.lastName,
    //             player2Name: entry.player2Entry
    //               ? entry.player2Entry.firstName +
    //               " " +
    //               entry.player2Entry.lastName
    //               : null,
    //           },
    //           eventName: event.name,
    //           tournamentName: tournament.name,
    //           club: entry.club,
    //           isInSoftware: entry.isInSoftware,
    //           isEarlyBird: entry.isEarlyBird,
    //           currentStatus,
    //         },
    //       },
    //     })

    //     return {
    //       ok: true,
    //       message: "Entry created successfully",
    //     }
    //   } catch (error) {
    //     console.error("Create entry error:", error)
    //     throw error
    //   }
    // }),

    // March 26
    // createEntry: compose(
    //   validateAuth({
    //     allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
    //   }),
    //   validateInput(CreateEntrySchema),
    // )(async (_: any, args: { input: IEntryInput }, ctx: IContext) => {
    //   try {
    //     const event = await Event.findById(args.input.event)
    //     if (!event) {
    //       throw new GraphQLError("Event not found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })
    //     }

    //     const tournament = await Tournament.findById(event.tournament!)
    //     if (!tournament) {
    //       throw new GraphQLError("Tournament not found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })
    //     }

    //     // Format phone numbers at the beginning
    //     const formattedInput = {
    //       ...args.input,
    //       player1Entry: {
    //         ...args.input.player1Entry,
    //         phoneNumber: args.input.player1Entry.phoneNumber
    //           ? args.input.player1Entry.phoneNumber.startsWith("0")
    //             ? args.input.player1Entry.phoneNumber
    //             : `0${args.input.player1Entry.phoneNumber}`
    //           : args.input.player1Entry.phoneNumber,
    //       },
    //       ...(args.input.player2Entry && {
    //         player2Entry: {
    //           ...args.input.player2Entry,
    //           phoneNumber: args.input.player2Entry.phoneNumber
    //             ? args.input.player2Entry.phoneNumber.startsWith("0")
    //               ? args.input.player2Entry.phoneNumber
    //               : `0${args.input.player2Entry.phoneNumber}`
    //             : args.input.player2Entry.phoneNumber,
    //         },
    //       }),
    //     }

    //     const player1Documents: IValidDocument[] = formattedInput.player1Entry
    //       .validDocuments
    //       ? formattedInput.player1Entry.validDocuments.map((doc) => ({
    //           documentURL: doc.documentURL,
    //           documentType: doc.documentType,
    //           dateUploaded: doc.dateUploaded || new Date(),
    //         }))
    //       : []

    //     const player2Documents: IValidDocument[] = formattedInput.player2Entry
    //       ?.validDocuments
    //       ? formattedInput.player2Entry.validDocuments.map((doc) => ({
    //           documentURL: doc.documentURL,
    //           documentType: doc.documentType,
    //           dateUploaded: doc.dateUploaded || new Date(),
    //         }))
    //       : []

    //     let connectedPlayer1Id = formattedInput.connectedPlayer1
    //     let connectedPlayer2Id = formattedInput.connectedPlayer2
    //     let shouldHaveAssignedStatus = false
    //     const newlyCreatedPlayers: Types.ObjectId[] = [] // Track newly created players for jersey creation

    //     // Handle Player 1
    //     if (formattedInput.isPlayer1New) {
    //       // Create new player from player1Entry data
    //       const newPlayer1 = await Player.create({
    //         firstName: formattedInput.player1Entry.firstName,
    //         middleName: formattedInput.player1Entry.middleName || "",
    //         lastName: formattedInput.player1Entry.lastName,
    //         suffix: formattedInput.player1Entry.suffix || "",
    //         gender: formattedInput.player1Entry.gender,
    //         birthDate: formattedInput.player1Entry.birthDate,
    //         email: formattedInput.player1Entry.email,
    //         phoneNumber: formattedInput.player1Entry.phoneNumber,
    //         jerseySize: formattedInput.player1Entry.jerseySize,
    //         validDocuments: player1Documents,
    //       })
    //       connectedPlayer1Id = newPlayer1._id
    //       newlyCreatedPlayers.push(newPlayer1._id)
    //       shouldHaveAssignedStatus = true
    //     } else if (formattedInput.connectedPlayer1) {
    //       if (formattedInput.migratePlayer1Data) {
    //         const updateData: any = {}

    //         // Map migration fields
    //         Object.entries(formattedInput.migratePlayer1Data).forEach(
    //           ([key, value]) => {
    //             if (value && key in formattedInput.player1Entry) {
    //               updateData[key] =
    //                 formattedInput.player1Entry[
    //                   key as keyof typeof formattedInput.player1Entry
    //                 ]
    //             }
    //           },
    //         )

    //         // Add documents if requested
    //         if (
    //           player1Documents.length > 0 &&
    //           formattedInput.migratePlayer1Data.validDocuments
    //         ) {
    //           const player1 = await Player.findById(
    //             formattedInput.connectedPlayer1,
    //           )
    //           if (player1) {
    //             const existingDocumentURLs = new Set(
    //               player1.validDocuments.map((doc) => doc.documentURL),
    //             )
    //             const newDocuments = player1Documents.filter(
    //               (doc) => !existingDocumentURLs.has(doc.documentURL),
    //             )

    //             if (newDocuments.length > 0) {
    //               updateData.$push = { validDocuments: { $each: newDocuments } }
    //             }
    //           }
    //         }

    //         if (Object.keys(updateData).length > 0) {
    //           await Player.findByIdAndUpdate(
    //             formattedInput.connectedPlayer1,
    //             updateData,
    //           )
    //         }
    //       }
    //       shouldHaveAssignedStatus = true
    //     }

    //     // Handle Player 2 (if exists)
    //     if (formattedInput.player2Entry) {
    //       if (formattedInput.isPlayer2New) {
    //         // Create new player from player2Entry data
    //         const newPlayer2 = await Player.create({
    //           firstName: formattedInput.player2Entry.firstName,
    //           middleName: formattedInput.player2Entry.middleName || "",
    //           lastName: formattedInput.player2Entry.lastName,
    //           suffix: formattedInput.player2Entry.suffix || "",
    //           gender: formattedInput.player2Entry.gender,
    //           birthDate: formattedInput.player2Entry.birthDate,
    //           email: formattedInput.player2Entry.email,
    //           phoneNumber: formattedInput.player2Entry.phoneNumber,
    //           jerseySize: formattedInput.player2Entry.jerseySize,
    //           validDocuments: player2Documents,
    //         })
    //         connectedPlayer2Id = newPlayer2._id
    //         newlyCreatedPlayers.push(newPlayer2._id)
    //         shouldHaveAssignedStatus = true
    //       } else if (formattedInput.connectedPlayer2) {
    //         // Update existing player if migrate data is requested
    //         if (formattedInput.migratePlayer2Data) {
    //           const updateData: any = {}

    //           // Map migration fields
    //           Object.entries(formattedInput.migratePlayer2Data).forEach(
    //             ([key, value]) => {
    //               if (
    //                 value &&
    //                 formattedInput.player2Entry &&
    //                 key in formattedInput.player2Entry
    //               ) {
    //                 updateData[key] =
    //                   formattedInput.player2Entry[
    //                     key as keyof typeof formattedInput.player2Entry
    //                   ]
    //               }
    //             },
    //           )

    //           // Add documents if requested
    //           if (
    //             player2Documents.length > 0 &&
    //             formattedInput.migratePlayer2Data.validDocuments
    //           ) {
    //             const player2 = await Player.findById(
    //               formattedInput.connectedPlayer2,
    //             )
    //             if (player2) {
    //               const existingDocumentURLs = new Set(
    //                 player2.validDocuments.map((doc) => doc.documentURL),
    //               )
    //               const newDocuments = player2Documents.filter(
    //                 (doc) => !existingDocumentURLs.has(doc.documentURL),
    //               )

    //               if (newDocuments.length > 0) {
    //                 updateData.$push = {
    //                   validDocuments: { $each: newDocuments },
    //                 }
    //               }
    //             }
    //           }

    //           if (Object.keys(updateData).length > 0) {
    //             await Player.findByIdAndUpdate(
    //               formattedInput.connectedPlayer2,
    //               updateData,
    //             )
    //           }
    //         }
    //         shouldHaveAssignedStatus = true
    //       }
    //     }

    //     // Calculate the correct pending amount based on isEarlyBird
    //     const pricePerPlayer =
    //       formattedInput.isEarlyBird && event.earlyBirdPricePerPlayer
    //         ? event.earlyBirdPricePerPlayer
    //         : event.pricePerPlayer

    //     const pendingAmount =
    //       event.type === "DOUBLES" ? 2 * pricePerPlayer : pricePerPlayer

    //     const entryData: any = {
    //       ...formattedInput,
    //       connectedPlayer1: connectedPlayer1Id,
    //       connectedPlayer2: connectedPlayer2Id,
    //       isEarlyBird: formattedInput.isEarlyBird,
    //       player1Entry: {
    //         ...formattedInput.player1Entry,
    //         validDocuments: player1Documents,
    //       },
    //       ...(formattedInput.player2Entry && {
    //         player2Entry: {
    //           ...formattedInput.player2Entry,
    //           validDocuments: player2Documents,
    //         },
    //       }),
    //       statuses: [
    //         {
    //           status: "PENDING",
    //           date: new Date(),
    //           by: null,
    //         },
    //         ...(shouldHaveAssignedStatus
    //           ? [
    //               {
    //                 status: "ASSIGNED",
    //                 date: new Date(),
    //                 by: ctx.user,
    //               },
    //               {
    //                 status: "LEVEL_PENDING",
    //                 date: new Date(),
    //                 by: ctx.user,
    //               },
    //             ]
    //           : []),
    //       ],
    //       transactions: [
    //         {
    //           transactionId: null,
    //           transactionType: TransactionType.INITIAL_FEE,
    //           pendingAmount: pendingAmount,
    //           amountChanged: 0,
    //           transactionDate: new Date(),
    //         },
    //       ],
    //     }

    //     delete entryData.migratePlayer1Data
    //     delete entryData.migratePlayer2Data
    //     delete entryData.isPlayer1New
    //     delete entryData.isPlayer2New

    //     const entry = await Entry.create(entryData)

    //     if (!entry) {
    //       throw new GraphQLError("Failed to create entry", {
    //         extensions: { code: "INTERNAL_SERVER_ERROR" },
    //       })
    //     }

    //     // ============= JERSEY CREATION FOR NEWLY CREATED PLAYERS =============
    //     const createdJerseys: any[] = []

    //     // Create jersey for player 1 if newly created and has jersey size
    //     if (connectedPlayer1Id && formattedInput.player1Entry?.jerseySize) {
    //       if (
    //         newlyCreatedPlayers.includes(connectedPlayer1Id as Types.ObjectId)
    //       ) {
    //         try {
    //           const existingJersey = await jerseyModel.findOne({
    //             player: connectedPlayer1Id,
    //             tournament: tournament._id,
    //           })

    //           if (!existingJersey) {
    //             const jerseyData: any = {
    //               size: formattedInput.player1Entry.jerseySize,
    //               player: connectedPlayer1Id,
    //               tournament: tournament._id,
    //               statuses: [
    //                 {
    //                   status: JerseyStatus.PENDING,
    //                   dateUpdated: new Date(),
    //                 },
    //               ],
    //             }

    //             const jersey = await jerseyModel.create(jerseyData)

    //             const populatedJersey = await jerseyModel
    //               .findById(jersey._id)
    //               .populate<{ player: any; tournament: any }>("player")
    //               .populate<{ player: any; tournament: any }>("tournament")

    //             if (populatedJersey) {
    //               createdJerseys.push(populatedJersey)

    //               pubsub.publish("JERSEY_CHANGED", {
    //                 jerseyChanged: {
    //                   type: "CREATE",
    //                   jersey: {
    //                     ...populatedJersey.toObject(),
    //                     playerName:
    //                       `${populatedJersey.player.firstName} ${populatedJersey.player.lastName}`.trim(),
    //                     tournamentName: populatedJersey.tournament.name,
    //                     currentStatus: JerseyStatus.PENDING,
    //                   },
    //                 },
    //               })
    //             }
    //           }
    //         } catch (jerseyError) {
    //           console.error("Failed to create jersey for player1:", jerseyError)
    //         }
    //       }
    //     }

    //     // Create jersey for player 2 if newly created and has jersey size
    //     if (connectedPlayer2Id && formattedInput.player2Entry?.jerseySize) {
    //       if (
    //         newlyCreatedPlayers.includes(connectedPlayer2Id as Types.ObjectId)
    //       ) {
    //         try {
    //           const existingJersey = await jerseyModel.findOne({
    //             player: connectedPlayer2Id,
    //             tournament: tournament._id,
    //           })

    //           if (!existingJersey) {
    //             const jerseyData: any = {
    //               size: formattedInput.player2Entry.jerseySize,
    //               player: connectedPlayer2Id,
    //               tournament: tournament._id,
    //               statuses: [
    //                 {
    //                   status: JerseyStatus.PENDING,
    //                   dateUpdated: new Date(),
    //                 },
    //               ],
    //             }

    //             const jersey = await jerseyModel.create(jerseyData)

    //             const populatedJersey = await jerseyModel
    //               .findById(jersey._id)
    //               .populate<{ player: any; tournament: any }>("player")
    //               .populate<{ player: any; tournament: any }>("tournament")

    //             if (populatedJersey) {
    //               createdJerseys.push(populatedJersey)

    //               pubsub.publish("JERSEY_CHANGED", {
    //                 jerseyChanged: {
    //                   type: "CREATE",
    //                   jersey: {
    //                     ...populatedJersey.toObject(),
    //                     playerName:
    //                       `${populatedJersey.player.firstName} ${populatedJersey.player.lastName}`.trim(),
    //                     tournamentName: populatedJersey.tournament.name,
    //                     currentStatus: JerseyStatus.PENDING,
    //                   },
    //                 },
    //               })
    //             }
    //           }
    //         } catch (jerseyError) {
    //           console.error("Failed to create jersey for player2:", jerseyError)
    //         }
    //       }
    //     }

    //     // Send emails for created jerseys
    //     if (createdJerseys.length > 0) {
    //       for (const jersey of createdJerseys) {
    //         try {
    //           const typedJersey = jersey as any
    //           const player = typedJersey.player
    //           const tournament = typedJersey.tournament

    //           let playerEntryData: IPlayerEntry | null | undefined = null

    //           const playerIdStr = player._id.toString()
    //           if (
    //             connectedPlayer1Id &&
    //             playerIdStr ===
    //               (connectedPlayer1Id as Types.ObjectId).toString()
    //           ) {
    //             playerEntryData = formattedInput.player1Entry
    //           } else if (
    //             connectedPlayer2Id &&
    //             playerIdStr ===
    //               (connectedPlayer2Id as Types.ObjectId).toString()
    //           ) {
    //             playerEntryData = formattedInput.player2Entry
    //           }

    //           await transporter.sendMail({
    //             from: `"${tournament?.name || "Tournament"}" <${process.env.SMTP_USER}>`,
    //             to: player.email,
    //             replyTo: process.env.REPLY_TO,
    //             cc: process.env.CC,
    //             subject: `${tournament?.name} | Jersey Order Created`,
    //             html: await render(
    //               createElement(JerseyEmail, {
    //                 jersey: typedJersey,
    //                 player: player,
    //                 tournament: tournament,
    //                 entry: {
    //                   ...entry.toObject(),
    //                   playerEntry: playerEntryData,
    //                 },
    //               }),
    //             ),
    //           })
    //         } catch (emailError) {
    //           console.error("Failed to send jersey email:", emailError)
    //         }
    //       }
    //     }
    //     // ============= END JERSEY CREATION =============

    //     // Log entry creation
    //     try {
    //       const Log = logsModel

    //       const player1Name = `${formattedInput.player1Entry.firstName} ${formattedInput.player1Entry.lastName}`
    //       const player2Name = formattedInput.player2Entry
    //         ? `${formattedInput.player2Entry.firstName} ${formattedInput.player2Entry.lastName}`
    //         : null

    //       const eventTypeDisplay =
    //         event.type === "SINGLES" ? "Singles" : "Doubles"

    //       await Log.create({
    //         user: ctx.user._id,
    //         action: `Created ${eventTypeDisplay} entry ${entry.entryNumber} for ${tournament.name} - ${event.name}`,
    //         metadata: {
    //           entryNumber: entry.entryNumber,
    //           tournamentName: tournament.name,
    //           eventName: event.name,
    //           eventType: event.type,
    //           player1: player1Name,
    //           player2: player2Name,
    //           isEarlyBird: formattedInput.isEarlyBird,
    //           amount: pendingAmount,
    //           jerseysCreated:
    //             createdJerseys.length > 0
    //               ? createdJerseys.map((j) => ({
    //                   playerName: `${j.player.firstName} ${j.player.lastName}`,
    //                   size: j.size,
    //                 }))
    //               : [],
    //           createdBy: {
    //             userId: ctx.user._id,
    //             email: ctx.user.email,
    //             name: ctx.user.name,
    //           },
    //         },
    //       })
    //     } catch (logError) {
    //       console.error("Failed to create log entry:", logError)
    //     }

    //     // Log jersey creation separately if any jerseys were created
    //     if (createdJerseys.length > 0) {
    //       try {
    //         const Log = logsModel
    //         const player1Name = `${formattedInput.player1Entry.firstName} ${formattedInput.player1Entry.lastName}`
    //         const player2Name = formattedInput.player2Entry
    //           ? `${formattedInput.player2Entry.firstName} ${formattedInput.player2Entry.lastName}`
    //           : null

    //         await Log.create({
    //           user: ctx.user._id,
    //           action: `Created ${createdJerseys.length} jersey(s) during entry creation for ${entry.entryNumber}`,
    //           metadata: {
    //             entryNumber: entry.entryNumber,
    //             tournamentName: tournament.name,
    //             player1: player1Name,
    //             player2: player2Name,
    //             jerseysCreated: createdJerseys.map((j) => ({
    //               playerName: `${j.player.firstName} ${j.player.lastName}`,
    //               size: j.size,
    //             })),
    //             createdBy: {
    //               userId: ctx.user._id,
    //               email: ctx.user.email,
    //               name: ctx.user.name,
    //             },
    //           },
    //         })
    //       } catch (logError) {
    //         console.error("Failed to create jersey log entry:", logError)
    //       }
    //     }

    //     // Send registration email
    //     try {
    //       await transporter.sendMail({
    //         from: `"${tournament.name}" <${process.env.SMTP_USER}>`,
    //         to: [entry.player1Entry.email, entry.player2Entry?.email]
    //           .filter(Boolean)
    //           .join(", "),
    //         replyTo: process.env.REPLY_TO,
    //         cc: process.env.CC,
    //         subject: `${tournament.name} | Registration Under Review`,
    //         html: await render(
    //           createElement(RegistrationConfirmationEmail, {
    //             entry,
    //             event,
    //             tournament,
    //           }),
    //         ),
    //       })
    //     } catch (emailError) {
    //       console.error("Failed to send email:", emailError)
    //     }

    //     const populatedEntry = await Entry.findById(entry._id)
    //       .populate({
    //         path: "event",
    //         populate: { path: "tournament" },
    //       })
    //       .lean()

    //     const currentStatus = shouldHaveAssignedStatus
    //       ? EntryStatus.LEVEL_PENDING
    //       : EntryStatus.PENDING

    //     pubsub.publish(SUB_TRIGGER, {
    //       entryChanged: {
    //         type: "CREATE",
    //         entry: {
    //           _id: entry._id,
    //           dateUpdated: new Date(),
    //           entryNumber: entry.entryNumber,
    //           entryKey: entry.entryKey,
    //           playerList: {
    //             player1Name:
    //               entry.player1Entry.firstName +
    //               " " +
    //               entry.player1Entry.lastName,
    //             player2Name: entry.player2Entry
    //               ? entry.player2Entry.firstName +
    //                 " " +
    //                 entry.player2Entry.lastName
    //               : null,
    //           },
    //           eventName: event.name,
    //           tournamentName: tournament.name,
    //           club: entry.club,
    //           isInSoftware: entry.isInSoftware,
    //           isEarlyBird: entry.isEarlyBird,
    //           currentStatus,
    //         },
    //       },
    //     })

    //     return {
    //       ok: true,
    //       message: `Entry created successfully${createdJerseys.length > 0 ? ` with ${createdJerseys.length} jersey(s) created` : ""}`,
    //     }
    //   } catch (error) {
    //     console.error("Create entry error:", error)
    //     throw error
    //   }
    // }),

    // createEntry: compose(
    //   validateAuth({
    //     allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
    //   }),
    //   validateInput(CreateEntrySchema),
    // )(async (_: any, args: { input: IEntryInput }, ctx: IContext) => {
    //   try {
    //     const event = await Event.findById(args.input.event)
    //     if (!event) {
    //       throw new GraphQLError("Event not found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })
    //     }

    //     const tournament = await Tournament.findById(event.tournament!)
    //     if (!tournament) {
    //       throw new GraphQLError("Tournament not found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })
    //     }

    //     const hasFreeJersey = tournament.settings?.hasFreeJersey || false

    //     const formattedInput = {
    //       ...args.input,
    //       player1Entry: {
    //         ...args.input.player1Entry,
    //         phoneNumber: args.input.player1Entry.phoneNumber
    //           ? args.input.player1Entry.phoneNumber.startsWith("0")
    //             ? args.input.player1Entry.phoneNumber
    //             : `0${args.input.player1Entry.phoneNumber}`
    //           : args.input.player1Entry.phoneNumber,
    //       },
    //       ...(args.input.player2Entry && {
    //         player2Entry: {
    //           ...args.input.player2Entry,
    //           phoneNumber: args.input.player2Entry.phoneNumber
    //             ? args.input.player2Entry.phoneNumber.startsWith("0")
    //               ? args.input.player2Entry.phoneNumber
    //               : `0${args.input.player2Entry.phoneNumber}`
    //             : args.input.player2Entry.phoneNumber,
    //         },
    //       }),
    //     }

    //     const player1Documents: IValidDocument[] = formattedInput.player1Entry
    //       .validDocuments
    //       ? formattedInput.player1Entry.validDocuments.map((doc) => ({
    //         documentURL: doc.documentURL,
    //         documentType: doc.documentType,
    //         dateUploaded: doc.dateUploaded || new Date(),
    //       }))
    //       : []

    //     const player2Documents: IValidDocument[] = formattedInput.player2Entry
    //       ?.validDocuments
    //       ? formattedInput.player2Entry.validDocuments.map((doc) => ({
    //         documentURL: doc.documentURL,
    //         documentType: doc.documentType,
    //         dateUploaded: doc.dateUploaded || new Date(),
    //       }))
    //       : []

    //     let connectedPlayer1Id = formattedInput.connectedPlayer1
    //     let connectedPlayer2Id = formattedInput.connectedPlayer2
    //     let shouldHaveAssignedStatus = false
    //     const newlyCreatedPlayers: Types.ObjectId[] = []

    //     if (formattedInput.isPlayer1New) {
    //       const newPlayer1 = await Player.create({
    //         firstName: formattedInput.player1Entry.firstName,
    //         middleName: formattedInput.player1Entry.middleName || "",
    //         lastName: formattedInput.player1Entry.lastName,
    //         suffix: formattedInput.player1Entry.suffix || "",
    //         gender: formattedInput.player1Entry.gender,
    //         birthDate: formattedInput.player1Entry.birthDate,
    //         email: formattedInput.player1Entry.email,
    //         phoneNumber: formattedInput.player1Entry.phoneNumber,
    //         jerseySize: hasFreeJersey ? formattedInput.player1Entry.jerseySize : undefined,
    //         validDocuments: player1Documents,
    //       })
    //       connectedPlayer1Id = newPlayer1._id
    //       newlyCreatedPlayers.push(newPlayer1._id)
    //       shouldHaveAssignedStatus = true
    //     } else if (formattedInput.connectedPlayer1) {
    //       if (formattedInput.migratePlayer1Data) {
    //         const updateData: any = {}

    //         Object.entries(formattedInput.migratePlayer1Data).forEach(
    //           ([key, value]) => {
    //             if (value && key in formattedInput.player1Entry) {
    //               updateData[key] =
    //                 formattedInput.player1Entry[
    //                 key as keyof typeof formattedInput.player1Entry
    //                 ]
    //             }
    //           },
    //         )

    //         if (
    //           player1Documents.length > 0 &&
    //           formattedInput.migratePlayer1Data.validDocuments
    //         ) {
    //           const player1 = await Player.findById(
    //             formattedInput.connectedPlayer1,
    //           )
    //           if (player1) {
    //             const existingDocumentURLs = new Set(
    //               player1.validDocuments.map((doc) => doc.documentURL),
    //             )
    //             const newDocuments = player1Documents.filter(
    //               (doc) => !existingDocumentURLs.has(doc.documentURL),
    //             )

    //             if (newDocuments.length > 0) {
    //               updateData.$push = { validDocuments: { $each: newDocuments } }
    //             }
    //           }
    //         }

    //         if (Object.keys(updateData).length > 0) {
    //           await Player.findByIdAndUpdate(
    //             formattedInput.connectedPlayer1,
    //             updateData,
    //           )
    //         }
    //       }
    //       shouldHaveAssignedStatus = true
    //     }

    //     if (formattedInput.player2Entry) {
    //       if (formattedInput.isPlayer2New) {
    //         const newPlayer2 = await Player.create({
    //           firstName: formattedInput.player2Entry.firstName,
    //           middleName: formattedInput.player2Entry.middleName || "",
    //           lastName: formattedInput.player2Entry.lastName,
    //           suffix: formattedInput.player2Entry.suffix || "",
    //           gender: formattedInput.player2Entry.gender,
    //           birthDate: formattedInput.player2Entry.birthDate,
    //           email: formattedInput.player2Entry.email,
    //           phoneNumber: formattedInput.player2Entry.phoneNumber,
    //           jerseySize: hasFreeJersey ? formattedInput.player2Entry.jerseySize : undefined,
    //           validDocuments: player2Documents,
    //         })
    //         connectedPlayer2Id = newPlayer2._id
    //         newlyCreatedPlayers.push(newPlayer2._id)
    //         shouldHaveAssignedStatus = true
    //       } else if (formattedInput.connectedPlayer2) {
    //         if (formattedInput.migratePlayer2Data) {
    //           const updateData: any = {}

    //           Object.entries(formattedInput.migratePlayer2Data).forEach(
    //             ([key, value]) => {
    //               if (
    //                 value &&
    //                 formattedInput.player2Entry &&
    //                 key in formattedInput.player2Entry
    //               ) {
    //                 updateData[key] =
    //                   formattedInput.player2Entry[
    //                   key as keyof typeof formattedInput.player2Entry
    //                   ]
    //               }
    //             },
    //           )

    //           if (
    //             player2Documents.length > 0 &&
    //             formattedInput.migratePlayer2Data.validDocuments
    //           ) {
    //             const player2 = await Player.findById(
    //               formattedInput.connectedPlayer2,
    //             )
    //             if (player2) {
    //               const existingDocumentURLs = new Set(
    //                 player2.validDocuments.map((doc) => doc.documentURL),
    //               )
    //               const newDocuments = player2Documents.filter(
    //                 (doc) => !existingDocumentURLs.has(doc.documentURL),
    //               )

    //               if (newDocuments.length > 0) {
    //                 updateData.$push = {
    //                   validDocuments: { $each: newDocuments },
    //                 }
    //               }
    //             }
    //           }

    //           if (Object.keys(updateData).length > 0) {
    //             await Player.findByIdAndUpdate(
    //               formattedInput.connectedPlayer2,
    //               updateData,
    //             )
    //           }
    //         }
    //         shouldHaveAssignedStatus = true
    //       }
    //     }

    //     const pricePerPlayer =
    //       formattedInput.isEarlyBird && event.earlyBirdPricePerPlayer
    //         ? event.earlyBirdPricePerPlayer
    //         : event.pricePerPlayer

    //     const pendingAmount =
    //       event.type === "DOUBLES" ? 2 * pricePerPlayer : pricePerPlayer

    //     const entryData: any = {
    //       ...formattedInput,
    //       connectedPlayer1: connectedPlayer1Id,
    //       connectedPlayer2: connectedPlayer2Id,
    //       isEarlyBird: formattedInput.isEarlyBird,
    //       player1Entry: {
    //         ...formattedInput.player1Entry,
    //         validDocuments: player1Documents,
    //       },
    //       ...(formattedInput.player2Entry && {
    //         player2Entry: {
    //           ...formattedInput.player2Entry,
    //           validDocuments: player2Documents,
    //         },
    //       }),
    //       statuses: [
    //         {
    //           status: "PENDING",
    //           date: new Date(),
    //           by: null,
    //         },
    //         ...(shouldHaveAssignedStatus
    //           ? [
    //             {
    //               status: "ASSIGNED",
    //               date: new Date(),
    //               by: ctx.user,
    //             },
    //             {
    //               status: "LEVEL_PENDING",
    //               date: new Date(),
    //               by: ctx.user,
    //             },
    //           ]
    //           : []),
    //       ],
    //       transactions: [
    //         {
    //           transactionId: null,
    //           transactionType: TransactionType.INITIAL_FEE,
    //           pendingAmount: pendingAmount,
    //           amountChanged: 0,
    //           transactionDate: new Date(),
    //         },
    //       ],
    //     }

    //     delete entryData.migratePlayer1Data
    //     delete entryData.migratePlayer2Data
    //     delete entryData.isPlayer1New
    //     delete entryData.isPlayer2New

    //     const entry = await Entry.create(entryData)

    //     if (!entry) {
    //       throw new GraphQLError("Failed to create entry", {
    //         extensions: { code: "INTERNAL_SERVER_ERROR" },
    //       })
    //     }

    //     const createdJerseys: any[] = []

    //     if (hasFreeJersey) {
    //       if (connectedPlayer1Id && formattedInput.player1Entry?.jerseySize) {
    //         if (newlyCreatedPlayers.includes(connectedPlayer1Id as Types.ObjectId)) {
    //           try {
    //             const existingJersey = await jerseyModel.findOne({
    //               player: connectedPlayer1Id,
    //               tournament: tournament._id,
    //             })

    //             if (!existingJersey) {
    //               const jerseyData: any = {
    //                 size: formattedInput.player1Entry.jerseySize,
    //                 player: connectedPlayer1Id,
    //                 tournament: tournament._id,
    //                 statuses: [
    //                   {
    //                     status: JerseyStatus.PENDING,
    //                     dateUpdated: new Date(),
    //                   },
    //                 ],
    //               }

    //               const jersey = await jerseyModel.create(jerseyData)

    //               const populatedJersey = await jerseyModel
    //                 .findById(jersey._id)
    //                 .populate<{ player: any; tournament: any }>("player")
    //                 .populate<{ player: any; tournament: any }>("tournament")

    //               if (populatedJersey) {
    //                 createdJerseys.push(populatedJersey)

    //                 pubsub.publish("JERSEY_CHANGED", {
    //                   jerseyChanged: {
    //                     type: "CREATE",
    //                     jersey: {
    //                       ...populatedJersey.toObject(),
    //                       playerName:
    //                         `${populatedJersey.player.firstName} ${populatedJersey.player.lastName}`.trim(),
    //                       tournamentName: populatedJersey.tournament.name,
    //                       currentStatus: JerseyStatus.PENDING,
    //                     },
    //                   },
    //                 })
    //               }
    //             }
    //           } catch (jerseyError) {
    //             console.error("Failed to create jersey for player1:", jerseyError)
    //           }
    //         }
    //       }

    //       if (connectedPlayer2Id && formattedInput.player2Entry?.jerseySize) {
    //         if (newlyCreatedPlayers.includes(connectedPlayer2Id as Types.ObjectId)) {
    //           try {
    //             const existingJersey = await jerseyModel.findOne({
    //               player: connectedPlayer2Id,
    //               tournament: tournament._id,
    //             })

    //             if (!existingJersey) {
    //               const jerseyData: any = {
    //                 size: formattedInput.player2Entry.jerseySize,
    //                 player: connectedPlayer2Id,
    //                 tournament: tournament._id,
    //                 statuses: [
    //                   {
    //                     status: JerseyStatus.PENDING,
    //                     dateUpdated: new Date(),
    //                   },
    //                 ],
    //               }

    //               const jersey = await jerseyModel.create(jerseyData)

    //               const populatedJersey = await jerseyModel
    //                 .findById(jersey._id)
    //                 .populate<{ player: any; tournament: any }>("player")
    //                 .populate<{ player: any; tournament: any }>("tournament")

    //               if (populatedJersey) {
    //                 createdJerseys.push(populatedJersey)

    //                 pubsub.publish("JERSEY_CHANGED", {
    //                   jerseyChanged: {
    //                     type: "CREATE",
    //                     jersey: {
    //                       ...populatedJersey.toObject(),
    //                       playerName:
    //                         `${populatedJersey.player.firstName} ${populatedJersey.player.lastName}`.trim(),
    //                       tournamentName: populatedJersey.tournament.name,
    //                       currentStatus: JerseyStatus.PENDING,
    //                     },
    //                   },
    //                 })
    //               }
    //             }
    //           } catch (jerseyError) {
    //             console.error("Failed to create jersey for player2:", jerseyError)
    //           }
    //         }
    //       }

    //       if (createdJerseys.length > 0) {
    //         for (const jersey of createdJerseys) {
    //           try {
    //             const typedJersey = jersey as any
    //             const player = typedJersey.player
    //             const tournament = typedJersey.tournament

    //             let playerEntryData: IPlayerEntry | null | undefined = null

    //             const playerIdStr = player._id.toString()
    //             if (
    //               connectedPlayer1Id &&
    //               playerIdStr === (connectedPlayer1Id as Types.ObjectId).toString()
    //             ) {
    //               playerEntryData = formattedInput.player1Entry
    //             } else if (
    //               connectedPlayer2Id &&
    //               playerIdStr === (connectedPlayer2Id as Types.ObjectId).toString()
    //             ) {
    //               playerEntryData = formattedInput.player2Entry
    //             }

    //             await transporter.sendMail({
    //               from: `"${tournament?.name || "Tournament"}" <${process.env.SMTP_USER}>`,
    //               to: player.email,
    //               replyTo: process.env.REPLY_TO,
    //               cc: process.env.CC,
    //               subject: `${tournament?.name} | Jersey Order Created`,
    //               html: await render(
    //                 createElement(JerseyEmail, {
    //                   jersey: typedJersey,
    //                   player: player,
    //                   tournament: tournament,
    //                   entry: {
    //                     ...entry.toObject(),
    //                     playerEntry: playerEntryData,
    //                   },
    //                 }),
    //               ),
    //             })
    //           } catch (emailError) {
    //             console.error("Failed to send jersey email:", emailError)
    //           }
    //         }
    //       }
    //     }

    //     try {
    //       const Log = logsModel

    //       const player1Name = `${formattedInput.player1Entry.firstName} ${formattedInput.player1Entry.lastName}`
    //       const player2Name = formattedInput.player2Entry
    //         ? `${formattedInput.player2Entry.firstName} ${formattedInput.player2Entry.lastName}`
    //         : null

    //       const eventTypeDisplay =
    //         event.type === "SINGLES" ? "Singles" : "Doubles"

    //       await Log.create({
    //         user: ctx.user._id,
    //         action: `Created ${eventTypeDisplay} entry ${entry.entryNumber} for ${tournament.name} - ${event.name}`,
    //         metadata: {
    //           entryNumber: entry.entryNumber,
    //           tournamentName: tournament.name,
    //           eventName: event.name,
    //           eventType: event.type,
    //           player1: player1Name,
    //           player2: player2Name,
    //           isEarlyBird: formattedInput.isEarlyBird,
    //           amount: pendingAmount,
    //           jerseysCreated:
    //             createdJerseys.length > 0
    //               ? createdJerseys.map((j) => ({
    //                 playerName: `${j.player.firstName} ${j.player.lastName}`,
    //                 size: j.size,
    //               }))
    //               : [],
    //           createdBy: {
    //             userId: ctx.user._id,
    //             email: ctx.user.email,
    //             name: ctx.user.name,
    //           },
    //         },
    //       })
    //     } catch (logError) {
    //       console.error("Failed to create log entry:", logError)
    //     }

    //     if (createdJerseys.length > 0) {
    //       try {
    //         const Log = logsModel
    //         const player1Name = `${formattedInput.player1Entry.firstName} ${formattedInput.player1Entry.lastName}`
    //         const player2Name = formattedInput.player2Entry
    //           ? `${formattedInput.player2Entry.firstName} ${formattedInput.player2Entry.lastName}`
    //           : null

    //         await Log.create({
    //           user: ctx.user._id,
    //           action: `Created ${createdJerseys.length} jersey(s) during entry creation for ${entry.entryNumber}`,
    //           metadata: {
    //             entryNumber: entry.entryNumber,
    //             tournamentName: tournament.name,
    //             player1: player1Name,
    //             player2: player2Name,
    //             jerseysCreated: createdJerseys.map((j) => ({
    //               playerName: `${j.player.firstName} ${j.player.lastName}`,
    //               size: j.size,
    //             })),
    //             createdBy: {
    //               userId: ctx.user._id,
    //               email: ctx.user.email,
    //               name: ctx.user.name,
    //             },
    //           },
    //         })
    //       } catch (logError) {
    //         console.error("Failed to create jersey log entry:", logError)
    //       }
    //     }

    //     try {
    //       await transporter.sendMail({
    //         from: `"${tournament.name}" <${process.env.SMTP_USER}>`,
    //         to: [entry.player1Entry.email, entry.player2Entry?.email]
    //           .filter(Boolean)
    //           .join(", "),
    //         replyTo: process.env.REPLY_TO,
    //         cc: process.env.CC,
    //         subject: `${tournament.name} | Registration Under Review`,
    //         html: await render(
    //           createElement(RegistrationConfirmationEmail, {
    //             entry,
    //             event,
    //             tournament,
    //           }),
    //         ),
    //       })
    //     } catch (emailError) {
    //       console.error("Failed to send email:", emailError)
    //     }

    //     const populatedEntry = await Entry.findById(entry._id)
    //       .populate({
    //         path: "event",
    //         populate: { path: "tournament" },
    //       })
    //       .lean()

    //     const currentStatus = shouldHaveAssignedStatus
    //       ? EntryStatus.LEVEL_PENDING
    //       : EntryStatus.PENDING

    //     pubsub.publish(SUB_TRIGGER, {
    //       entryChanged: {
    //         type: "CREATE",
    //         entry: {
    //           _id: entry._id,
    //           dateUpdated: new Date(),
    //           entryNumber: entry.entryNumber,
    //           entryKey: entry.entryKey,
    //           playerList: {
    //             player1Name:
    //               entry.player1Entry.firstName +
    //               " " +
    //               entry.player1Entry.lastName,
    //             player2Name: entry.player2Entry
    //               ? entry.player2Entry.firstName +
    //               " " +
    //               entry.player2Entry.lastName
    //               : null,
    //           },
    //           eventName: event.name,
    //           tournamentName: tournament.name,
    //           club: entry.club,
    //           isInSoftware: entry.isInSoftware,
    //           isEarlyBird: entry.isEarlyBird,
    //           currentStatus,
    //         },
    //       },
    //     })

    //     return {
    //       ok: true,
    //       message: `Entry created successfully${createdJerseys.length > 0 ? ` with ${createdJerseys.length} jersey(s) created` : ""}`,
    //     }
    //   } catch (error) {
    //     console.error("Create entry error:", error)
    //     throw error
    //   }
    // }),

    createEntry: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
      }),
      validateInput(CreateEntrySchema),
    )(async (_: any, args: { input: IEntryInput }, ctx: IContext) => {
      try {
        const event = await Event.findById(args.input.event);
        if (!event) {
          throw new GraphQLError("Event not found", {
            extensions: { code: "NOT_FOUND" },
          });
        }

        const tournament = await Tournament.findById(event.tournament!);
        if (!tournament) {
          throw new GraphQLError("Tournament not found", {
            extensions: { code: "NOT_FOUND" },
          });
        }

        const hasFreeJersey = tournament.settings?.hasFreeJersey || false;

        const formattedInput = {
          ...args.input,
          player1Entry: {
            ...args.input.player1Entry,
            phoneNumber: args.input.player1Entry.phoneNumber
              ? args.input.player1Entry.phoneNumber.startsWith("0")
                ? args.input.player1Entry.phoneNumber
                : `0${args.input.player1Entry.phoneNumber}`
              : args.input.player1Entry.phoneNumber,
          },
          ...(args.input.player2Entry && {
            player2Entry: {
              ...args.input.player2Entry,
              phoneNumber: args.input.player2Entry.phoneNumber
                ? args.input.player2Entry.phoneNumber.startsWith("0")
                  ? args.input.player2Entry.phoneNumber
                  : `0${args.input.player2Entry.phoneNumber}`
                : args.input.player2Entry.phoneNumber,
            },
          }),
        };

        const player1Documents: IValidDocument[] = formattedInput.player1Entry
          .validDocuments
          ? formattedInput.player1Entry.validDocuments.map((doc) => ({
              documentURL: doc.documentURL,
              documentType: doc.documentType,
              dateUploaded: doc.dateUploaded || new Date(),
            }))
          : [];

        const player2Documents: IValidDocument[] = formattedInput.player2Entry
          ?.validDocuments
          ? formattedInput.player2Entry.validDocuments.map((doc) => ({
              documentURL: doc.documentURL,
              documentType: doc.documentType,
              dateUploaded: doc.dateUploaded || new Date(),
            }))
          : [];

        let connectedPlayer1Id = formattedInput.connectedPlayer1;
        let connectedPlayer2Id = formattedInput.connectedPlayer2;
        let shouldHaveAssignedStatus = false;
        const newlyCreatedPlayers: Types.ObjectId[] = [];

        if (formattedInput.isPlayer1New) {
          const newPlayer1 = await Player.create({
            firstName: formattedInput.player1Entry.firstName,
            middleName: formattedInput.player1Entry.middleName || "",
            lastName: formattedInput.player1Entry.lastName,
            suffix: formattedInput.player1Entry.suffix || "",
            gender: formattedInput.player1Entry.gender,
            birthDate: formattedInput.player1Entry.birthDate,
            email: formattedInput.player1Entry.email,
            phoneNumber: formattedInput.player1Entry.phoneNumber,
            // Removed jerseySize since we don't auto-create jerseys for new players
            validDocuments: player1Documents,
          });
          connectedPlayer1Id = newPlayer1._id;
          newlyCreatedPlayers.push(newPlayer1._id);
          shouldHaveAssignedStatus = true;
        } else if (formattedInput.connectedPlayer1) {
          if (formattedInput.migratePlayer1Data) {
            const updateData: any = {};

            Object.entries(formattedInput.migratePlayer1Data).forEach(
              ([key, value]) => {
                if (value && key in formattedInput.player1Entry) {
                  updateData[key] =
                    formattedInput.player1Entry[
                      key as keyof typeof formattedInput.player1Entry
                    ];
                }
              },
            );

            if (
              player1Documents.length > 0 &&
              formattedInput.migratePlayer1Data.validDocuments
            ) {
              const player1 = await Player.findById(
                formattedInput.connectedPlayer1,
              );
              if (player1) {
                const existingDocumentURLs = new Set(
                  player1.validDocuments.map((doc) => doc.documentURL),
                );
                const newDocuments = player1Documents.filter(
                  (doc) => !existingDocumentURLs.has(doc.documentURL),
                );

                if (newDocuments.length > 0) {
                  updateData.$push = {
                    validDocuments: { $each: newDocuments },
                  };
                }
              }
            }

            if (Object.keys(updateData).length > 0) {
              await Player.findByIdAndUpdate(
                formattedInput.connectedPlayer1,
                updateData,
              );
            }
          }
          shouldHaveAssignedStatus = true;
        }

        if (formattedInput.player2Entry) {
          if (formattedInput.isPlayer2New) {
            const newPlayer2 = await Player.create({
              firstName: formattedInput.player2Entry.firstName,
              middleName: formattedInput.player2Entry.middleName || "",
              lastName: formattedInput.player2Entry.lastName,
              suffix: formattedInput.player2Entry.suffix || "",
              gender: formattedInput.player2Entry.gender,
              birthDate: formattedInput.player2Entry.birthDate,
              email: formattedInput.player2Entry.email,
              phoneNumber: formattedInput.player2Entry.phoneNumber,
              // Removed jerseySize since we don't auto-create jerseys for new players
              validDocuments: player2Documents,
            });
            connectedPlayer2Id = newPlayer2._id;
            newlyCreatedPlayers.push(newPlayer2._id);
            shouldHaveAssignedStatus = true;
          } else if (formattedInput.connectedPlayer2) {
            if (formattedInput.migratePlayer2Data) {
              const updateData: any = {};

              Object.entries(formattedInput.migratePlayer2Data).forEach(
                ([key, value]) => {
                  if (
                    value &&
                    formattedInput.player2Entry &&
                    key in formattedInput.player2Entry
                  ) {
                    updateData[key] =
                      formattedInput.player2Entry[
                        key as keyof typeof formattedInput.player2Entry
                      ];
                  }
                },
              );

              if (
                player2Documents.length > 0 &&
                formattedInput.migratePlayer2Data.validDocuments
              ) {
                const player2 = await Player.findById(
                  formattedInput.connectedPlayer2,
                );
                if (player2) {
                  const existingDocumentURLs = new Set(
                    player2.validDocuments.map((doc) => doc.documentURL),
                  );
                  const newDocuments = player2Documents.filter(
                    (doc) => !existingDocumentURLs.has(doc.documentURL),
                  );

                  if (newDocuments.length > 0) {
                    updateData.$push = {
                      validDocuments: { $each: newDocuments },
                    };
                  }
                }
              }

              if (Object.keys(updateData).length > 0) {
                await Player.findByIdAndUpdate(
                  formattedInput.connectedPlayer2,
                  updateData,
                );
              }
            }
            shouldHaveAssignedStatus = true;
          }
        }

        const pricePerPlayer =
          formattedInput.isEarlyBird && event.earlyBirdPricePerPlayer
            ? event.earlyBirdPricePerPlayer
            : event.pricePerPlayer;

        const pendingAmount =
          event.type === "DOUBLES" ? 2 * pricePerPlayer : pricePerPlayer;

        const entryData: any = {
          ...formattedInput,
          connectedPlayer1: connectedPlayer1Id,
          connectedPlayer2: connectedPlayer2Id,
          isEarlyBird: formattedInput.isEarlyBird,
          player1Entry: {
            ...formattedInput.player1Entry,
            validDocuments: player1Documents,
          },
          ...(formattedInput.player2Entry && {
            player2Entry: {
              ...formattedInput.player2Entry,
              validDocuments: player2Documents,
            },
          }),
          statuses: [
            {
              status: "PENDING",
              date: new Date(),
              by: null,
            },
            ...(shouldHaveAssignedStatus
              ? [
                  {
                    status: "ASSIGNED",
                    date: new Date(),
                    by: ctx.user,
                  },
                  {
                    status: "LEVEL_PENDING",
                    date: new Date(),
                    by: ctx.user,
                  },
                ]
              : []),
          ],
          transactions: [
            {
              transactionId: null,
              transactionType: TransactionType.INITIAL_FEE,
              pendingAmount: pendingAmount,
              amountChanged: 0,
              transactionDate: new Date(),
            },
          ],
        };

        delete entryData.migratePlayer1Data;
        delete entryData.migratePlayer2Data;
        delete entryData.isPlayer1New;
        delete entryData.isPlayer2New;

        const entry = await Entry.create(entryData);

        if (!entry) {
          throw new GraphQLError("Failed to create entry", {
            extensions: { code: "INTERNAL_SERVER_ERROR" },
          });
        }

        // Auto jersey creation has been completely removed for new players
        // Jerseys will only be created when payment is verified (in verifyPayment function)

        try {
          const Log = logsModel;

          const player1Name = `${formattedInput.player1Entry.firstName} ${formattedInput.player1Entry.lastName}`;
          const player2Name = formattedInput.player2Entry
            ? `${formattedInput.player2Entry.firstName} ${formattedInput.player2Entry.lastName}`
            : null;

          const eventTypeDisplay =
            event.type === "SINGLES" ? "Singles" : "Doubles";

          await Log.create({
            user: ctx.user._id,
            action: `Created ${eventTypeDisplay} entry ${entry.entryNumber} for ${tournament.name} - ${event.name}`,
            metadata: {
              entryNumber: entry.entryNumber,
              tournamentName: tournament.name,
              eventName: event.name,
              eventType: event.type,
              player1: player1Name,
              player2: player2Name,
              isEarlyBird: formattedInput.isEarlyBird,
              amount: pendingAmount,
              // Removed jerseysCreated from metadata since no jerseys are created at entry
              createdBy: {
                userId: ctx.user._id,
                email: ctx.user.email,
                name: ctx.user.name,
              },
            },
          });
        } catch (logError) {
          console.error("Failed to create log entry:", logError);
        }

        try {
          await transporter.sendMail({
            from: `"${tournament.name}" <${process.env.SMTP_USER}>`,
            to: [entry.player1Entry.email, entry.player2Entry?.email]
              .filter(Boolean)
              .join(", "),
            replyTo: process.env.REPLY_TO,
            cc: process.env.CC,
            subject: `${tournament.name} | Registration Under Review`,
            html: await render(
              createElement(RegistrationConfirmationEmail, {
                entry,
                event,
                tournament,
              }),
            ),
          });
        } catch (emailError) {
          console.error("Failed to send email:", emailError);
        }

        const populatedEntry = await Entry.findById(entry._id)
          .populate({
            path: "event",
            populate: { path: "tournament" },
          })
          .lean();

        const currentStatus = shouldHaveAssignedStatus
          ? EntryStatus.LEVEL_PENDING
          : EntryStatus.PENDING;

        pubsub.publish(SUB_TRIGGER, {
          entryChanged: {
            type: "CREATE",
            entry: {
              _id: entry._id,
              dateUpdated: new Date(),
              entryNumber: entry.entryNumber,
              entryKey: entry.entryKey,
              playerList: {
                player1Name:
                  entry.player1Entry.firstName +
                  " " +
                  entry.player1Entry.lastName,
                player2Name: entry.player2Entry
                  ? entry.player2Entry.firstName +
                    " " +
                    entry.player2Entry.lastName
                  : null,
              },
              eventName: event.name,
              tournamentName: tournament.name,
              club: entry.club,
              isInSoftware: entry.isInSoftware,
              isEarlyBird: entry.isEarlyBird,
              currentStatus,
            },
          },
        });

        return {
          ok: true,
          message: `Entry created successfully`,
        };
      } catch (error) {
        console.error("Create entry error:", error);
        throw error;
      }
    }),

    updateEntry: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
      }),
      validateInput(UpdateEntrySchema),
    )(async (_: any, args: { input: IEntryInput }, ctx: IContext) => {
      try {
        const event = await Event.findById(args.input.event);
        if (!event)
          throw new GraphQLError("Event not found", {
            extensions: { code: "NOT_FOUND" },
          });

        const checkEntry = await Entry.findById(args.input._id);
        if (!checkEntry)
          throw new GraphQLError("Entry not found", {
            extensions: { code: "NOT_FOUND" },
          });

        const tournament = await Tournament.findById(event.tournament);

        const formattedInput = {
          ...args.input,
          player1Entry: {
            ...args.input.player1Entry,
            phoneNumber: args.input.player1Entry.phoneNumber
              ? args.input.player1Entry.phoneNumber.startsWith("0")
                ? args.input.player1Entry.phoneNumber
                : `0${args.input.player1Entry.phoneNumber}`
              : args.input.player1Entry.phoneNumber,
          },
          ...(args.input.player2Entry && {
            player2Entry: {
              ...args.input.player2Entry,
              phoneNumber: args.input.player2Entry.phoneNumber
                ? args.input.player2Entry.phoneNumber.startsWith("0")
                  ? args.input.player2Entry.phoneNumber
                  : `0${args.input.player2Entry.phoneNumber}`
                : args.input.player2Entry.phoneNumber,
            },
          }),
        };

        const entry = await Entry.findByIdAndUpdate(
          args.input._id,
          formattedInput,
          {
            new: true,
            populate: {
              path: "event",
              populate: { path: "tournament" },
            },
          },
        );

        if (!entry)
          throw new GraphQLError("Entry not found", {
            extensions: { code: "NOT_FOUND" },
          });

        try {
          const Log = logsModel;

          const player1Name = `${entry.player1Entry.firstName} ${entry.player1Entry.lastName}`;
          const player2Name = entry.player2Entry
            ? `${entry.player2Entry.firstName} ${entry.player2Entry.lastName}`
            : null;

          const eventTypeDisplay =
            event.type === "SINGLES" ? "Singles" : "Doubles";
          const players = player2Name
            ? `${player1Name} & ${player2Name}`
            : player1Name;

          const changedFields: string[] = [];
          const oldEntry = checkEntry.toObject();
          const newEntry = entry.toObject();

          const fieldsToCheck = [
            "club",
            "isInSoftware",
            "isEarlyBird",
            "notes",
            "remarks",
            "player1Entry.firstName",
            "player1Entry.lastName",
            "player1Entry.email",
            "player1Entry.phoneNumber",
            "player2Entry.firstName",
            "player2Entry.lastName",
            "player2Entry.email",
            "player2Entry.phoneNumber",
          ];

          fieldsToCheck.forEach((field) => {
            const oldValue = getNestedValue(oldEntry, field);
            const newValue = getNestedValue(newEntry, field);

            const oldValueStr =
              oldValue !== undefined ? String(oldValue) : "undefined";
            const newValueStr =
              newValue !== undefined ? String(newValue) : "undefined";

            if (oldValueStr !== newValueStr) {
              changedFields.push(
                `${field}: "${oldValueStr}" → "${newValueStr}"`,
              );
            }
          });

          await Log.create({
            user: ctx.user._id,
            action: `Updated ${eventTypeDisplay} entry ${entry.entryNumber} (${players}) for ${tournament?.name || "Unknown Tournament"} - ${event.name}`,
            metadata: {
              entryNumber: entry.entryNumber,
              tournamentName: tournament?.name || "Unknown Tournament",
              eventName: event.name,
              eventType: event.type,
              player1: player1Name,
              player2: player2Name,
              changedFields:
                changedFields.length > 0
                  ? changedFields
                  : ["General information updated"],
              updatedBy: {
                userId: ctx.user._id,
                email: ctx.user.email,
                name: ctx.user.name,
              },
            },
          });
        } catch (logError) {
          console.error("Failed to create log entry:", logError);
        }

        pubsub.publish(SUB_TRIGGER, {
          entryChanged: {
            type: "UPDATE",
            entry: {
              _id: entry._id,
              dateUpdated: new Date(),
              entryNumber: entry.entryNumber,
              entryKey: entry.entryKey,
              playerList: {
                player1Name:
                  entry.player1Entry.firstName +
                  " " +
                  entry.player1Entry.lastName,
                player2Name: entry.player2Entry
                  ? entry.player2Entry.firstName +
                    " " +
                    entry.player2Entry.lastName
                  : null,
              },
              eventName: (entry.event as any).name,
              tournamentName: (entry.event.tournament as any).name,
              club: entry.club,
              isInSoftware: entry.isInSoftware,
              isEarlyBird: entry.isEarlyBird,
              currentStatus:
                entry?.statuses[entry?.statuses?.length - 1]?.status ||
                "PENDING",
            },
          },
        });

        return {
          ok: true,
          message: "Entry updated successfully",
        };
      } catch (error) {
        throw error;
      }
    }),

    // March 26
    // assignPlayers: compose(
    //   validateAuth({
    //     allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
    //   }),
    //   validateInput(AssignPlayersSchema),
    // )(async (_: any, args: { input: IAssignPlayersInput }, ctx: IContext) => {
    //   try {
    //     const existingEntry = await Entry.findById(args.input.entry)
    //       .populate("connectedPlayer1 connectedPlayer2")
    //       .populate({
    //         path: "event",
    //         populate: { path: "tournament" },
    //       })
    //       .lean()

    //     if (!existingEntry)
    //       throw new GraphQLError("Entry not found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })

    //     const tournament = existingEntry.event?.tournament
    //     if (!tournament) {
    //       throw new GraphQLError("Tournament not found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })
    //     }

    //     let player1Documents: IValidDocument[] = []
    //     if (existingEntry.player1Entry?.validDocuments) {
    //       player1Documents = existingEntry.player1Entry.validDocuments.map(
    //         (doc) => ({
    //           documentURL: doc.documentURL,
    //           documentType: doc.documentType,
    //           dateUploaded: doc.dateUploaded || new Date(),
    //         }),
    //       )
    //     }

    //     let player2Documents: IValidDocument[] = []
    //     if (existingEntry.player2Entry?.validDocuments) {
    //       player2Documents = existingEntry.player2Entry.validDocuments.map(
    //         (doc) => ({
    //           documentURL: doc.documentURL,
    //           documentType: doc.documentType,
    //           dateUploaded: doc.dateUploaded || new Date(),
    //         }),
    //       )
    //     }

    //     let newlyCreatedPlayer1Id: Types.ObjectId | null = null
    //     let newlyCreatedPlayer2Id: Types.ObjectId | null = null

    //     const updateData: any = {
    //       ...existingEntry,
    //       ...(args.input.isPlayer1New
    //         ? await (async () => {
    //           if (!existingEntry.player1Entry) {
    //             throw new GraphQLError("Player 1 entry data not found", {
    //               extensions: { code: "BAD_USER_INPUT" },
    //             })
    //           }
    //           const { player1Entry } = existingEntry
    //           const newPlayer1 = await Player.create({
    //             firstName: player1Entry.firstName,
    //             middleName: player1Entry.middleName || "",
    //             lastName: player1Entry.lastName,
    //             suffix: player1Entry.suffix || "",
    //             gender: player1Entry.gender,
    //             birthDate: player1Entry.birthDate,
    //             email: player1Entry.email,
    //             phoneNumber: player1Entry.phoneNumber,
    //             jerseySize: player1Entry.jerseySize,
    //             validDocuments: player1Documents,
    //           })
    //           newlyCreatedPlayer1Id = newPlayer1._id
    //           return { connectedPlayer1: newPlayer1._id }
    //         })()
    //         : await (async () => {
    //           if (!existingEntry.player1Entry) {
    //             throw new GraphQLError("Player 1 entry data not found", {
    //               extensions: { code: "BAD_USER_INPUT" },
    //             })
    //           }
    //           const { connectedPlayer1, migratePlayer1Data } = args.input
    //           if (connectedPlayer1) {
    //             const player1 = await Player.findById(connectedPlayer1)
    //             if (!player1)
    //               throw new GraphQLError("Player 1 not found", {
    //                 extensions: { code: "NOT_FOUND" },
    //               })

    //             const migrationPlayer1Data: any = {}
    //             if (migratePlayer1Data) {
    //               Object.entries(migratePlayer1Data).forEach(
    //                 ([key, value]) => {
    //                   if (value) {
    //                     migrationPlayer1Data[key] =
    //                       existingEntry.player1Entry[
    //                       key as keyof typeof existingEntry.player1Entry
    //                       ]
    //                   }
    //                 },
    //               )

    //               if (
    //                 migratePlayer1Data.validDocuments &&
    //                 player1Documents.length > 0
    //               ) {
    //                 migrationPlayer1Data.validDocuments = player1Documents
    //               } else if (player1Documents.length > 0) {
    //                 const existingDocumentURLs = new Set(
    //                   player1.validDocuments.map((doc) => doc.documentURL),
    //                 )
    //                 const newDocuments = player1Documents.filter(
    //                   (doc) => !existingDocumentURLs.has(doc.documentURL),
    //                 )

    //                 if (newDocuments.length > 0) {
    //                   migrationPlayer1Data.$push = {
    //                     validDocuments: { $each: newDocuments },
    //                   }
    //                 }
    //               }
    //             }

    //             await Player.findByIdAndUpdate(
    //               player1._id,
    //               migrationPlayer1Data,
    //               { new: true },
    //             )

    //             return {
    //               connectedPlayer1: player1._id,
    //             }
    //           }
    //           return {}
    //         })()),
    //       ...(args.input.isPlayer2New
    //         ? await (async () => {
    //           if (!existingEntry.player2Entry) {
    //             throw new GraphQLError("Player 2 entry data not found", {
    //               extensions: { code: "BAD_USER_INPUT" },
    //             })
    //           }
    //           const { player2Entry } = existingEntry
    //           const newPlayer2 = await Player.create({
    //             firstName: player2Entry.firstName,
    //             middleName: player2Entry.middleName || "",
    //             lastName: player2Entry.lastName,
    //             suffix: player2Entry.suffix || "",
    //             gender: player2Entry.gender,
    //             birthDate: player2Entry.birthDate,
    //             email: player2Entry.email,
    //             phoneNumber: player2Entry.phoneNumber,
    //             jerseySize: player2Entry.jerseySize,
    //             validDocuments: player2Documents,
    //           })
    //           newlyCreatedPlayer2Id = newPlayer2._id
    //           return { connectedPlayer2: newPlayer2._id }
    //         })()
    //         : await (async () => {
    //           const { connectedPlayer2, migratePlayer2Data } = args.input
    //           if (connectedPlayer2 && existingEntry?.player2Entry) {
    //             const player2 = await Player.findById(connectedPlayer2)
    //             if (!player2)
    //               throw new GraphQLError("Player 2 not found", {
    //                 extensions: { code: "NOT_FOUND" },
    //               })

    //             const migrationPlayer2Data: any = {}
    //             if (migratePlayer2Data) {
    //               Object.entries(migratePlayer2Data).forEach(
    //                 ([key, value]) => {
    //                   if (value && existingEntry.player2Entry) {
    //                     migrationPlayer2Data[key] =
    //                       existingEntry.player2Entry[
    //                       key as keyof typeof existingEntry.player2Entry
    //                       ]
    //                   }
    //                 },
    //               )

    //               if (
    //                 migratePlayer2Data.validDocuments &&
    //                 player2Documents.length > 0
    //               ) {
    //                 migrationPlayer2Data.validDocuments = player2Documents
    //               } else if (player2Documents.length > 0) {
    //                 const existingDocumentURLs = new Set(
    //                   player2.validDocuments.map((doc) => doc.documentURL),
    //                 )
    //                 const newDocuments = player2Documents.filter(
    //                   (doc) => !existingDocumentURLs.has(doc.documentURL),
    //                 )

    //                 if (newDocuments.length > 0) {
    //                   migrationPlayer2Data.$push = {
    //                     validDocuments: { $each: newDocuments },
    //                   }
    //                 }
    //               }
    //             }

    //             await Player.findByIdAndUpdate(
    //               player2._id,
    //               migrationPlayer2Data,
    //             )
    //             return {
    //               connectedPlayer2: player2._id,
    //             }
    //           }
    //           return {}
    //         })()),
    //       statuses: [
    //         ...(existingEntry?.statuses || []),
    //         ...(() => {
    //           const currentStatus =
    //             existingEntry?.statuses[existingEntry?.statuses.length - 1]
    //               ?.status
    //           if (
    //             currentStatus === EntryStatus.PENDING ||
    //             currentStatus === EntryStatus.LEVEL_PENDING ||
    //             currentStatus === EntryStatus.ASSIGNED
    //           )
    //             return [
    //               {
    //                 status: "ASSIGNED",
    //                 date: new Date(),
    //                 by: ctx.user!._id,
    //               },
    //               {
    //                 status: "LEVEL_PENDING",
    //                 date: new Date(),
    //                 by: ctx.user!._id,
    //               },
    //             ]
    //           else return []
    //         })(),
    //       ],
    //     }

    //     const updatedEntry = await Entry.findByIdAndUpdate(
    //       args.input.entry,
    //       updateData,
    //       {
    //         new: true,
    //         populate: {
    //           path: "event",
    //           populate: { path: "tournament" },
    //         },
    //       },
    //     )

    //     // Define a type for populated jersey
    //     interface PopulatedJersey {
    //       _id: Types.ObjectId
    //       size: string
    //       player: {
    //         _id: Types.ObjectId
    //         firstName: string
    //         lastName: string
    //         email: string
    //         [key: string]: any
    //       }
    //       tournament: {
    //         _id: Types.ObjectId
    //         name: string
    //         [key: string]: any
    //       }
    //       statuses: any[]
    //       toObject: () => any
    //       [key: string]: any
    //     }

    //     const createdJerseys: PopulatedJersey[] = []

    //     if (newlyCreatedPlayer1Id && existingEntry.player1Entry?.jerseySize) {
    //       try {
    //         const existingJersey = await jerseyModel.findOne({
    //           player: newlyCreatedPlayer1Id,
    //           tournament: tournament._id,
    //         })

    //         if (!existingJersey) {
    //           const jerseyData: any = {
    //             size: existingEntry.player1Entry.jerseySize,
    //             player: newlyCreatedPlayer1Id,
    //             tournament: tournament._id,
    //             statuses: [
    //               {
    //                 status: JerseyStatus.PENDING,
    //                 dateUpdated: new Date(),
    //               },
    //             ],
    //           }

    //           const jersey = await jerseyModel.create(jerseyData)

    //           const populatedJersey = await jerseyModel
    //             .findById(jersey._id)
    //             .populate<{ player: any; tournament: any }>("player")
    //             .populate<{ player: any; tournament: any }>("tournament")

    //           if (populatedJersey) {
    //             createdJerseys.push(populatedJersey as PopulatedJersey)

    //             pubsub.publish("JERSEY_CHANGED", {
    //               jerseyChanged: {
    //                 type: "CREATE",
    //                 jersey: {
    //                   ...populatedJersey.toObject(),
    //                   playerName:
    //                     `${populatedJersey.player.firstName} ${populatedJersey.player.lastName}`.trim(),
    //                   tournamentName: populatedJersey.tournament.name,
    //                   currentStatus: JerseyStatus.PENDING,
    //                 },
    //               },
    //             })
    //           }
    //         }
    //       } catch (jerseyError) {
    //         console.error(
    //           "Failed to create jersey for assigned player1:",
    //           jerseyError,
    //         )
    //       }
    //     }

    //     if (newlyCreatedPlayer2Id && existingEntry.player2Entry?.jerseySize) {
    //       try {
    //         const existingJersey = await jerseyModel.findOne({
    //           player: newlyCreatedPlayer2Id,
    //           tournament: tournament._id,
    //         })

    //         if (!existingJersey) {
    //           const jerseyData: any = {
    //             size: existingEntry.player2Entry.jerseySize,
    //             player: newlyCreatedPlayer2Id,
    //             tournament: tournament._id,
    //             statuses: [
    //               {
    //                 status: JerseyStatus.PENDING,
    //                 dateUpdated: new Date(),
    //               },
    //             ],
    //           }

    //           const jersey = await jerseyModel.create(jerseyData)

    //           const populatedJersey = await jerseyModel
    //             .findById(jersey._id)
    //             .populate<{ player: any; tournament: any }>("player")
    //             .populate<{ player: any; tournament: any }>("tournament")

    //           if (populatedJersey) {
    //             createdJerseys.push(populatedJersey as PopulatedJersey)

    //             pubsub.publish("JERSEY_CHANGED", {
    //               jerseyChanged: {
    //                 type: "CREATE",
    //                 jersey: {
    //                   ...populatedJersey.toObject(),
    //                   playerName:
    //                     `${populatedJersey.player.firstName} ${populatedJersey.player.lastName}`.trim(),
    //                   tournamentName: populatedJersey.tournament.name,
    //                   currentStatus: JerseyStatus.PENDING,
    //                 },
    //               },
    //             })
    //           }
    //         }
    //       } catch (jerseyError) {
    //         console.error(
    //           "Failed to create jersey for assigned player2:",
    //           jerseyError,
    //         )
    //       }
    //     }

    //     if (createdJerseys.length > 0) {
    //       for (const jersey of createdJerseys) {
    //         try {
    //           const typedJersey = jersey as PopulatedJersey
    //           const player = typedJersey.player
    //           const tournament = typedJersey.tournament

    //           let playerEntryData: IPlayerEntry | null | undefined = null

    //           const playerIdStr = player._id.toString()
    //           if (
    //             newlyCreatedPlayer1Id &&
    //             playerIdStr ===
    //             (newlyCreatedPlayer1Id as Types.ObjectId).toString()
    //           ) {
    //             playerEntryData = existingEntry.player1Entry
    //           } else if (
    //             newlyCreatedPlayer2Id &&
    //             playerIdStr ===
    //             (newlyCreatedPlayer2Id as Types.ObjectId).toString()
    //           ) {
    //             playerEntryData = existingEntry.player2Entry
    //           }

    //           await transporter.sendMail({
    //             from: `"${tournament?.name || "Tournament"}" <${process.env.SMTP_USER}>`,
    //             to: player.email,
    //             replyTo: process.env.REPLY_TO,
    //             cc: process.env.CC,
    //             subject: `${tournament?.name} | Jersey Order Created`,
    //             html: await render(
    //               createElement(JerseyEmail, {
    //                 jersey: typedJersey,
    //                 player: player,
    //                 tournament: tournament,
    //                 entry: {
    //                   ...updatedEntry?.toObject(),
    //                   playerEntry: playerEntryData,
    //                 },
    //               }),
    //             ),
    //           })
    //         } catch (emailError) {
    //           console.error("Failed to send jersey email:", emailError)
    //         }
    //       }
    //     }

    //     if (createdJerseys.length > 0) {
    //       try {
    //         const Log = logsModel
    //         const player1Name = existingEntry.player1Entry
    //           ? `${existingEntry.player1Entry.firstName} ${existingEntry.player1Entry.lastName}`
    //           : ""
    //         const player2Name = existingEntry.player2Entry
    //           ? `${existingEntry.player2Entry.firstName} ${existingEntry.player2Entry.lastName}`
    //           : null

    //         await Log.create({
    //           user: ctx.user._id,
    //           action: `Created ${createdJerseys.length} jersey(s) during player assignment for entry ${existingEntry.entryNumber}`,
    //           metadata: {
    //             entryNumber: existingEntry.entryNumber,
    //             tournamentName: tournament.name,
    //             player1: player1Name,
    //             player2: player2Name,
    //             jerseysCreated: createdJerseys.map((j) => ({
    //               playerName: `${j.player.firstName} ${j.player.lastName}`,
    //               size: j.size,
    //             })),
    //             createdBy: {
    //               userId: ctx.user._id,
    //               email: ctx.user.email,
    //               name: ctx.user.name,
    //             },
    //           },
    //         })
    //       } catch (logError) {
    //         console.error("Failed to create jersey log entry:", logError)
    //       }
    //     }

    //     pubsub.publish(SUB_TRIGGER, {
    //       entryChanged: {
    //         type: "ASSIGN",
    //         entry: {
    //           _id: updatedEntry?._id,
    //           dateUpdated: new Date(),
    //           entryNumber: updatedEntry?.entryNumber,
    //           entryKey: updatedEntry?.entryKey,
    //           playerList: {
    //             player1Name:
    //               updatedEntry?.player1Entry.firstName +
    //               " " +
    //               updatedEntry?.player1Entry.lastName,
    //             player2Name: updatedEntry?.player2Entry
    //               ? updatedEntry?.player2Entry.firstName +
    //               " " +
    //               updatedEntry?.player2Entry.lastName
    //               : null,
    //           },
    //           eventName: updatedEntry?.event?.name,
    //           tournamentName: updatedEntry?.event?.tournament?.name,
    //           club: updatedEntry?.club,
    //           isInSoftware: updatedEntry?.isInSoftware,
    //           isEarlyBird: updatedEntry?.isEarlyBird,
    //           currentStatus:
    //             updatedEntry?.statuses[updatedEntry?.statuses?.length - 1]
    //               ?.status || "PENDING",
    //         },
    //       },
    //     })

    //     return {
    //       ok: true,
    //       message: `Players assigned successfully${createdJerseys.length > 0 ? ` with ${createdJerseys.length} jersey(s) created` : ""}`,
    //     }
    //   } catch (error) {
    //     throw error
    //   }
    // }),

    // assignPlayers: compose(
    //   validateAuth({
    //     allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
    //   }),
    //   validateInput(AssignPlayersSchema),
    // )(async (_: any, args: { input: IAssignPlayersInput }, ctx: IContext) => {
    //   try {
    //     const existingEntry = await Entry.findById(args.input.entry)
    //       .populate("connectedPlayer1 connectedPlayer2")
    //       .populate({
    //         path: "event",
    //         populate: { path: "tournament" },
    //       })
    //       .lean()

    //     if (!existingEntry)
    //       throw new GraphQLError("Entry not found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })

    //     const tournament = existingEntry.event?.tournament
    //     if (!tournament) {
    //       throw new GraphQLError("Tournament not found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })
    //     }

    //     const hasFreeJersey = tournament.settings?.hasFreeJersey || false

    //     let player1Documents: IValidDocument[] = []
    //     if (existingEntry.player1Entry?.validDocuments) {
    //       player1Documents = existingEntry.player1Entry.validDocuments.map(
    //         (doc) => ({
    //           documentURL: doc.documentURL,
    //           documentType: doc.documentType,
    //           dateUploaded: doc.dateUploaded || new Date(),
    //         }),
    //       )
    //     }

    //     let player2Documents: IValidDocument[] = []
    //     if (existingEntry.player2Entry?.validDocuments) {
    //       player2Documents = existingEntry.player2Entry.validDocuments.map(
    //         (doc) => ({
    //           documentURL: doc.documentURL,
    //           documentType: doc.documentType,
    //           dateUploaded: doc.dateUploaded || new Date(),
    //         }),
    //       )
    //     }

    //     let newlyCreatedPlayer1Id: Types.ObjectId | null = null
    //     let newlyCreatedPlayer2Id: Types.ObjectId | null = null

    //     const updateData: any = {
    //       ...existingEntry,
    //       ...(args.input.isPlayer1New
    //         ? await (async () => {
    //           if (!existingEntry.player1Entry) {
    //             throw new GraphQLError("Player 1 entry data not found", {
    //               extensions: { code: "BAD_USER_INPUT" },
    //             })
    //           }
    //           const { player1Entry } = existingEntry
    //           const newPlayer1 = await Player.create({
    //             firstName: player1Entry.firstName,
    //             middleName: player1Entry.middleName || "",
    //             lastName: player1Entry.lastName,
    //             suffix: player1Entry.suffix || "",
    //             gender: player1Entry.gender,
    //             birthDate: player1Entry.birthDate,
    //             email: player1Entry.email,
    //             phoneNumber: player1Entry.phoneNumber,
    //             jerseySize: hasFreeJersey ? player1Entry.jerseySize : undefined,
    //             validDocuments: player1Documents,
    //           })
    //           newlyCreatedPlayer1Id = newPlayer1._id
    //           return { connectedPlayer1: newPlayer1._id }
    //         })()
    //         : await (async () => {
    //           if (!existingEntry.player1Entry) {
    //             throw new GraphQLError("Player 1 entry data not found", {
    //               extensions: { code: "BAD_USER_INPUT" },
    //             })
    //           }
    //           const { connectedPlayer1, migratePlayer1Data } = args.input
    //           if (connectedPlayer1) {
    //             const player1 = await Player.findById(connectedPlayer1)
    //             if (!player1)
    //               throw new GraphQLError("Player 1 not found", {
    //                 extensions: { code: "NOT_FOUND" },
    //               })

    //             const migrationPlayer1Data: any = {}
    //             if (migratePlayer1Data) {
    //               Object.entries(migratePlayer1Data).forEach(
    //                 ([key, value]) => {
    //                   if (value) {
    //                     migrationPlayer1Data[key] =
    //                       existingEntry.player1Entry[
    //                       key as keyof typeof existingEntry.player1Entry
    //                       ]
    //                   }
    //                 },
    //               )

    //               if (
    //                 migratePlayer1Data.validDocuments &&
    //                 player1Documents.length > 0
    //               ) {
    //                 migrationPlayer1Data.validDocuments = player1Documents
    //               } else if (player1Documents.length > 0) {
    //                 const existingDocumentURLs = new Set(
    //                   player1.validDocuments.map((doc) => doc.documentURL),
    //                 )
    //                 const newDocuments = player1Documents.filter(
    //                   (doc) => !existingDocumentURLs.has(doc.documentURL),
    //                 )

    //                 if (newDocuments.length > 0) {
    //                   migrationPlayer1Data.$push = {
    //                     validDocuments: { $each: newDocuments },
    //                   }
    //                 }
    //               }
    //             }

    //             await Player.findByIdAndUpdate(
    //               player1._id,
    //               migrationPlayer1Data,
    //               { new: true },
    //             )

    //             return {
    //               connectedPlayer1: player1._id,
    //             }
    //           }
    //           return {}
    //         })()),
    //       ...(args.input.isPlayer2New
    //         ? await (async () => {
    //           if (!existingEntry.player2Entry) {
    //             throw new GraphQLError("Player 2 entry data not found", {
    //               extensions: { code: "BAD_USER_INPUT" },
    //             })
    //           }
    //           const { player2Entry } = existingEntry
    //           const newPlayer2 = await Player.create({
    //             firstName: player2Entry.firstName,
    //             middleName: player2Entry.middleName || "",
    //             lastName: player2Entry.lastName,
    //             suffix: player2Entry.suffix || "",
    //             gender: player2Entry.gender,
    //             birthDate: player2Entry.birthDate,
    //             email: player2Entry.email,
    //             phoneNumber: player2Entry.phoneNumber,
    //             jerseySize: hasFreeJersey ? player2Entry.jerseySize : undefined,
    //             validDocuments: player2Documents,
    //           })
    //           newlyCreatedPlayer2Id = newPlayer2._id
    //           return { connectedPlayer2: newPlayer2._id }
    //         })()
    //         : await (async () => {
    //           const { connectedPlayer2, migratePlayer2Data } = args.input
    //           if (connectedPlayer2 && existingEntry?.player2Entry) {
    //             const player2 = await Player.findById(connectedPlayer2)
    //             if (!player2)
    //               throw new GraphQLError("Player 2 not found", {
    //                 extensions: { code: "NOT_FOUND" },
    //               })

    //             const migrationPlayer2Data: any = {}
    //             if (migratePlayer2Data) {
    //               Object.entries(migratePlayer2Data).forEach(
    //                 ([key, value]) => {
    //                   if (value && existingEntry.player2Entry) {
    //                     migrationPlayer2Data[key] =
    //                       existingEntry.player2Entry[
    //                       key as keyof typeof existingEntry.player2Entry
    //                       ]
    //                   }
    //                 },
    //               )

    //               if (
    //                 migratePlayer2Data.validDocuments &&
    //                 player2Documents.length > 0
    //               ) {
    //                 migrationPlayer2Data.validDocuments = player2Documents
    //               } else if (player2Documents.length > 0) {
    //                 const existingDocumentURLs = new Set(
    //                   player2.validDocuments.map((doc) => doc.documentURL),
    //                 )
    //                 const newDocuments = player2Documents.filter(
    //                   (doc) => !existingDocumentURLs.has(doc.documentURL),
    //                 )

    //                 if (newDocuments.length > 0) {
    //                   migrationPlayer2Data.$push = {
    //                     validDocuments: { $each: newDocuments },
    //                   }
    //                 }
    //               }
    //             }

    //             await Player.findByIdAndUpdate(
    //               player2._id,
    //               migrationPlayer2Data,
    //             )
    //             return {
    //               connectedPlayer2: player2._id,
    //             }
    //           }
    //           return {}
    //         })()),
    //       statuses: [
    //         ...(existingEntry?.statuses || []),
    //         ...(() => {
    //           const currentStatus =
    //             existingEntry?.statuses[existingEntry?.statuses.length - 1]
    //               ?.status
    //           if (
    //             currentStatus === EntryStatus.PENDING ||
    //             currentStatus === EntryStatus.LEVEL_PENDING ||
    //             currentStatus === EntryStatus.ASSIGNED
    //           )
    //             return [
    //               {
    //                 status: "ASSIGNED",
    //                 date: new Date(),
    //                 by: ctx.user!._id,
    //               },
    //               {
    //                 status: "LEVEL_PENDING",
    //                 date: new Date(),
    //                 by: ctx.user!._id,
    //               },
    //             ]
    //           else return []
    //         })(),
    //       ],
    //     }

    //     const updatedEntry = await Entry.findByIdAndUpdate(
    //       args.input.entry,
    //       updateData,
    //       {
    //         new: true,
    //         populate: {
    //           path: "event",
    //           populate: { path: "tournament" },
    //         },
    //       },
    //     )

    //     interface PopulatedJersey {
    //       _id: Types.ObjectId
    //       size: string
    //       player: {
    //         _id: Types.ObjectId
    //         firstName: string
    //         lastName: string
    //         email: string
    //         [key: string]: any
    //       }
    //       tournament: {
    //         _id: Types.ObjectId
    //         name: string
    //         [key: string]: any
    //       }
    //       statuses: any[]
    //       toObject: () => any
    //       [key: string]: any
    //     }

    //     const createdJerseys: PopulatedJersey[] = []

    //     if (hasFreeJersey) {
    //       if (newlyCreatedPlayer1Id && existingEntry.player1Entry?.jerseySize) {
    //         try {
    //           const existingJersey = await jerseyModel.findOne({
    //             player: newlyCreatedPlayer1Id,
    //             tournament: tournament._id,
    //           })

    //           if (!existingJersey) {
    //             const jerseyData: any = {
    //               size: existingEntry.player1Entry.jerseySize,
    //               player: newlyCreatedPlayer1Id,
    //               tournament: tournament._id,
    //               statuses: [
    //                 {
    //                   status: JerseyStatus.PENDING,
    //                   dateUpdated: new Date(),
    //                 },
    //               ],
    //             }

    //             const jersey = await jerseyModel.create(jerseyData)

    //             const populatedJersey = await jerseyModel
    //               .findById(jersey._id)
    //               .populate<{ player: any; tournament: any }>("player")
    //               .populate<{ player: any; tournament: any }>("tournament")

    //             if (populatedJersey) {
    //               createdJerseys.push(populatedJersey as PopulatedJersey)

    //               pubsub.publish("JERSEY_CHANGED", {
    //                 jerseyChanged: {
    //                   type: "CREATE",
    //                   jersey: {
    //                     ...populatedJersey.toObject(),
    //                     playerName:
    //                       `${populatedJersey.player.firstName} ${populatedJersey.player.lastName}`.trim(),
    //                     tournamentName: populatedJersey.tournament.name,
    //                     currentStatus: JerseyStatus.PENDING,
    //                   },
    //                 },
    //               })
    //             }
    //           }
    //         } catch (jerseyError) {
    //           console.error(
    //             "Failed to create jersey for assigned player1:",
    //             jerseyError,
    //           )
    //         }
    //       }

    //       if (newlyCreatedPlayer2Id && existingEntry.player2Entry?.jerseySize) {
    //         try {
    //           const existingJersey = await jerseyModel.findOne({
    //             player: newlyCreatedPlayer2Id,
    //             tournament: tournament._id,
    //           })

    //           if (!existingJersey) {
    //             const jerseyData: any = {
    //               size: existingEntry.player2Entry.jerseySize,
    //               player: newlyCreatedPlayer2Id,
    //               tournament: tournament._id,
    //               statuses: [
    //                 {
    //                   status: JerseyStatus.PENDING,
    //                   dateUpdated: new Date(),
    //                 },
    //               ],
    //             }

    //             const jersey = await jerseyModel.create(jerseyData)

    //             const populatedJersey = await jerseyModel
    //               .findById(jersey._id)
    //               .populate<{ player: any; tournament: any }>("player")
    //               .populate<{ player: any; tournament: any }>("tournament")

    //             if (populatedJersey) {
    //               createdJerseys.push(populatedJersey as PopulatedJersey)

    //               pubsub.publish("JERSEY_CHANGED", {
    //                 jerseyChanged: {
    //                   type: "CREATE",
    //                   jersey: {
    //                     ...populatedJersey.toObject(),
    //                     playerName:
    //                       `${populatedJersey.player.firstName} ${populatedJersey.player.lastName}`.trim(),
    //                     tournamentName: populatedJersey.tournament.name,
    //                     currentStatus: JerseyStatus.PENDING,
    //                   },
    //                 },
    //               })
    //             }
    //           }
    //         } catch (jerseyError) {
    //           console.error(
    //             "Failed to create jersey for assigned player2:",
    //             jerseyError,
    //           )
    //         }
    //       }

    //       if (createdJerseys.length > 0) {
    //         for (const jersey of createdJerseys) {
    //           try {
    //             const typedJersey = jersey as PopulatedJersey
    //             const player = typedJersey.player
    //             const tournament = typedJersey.tournament

    //             let playerEntryData: IPlayerEntry | null | undefined = null

    //             const playerIdStr = player._id.toString()
    //             if (
    //               newlyCreatedPlayer1Id &&
    //               playerIdStr ===
    //               (newlyCreatedPlayer1Id as Types.ObjectId).toString()
    //             ) {
    //               playerEntryData = existingEntry.player1Entry
    //             } else if (
    //               newlyCreatedPlayer2Id &&
    //               playerIdStr ===
    //               (newlyCreatedPlayer2Id as Types.ObjectId).toString()
    //             ) {
    //               playerEntryData = existingEntry.player2Entry
    //             }

    //             await transporter.sendMail({
    //               from: `"${tournament?.name || "Tournament"}" <${process.env.SMTP_USER}>`,
    //               to: player.email,
    //               replyTo: process.env.REPLY_TO,
    //               cc: process.env.CC,
    //               subject: `${tournament?.name} | Jersey Order Created`,
    //               html: await render(
    //                 createElement(JerseyEmail, {
    //                   jersey: typedJersey,
    //                   player: player,
    //                   tournament: tournament,
    //                   entry: {
    //                     ...updatedEntry?.toObject(),
    //                     playerEntry: playerEntryData,
    //                   },
    //                 }),
    //               ),
    //             })
    //           } catch (emailError) {
    //             console.error("Failed to send jersey email:", emailError)
    //           }
    //         }
    //       }
    //     }

    //     if (createdJerseys.length > 0) {
    //       try {
    //         const Log = logsModel
    //         const player1Name = existingEntry.player1Entry
    //           ? `${existingEntry.player1Entry.firstName} ${existingEntry.player1Entry.lastName}`
    //           : ""
    //         const player2Name = existingEntry.player2Entry
    //           ? `${existingEntry.player2Entry.firstName} ${existingEntry.player2Entry.lastName}`
    //           : null

    //         await Log.create({
    //           user: ctx.user._id,
    //           action: `Created ${createdJerseys.length} jersey(s) during player assignment for entry ${existingEntry.entryNumber}`,
    //           metadata: {
    //             entryNumber: existingEntry.entryNumber,
    //             tournamentName: tournament.name,
    //             player1: player1Name,
    //             player2: player2Name,
    //             jerseysCreated: createdJerseys.map((j) => ({
    //               playerName: `${j.player.firstName} ${j.player.lastName}`,
    //               size: j.size,
    //             })),
    //             createdBy: {
    //               userId: ctx.user._id,
    //               email: ctx.user.email,
    //               name: ctx.user.name,
    //             },
    //           },
    //         })
    //       } catch (logError) {
    //         console.error("Failed to create jersey log entry:", logError)
    //       }
    //     }

    //     pubsub.publish(SUB_TRIGGER, {
    //       entryChanged: {
    //         type: "ASSIGN",
    //         entry: {
    //           _id: updatedEntry?._id,
    //           dateUpdated: new Date(),
    //           entryNumber: updatedEntry?.entryNumber,
    //           entryKey: updatedEntry?.entryKey,
    //           playerList: {
    //             player1Name:
    //               updatedEntry?.player1Entry.firstName +
    //               " " +
    //               updatedEntry?.player1Entry.lastName,
    //             player2Name: updatedEntry?.player2Entry
    //               ? updatedEntry?.player2Entry.firstName +
    //               " " +
    //               updatedEntry?.player2Entry.lastName
    //               : null,
    //           },
    //           eventName: updatedEntry?.event?.name,
    //           tournamentName: updatedEntry?.event?.tournament?.name,
    //           club: updatedEntry?.club,
    //           isInSoftware: updatedEntry?.isInSoftware,
    //           isEarlyBird: updatedEntry?.isEarlyBird,
    //           currentStatus:
    //             updatedEntry?.statuses[updatedEntry?.statuses?.length - 1]
    //               ?.status || "PENDING",
    //         },
    //       },
    //     })

    //     return {
    //       ok: true,
    //       message: `Players assigned successfully${createdJerseys.length > 0 ? ` with ${createdJerseys.length} jersey(s) created` : ""}`,
    //     }
    //   } catch (error) {
    //     throw error
    //   }
    // }),
    assignPlayers: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
      }),
      validateInput(AssignPlayersSchema),
    )(async (_: any, args: { input: IAssignPlayersInput }, ctx: IContext) => {
      try {
        const existingEntry = await Entry.findById(args.input.entry)
          .populate("connectedPlayer1 connectedPlayer2")
          .populate({
            path: "event",
            populate: { path: "tournament" },
          })
          .lean();

        if (!existingEntry)
          throw new GraphQLError("Entry not found", {
            extensions: { code: "NOT_FOUND" },
          });

        const tournament = existingEntry.event?.tournament;
        if (!tournament) {
          throw new GraphQLError("Tournament not found", {
            extensions: { code: "NOT_FOUND" },
          });
        }

        let player1Documents: IValidDocument[] = [];
        if (existingEntry.player1Entry?.validDocuments) {
          player1Documents = existingEntry.player1Entry.validDocuments.map(
            (doc) => ({
              documentURL: doc.documentURL,
              documentType: doc.documentType,
              dateUploaded: doc.dateUploaded || new Date(),
            }),
          );
        }

        let player2Documents: IValidDocument[] = [];
        if (existingEntry.player2Entry?.validDocuments) {
          player2Documents = existingEntry.player2Entry.validDocuments.map(
            (doc) => ({
              documentURL: doc.documentURL,
              documentType: doc.documentType,
              dateUploaded: doc.dateUploaded || new Date(),
            }),
          );
        }

        let newlyCreatedPlayer1Id: Types.ObjectId | null = null;
        let newlyCreatedPlayer2Id: Types.ObjectId | null = null;

        const updateData: any = {
          ...existingEntry,
          ...(args.input.isPlayer1New
            ? await (async () => {
                if (!existingEntry.player1Entry) {
                  throw new GraphQLError("Player 1 entry data not found", {
                    extensions: { code: "BAD_USER_INPUT" },
                  });
                }
                const { player1Entry } = existingEntry;
                const newPlayer1 = await Player.create({
                  firstName: player1Entry.firstName,
                  middleName: player1Entry.middleName || "",
                  lastName: player1Entry.lastName,
                  suffix: player1Entry.suffix || "",
                  gender: player1Entry.gender,
                  birthDate: player1Entry.birthDate,
                  email: player1Entry.email,
                  phoneNumber: player1Entry.phoneNumber,
                  validDocuments: player1Documents,
                });
                newlyCreatedPlayer1Id = newPlayer1._id;
                return { connectedPlayer1: newPlayer1._id };
              })()
            : await (async () => {
                if (!existingEntry.player1Entry) {
                  throw new GraphQLError("Player 1 entry data not found", {
                    extensions: { code: "BAD_USER_INPUT" },
                  });
                }
                const { connectedPlayer1, migratePlayer1Data } = args.input;
                if (connectedPlayer1) {
                  const player1 = await Player.findById(connectedPlayer1);
                  if (!player1)
                    throw new GraphQLError("Player 1 not found", {
                      extensions: { code: "NOT_FOUND" },
                    });

                  const migrationPlayer1Data: any = {};
                  if (migratePlayer1Data) {
                    Object.entries(migratePlayer1Data).forEach(
                      ([key, value]) => {
                        if (value) {
                          migrationPlayer1Data[key] =
                            existingEntry.player1Entry[
                              key as keyof typeof existingEntry.player1Entry
                            ];
                        }
                      },
                    );

                    if (
                      migratePlayer1Data.validDocuments &&
                      player1Documents.length > 0
                    ) {
                      migrationPlayer1Data.validDocuments = player1Documents;
                    } else if (player1Documents.length > 0) {
                      const existingDocumentURLs = new Set(
                        player1.validDocuments.map((doc) => doc.documentURL),
                      );
                      const newDocuments = player1Documents.filter(
                        (doc) => !existingDocumentURLs.has(doc.documentURL),
                      );

                      if (newDocuments.length > 0) {
                        migrationPlayer1Data.$push = {
                          validDocuments: { $each: newDocuments },
                        };
                      }
                    }
                  }

                  await Player.findByIdAndUpdate(
                    player1._id,
                    migrationPlayer1Data,
                    { new: true },
                  );

                  return {
                    connectedPlayer1: player1._id,
                  };
                }
                return {};
              })()),
          ...(args.input.isPlayer2New
            ? await (async () => {
                if (!existingEntry.player2Entry) {
                  throw new GraphQLError("Player 2 entry data not found", {
                    extensions: { code: "BAD_USER_INPUT" },
                  });
                }
                const { player2Entry } = existingEntry;
                const newPlayer2 = await Player.create({
                  firstName: player2Entry.firstName,
                  middleName: player2Entry.middleName || "",
                  lastName: player2Entry.lastName,
                  suffix: player2Entry.suffix || "",
                  gender: player2Entry.gender,
                  birthDate: player2Entry.birthDate,
                  email: player2Entry.email,
                  phoneNumber: player2Entry.phoneNumber,
                  validDocuments: player2Documents,
                });
                newlyCreatedPlayer2Id = newPlayer2._id;
                return { connectedPlayer2: newPlayer2._id };
              })()
            : await (async () => {
                const { connectedPlayer2, migratePlayer2Data } = args.input;
                if (connectedPlayer2 && existingEntry?.player2Entry) {
                  const player2 = await Player.findById(connectedPlayer2);
                  if (!player2)
                    throw new GraphQLError("Player 2 not found", {
                      extensions: { code: "NOT_FOUND" },
                    });

                  const migrationPlayer2Data: any = {};
                  if (migratePlayer2Data) {
                    Object.entries(migratePlayer2Data).forEach(
                      ([key, value]) => {
                        if (value && existingEntry.player2Entry) {
                          migrationPlayer2Data[key] =
                            existingEntry.player2Entry[
                              key as keyof typeof existingEntry.player2Entry
                            ];
                        }
                      },
                    );

                    if (
                      migratePlayer2Data.validDocuments &&
                      player2Documents.length > 0
                    ) {
                      migrationPlayer2Data.validDocuments = player2Documents;
                    } else if (player2Documents.length > 0) {
                      const existingDocumentURLs = new Set(
                        player2.validDocuments.map((doc) => doc.documentURL),
                      );
                      const newDocuments = player2Documents.filter(
                        (doc) => !existingDocumentURLs.has(doc.documentURL),
                      );

                      if (newDocuments.length > 0) {
                        migrationPlayer2Data.$push = {
                          validDocuments: { $each: newDocuments },
                        };
                      }
                    }
                  }

                  await Player.findByIdAndUpdate(
                    player2._id,
                    migrationPlayer2Data,
                  );
                  return {
                    connectedPlayer2: player2._id,
                  };
                }
                return {};
              })()),
          statuses: [
            ...(existingEntry?.statuses || []),
            ...(() => {
              const currentStatus =
                existingEntry?.statuses[existingEntry?.statuses.length - 1]
                  ?.status;
              if (
                currentStatus === EntryStatus.PENDING ||
                currentStatus === EntryStatus.LEVEL_PENDING ||
                currentStatus === EntryStatus.ASSIGNED
              )
                return [
                  {
                    status: "ASSIGNED",
                    date: new Date(),
                    by: ctx.user!._id,
                  },
                  {
                    status: "LEVEL_PENDING",
                    date: new Date(),
                    by: ctx.user!._id,
                  },
                ];
              else return [];
            })(),
          ],
        };

        const updatedEntry = await Entry.findByIdAndUpdate(
          args.input.entry,
          updateData,
          {
            new: true,
            populate: {
              path: "event",
              populate: { path: "tournament" },
            },
          },
        );

        // Auto jersey creation has been completely removed

        pubsub.publish(SUB_TRIGGER, {
          entryChanged: {
            type: "ASSIGN",
            entry: {
              _id: updatedEntry?._id,
              dateUpdated: new Date(),
              entryNumber: updatedEntry?.entryNumber,
              entryKey: updatedEntry?.entryKey,
              playerList: {
                player1Name:
                  updatedEntry?.player1Entry.firstName +
                  " " +
                  updatedEntry?.player1Entry.lastName,
                player2Name: updatedEntry?.player2Entry
                  ? updatedEntry?.player2Entry.firstName +
                    " " +
                    updatedEntry?.player2Entry.lastName
                  : null,
              },
              eventName: updatedEntry?.event?.name,
              tournamentName: updatedEntry?.event?.tournament?.name,
              club: updatedEntry?.club,
              isInSoftware: updatedEntry?.isInSoftware,
              isEarlyBird: updatedEntry?.isEarlyBird,
              currentStatus:
                updatedEntry?.statuses[updatedEntry?.statuses?.length - 1]
                  ?.status || "PENDING",
            },
          },
        });

        return {
          ok: true,
          message: `Players assigned successfully`,
        };
      } catch (error) {
        throw error;
      }
    }),

    deleteEntry: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      }),
    )(async (_: any, args: { _id: string }) => {
      try {
        const entry = await Entry.findByIdAndDelete(args._id);
        if (!entry)
          throw new GraphQLError("Entry not found", {
            extensions: { code: "NOT_FOUND" },
          });
        pubsub.publish(SUB_TRIGGER, {
          entryChanged: { type: "DELETE", entry },
        });
        return {
          ok: true,
          message: "Entry deleted successfully",
        };
      } catch (error) {
        throw error;
      }
    }),
    // approveEntry: compose(
    //   validateAuth({
    //     allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT, Role.LEVELLER],
    //   }),
    // )(async (_: any, args: { _id: string }, ctx: IContext) => {
    //   try {
    //     const existingEntry = await Entry.findById(args._id)
    //       .populate({
    //         path: "event",
    //         populate: { path: "tournament" },
    //       })
    //       .lean()

    //     if (!existingEntry)
    //       throw new GraphQLError("Entry not found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })

    //     const updatedEntry = await Entry.findByIdAndUpdate(
    //       args._id,
    //       {
    //         ...existingEntry,
    //         statuses: [
    //           ...(existingEntry?.statuses || []),
    //           {
    //             status: EntryStatus.LEVEL_APPROVED,
    //             date: new Date(),
    //             by: ctx.user!._id,
    //           },
    //           {
    //             status: EntryStatus.PAYMENT_PENDING,
    //             date: new Date(),
    //             by: ctx.user!._id,
    //           },
    //         ],
    //       },
    //       {
    //         new: true,
    //         populate: {
    //           path: "event",
    //           populate: { path: "tournament" },
    //         },
    //       },
    //     )

    //     if (!updatedEntry)
    //       throw new GraphQLError("Entry not found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })

    //     try {
    //       const Log = logsModel

    //       const player1Name = `${existingEntry.player1Entry.firstName} ${existingEntry.player1Entry.lastName}`
    //       const player2Name = existingEntry.player2Entry
    //         ? `${existingEntry.player2Entry.firstName} ${existingEntry.player2Entry.lastName}`
    //         : null

    //       const eventTypeDisplay =
    //         (existingEntry.event as any).type === "SINGLES"
    //           ? "Singles"
    //           : "Doubles"
    //       const players = player2Name
    //         ? `${player1Name} & ${player2Name}`
    //         : player1Name

    //       await Log.create({
    //         user: ctx.user._id,
    //         action: `Approved ${eventTypeDisplay} entry ${existingEntry.entryNumber} (${players}) for ${(existingEntry.event as any).tournament.name} - ${(existingEntry.event as any).name}`,
    //         metadata: {
    //           entryNumber: existingEntry.entryNumber,
    //           tournamentName: (existingEntry.event as any).tournament.name,
    //           eventName: (existingEntry.event as any).name,
    //           eventType: (existingEntry.event as any).type,
    //           player1: player1Name,
    //           player2: player2Name,
    //           previousStatus:
    //             existingEntry.statuses[existingEntry.statuses.length - 1]
    //               ?.status || "PENDING",
    //           newStatus: "LEVEL_APPROVED",
    //           approvedBy: {
    //             userId: ctx.user._id,
    //             email: ctx.user.email,
    //             name: ctx.user.name,
    //           },
    //           nextStatus: "PAYMENT_PENDING",
    //           notes: "Entry approved and moved to payment pending status",
    //         },
    //       })
    //     } catch (logError) {
    //       console.error("Failed to create log entry:", logError)
    //     }

    //     pubsub.publish(SUB_TRIGGER, {
    //       entryChanged: {
    //         type: "APPROVE",
    //         entry: {
    //           _id: updatedEntry?._id,
    //           dateUpdated: new Date(),
    //           entryNumber: updatedEntry?.entryNumber,
    //           entryKey: updatedEntry?.entryKey,
    //           playerList: {
    //             player1Name:
    //               updatedEntry?.player1Entry.firstName +
    //               " " +
    //               updatedEntry?.player1Entry.lastName,
    //             player2Name: updatedEntry?.player2Entry
    //               ? updatedEntry?.player2Entry.firstName +
    //               " " +
    //               updatedEntry?.player2Entry.lastName
    //               : null,
    //           },
    //           eventName: updatedEntry?.event?.name,
    //           tournamentName: updatedEntry?.event?.tournament?.name,
    //           club: updatedEntry?.club,
    //           isInSoftware: updatedEntry?.isInSoftware,
    //           isEarlyBird: updatedEntry?.isEarlyBird,
    //           currentStatus:
    //             updatedEntry?.statuses[updatedEntry?.statuses?.length - 1]
    //               ?.status || "PENDING",
    //         },
    //       },
    //     })

    //     await transporter.sendMail({
    //       from: `"${updatedEntry?.event?.tournament?.name}" <${process.env.SMTP_USER}>`,
    //       to: [
    //         updatedEntry.player1Entry.email,
    //         updatedEntry.player2Entry?.email,
    //       ]
    //         .filter(Boolean)
    //         .join(", "),
    //       replyTo: process.env.REPLY_TO,
    // cc: process.env.CC,
    //       subject: `Entry Approved and Ready for Payment | ${updatedEntry?.event?.tournament?.name}`,
    //       html: await render(
    //         createElement(ApprovedEmail, {
    //           entry: updatedEntry,
    //           event: updatedEntry.event,
    //           tournament: updatedEntry.event.tournament,
    //           entryEventAmountDetails:
    //             await entryResolvers.Query.entryEventAmountDetails(
    //               _,
    //               {
    //                 referenceNumber: `${updatedEntry.entryNumber}_${updatedEntry.entryKey}`,
    //               },
    //               ctx,
    //             ),
    //         }),
    //       ),
    //     })

    //     return {
    //       ok: true,
    //       message: "Entry approved successfully",
    //     }
    //   } catch (error) {
    //     throw error
    //   }
    // }),

    // Mao ning ApproveEntry na before ko nag add sa scheduler na jobs
    // approveEntry: compose(
    //   validateAuth({
    //     allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT, Role.LEVELLER],
    //   }),
    // )(async (_: any, args: { _id: string }, ctx: IContext) => {
    //   try {
    //     const existingEntry = await Entry.findById(args._id)
    //       .populate({
    //         path: "event",
    //         populate: { path: "tournament" },
    //       })
    //       .lean()

    //     if (!existingEntry)
    //       throw new GraphQLError("Entry not found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })

    //     // Calculate the pending amount based on event type and early bird status
    //     const event = existingEntry.event as any;
    //     const pendingAmount = event.type === "DOUBLES"
    //       ? 2 * (existingEntry.isEarlyBird ? event.earlyBirdPricePerPlayer : event.pricePerPlayer)
    //       : (existingEntry.isEarlyBird ? event.earlyBirdPricePerPlayer : event.pricePerPlayer);

    //     // First, update the statuses only
    //     const updatedEntry = await Entry.findByIdAndUpdate(
    //       args._id,
    //       {
    //         $push: {
    //           statuses: {
    //             $each: [
    //               {
    //                 status: EntryStatus.LEVEL_APPROVED,
    //                 date: new Date(),
    //                 by: ctx.user!._id,
    //               },
    //               {
    //                 status: EntryStatus.PAYMENT_PENDING,
    //                 date: new Date(),
    //                 by: ctx.user!._id,
    //               },
    //             ],
    //           },
    //         },
    //       },
    //       {
    //         new: true,
    //         populate: {
    //           path: "event",
    //           populate: { path: "tournament" },
    //         },
    //       },
    //     )

    //     if (!updatedEntry)
    //       throw new GraphQLError("Entry not found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })

    //     // Then, update the transaction separately
    //     await Entry.updateOne(
    //       {
    //         _id: args._id,
    //         "transactions.transactionType": TransactionType.INITIAL_FEE
    //       },
    //       {
    //         $set: {
    //           "transactions.$.pendingAmount": pendingAmount
    //         }
    //       }
    //     );

    //     // Fetch the fully updated entry with all changes
    //     const finalEntry = await Entry.findById(args._id)
    //       .populate({
    //         path: "event",
    //         populate: { path: "tournament" },
    //       });

    //     if (!finalEntry) throw new GraphQLError("Entry not found");

    //     // Log the approval
    //     try {
    //       const Log = logsModel
    //       const player1Name = `${existingEntry.player1Entry.firstName} ${existingEntry.player1Entry.lastName}`
    //       const player2Name = existingEntry.player2Entry
    //         ? `${existingEntry.player2Entry.firstName} ${existingEntry.player2Entry.lastName}`
    //         : null
    //       const eventTypeDisplay =
    //         (existingEntry.event as any).type === "SINGLES"
    //           ? "Singles"
    //           : "Doubles"
    //       const players = player2Name
    //         ? `${player1Name} & ${player2Name}`
    //         : player1Name

    //       await Log.create({
    //         user: ctx.user._id,
    //         action: `Approved ${eventTypeDisplay} entry ${existingEntry.entryNumber} (${players}) for ${(existingEntry.event as any).tournament.name} - ${(existingEntry.event as any).name}`,
    //         metadata: {
    //           entryNumber: existingEntry.entryNumber,
    //           tournamentName: (existingEntry.event as any).tournament.name,
    //           eventName: (existingEntry.event as any).name,
    //           eventType: (existingEntry.event as any).type,
    //           player1: player1Name,
    //           player2: player2Name,
    //           previousStatus:
    //             existingEntry.statuses[existingEntry.statuses.length - 1]
    //               ?.status || "PENDING",
    //           newStatus: "LEVEL_APPROVED",
    //           approvedBy: {
    //             userId: ctx.user._id,
    //             email: ctx.user.email,
    //             name: ctx.user.name,
    //           },
    //           nextStatus: "PAYMENT_PENDING",
    //           notes: "Entry approved and moved to payment pending status",
    //         },
    //       })
    //     } catch (logError) {
    //       console.error("Failed to create log entry:", logError)
    //     }

    //     // Prepare the entry data for subscription
    //     const subscriptionEntry = {
    //       _id: finalEntry._id,
    //       dateUpdated: new Date(),
    //       entryNumber: finalEntry.entryNumber,
    //       entryKey: finalEntry.entryKey,
    //       playerList: {
    //         player1Name: `${finalEntry.player1Entry.firstName} ${finalEntry.player1Entry.lastName}`,
    //         player2Name: finalEntry.player2Entry
    //           ? `${finalEntry.player2Entry.firstName} ${finalEntry.player2Entry.lastName}`
    //           : null,
    //       },
    //       eventName: (finalEntry.event as any).name,
    //       tournamentName: (finalEntry.event as any).tournament?.name,
    //       club: finalEntry.club,
    //       isInSoftware: finalEntry.isInSoftware,
    //       isEarlyBird: finalEntry.isEarlyBird,
    //       currentStatus: finalEntry.statuses[finalEntry.statuses.length - 1]?.status || "PENDING",
    //       pendingAmount: pendingAmount, // This is the important field for Balance Due
    //       totalRefundAmount: 0,
    //       hasRefunds: false,
    //       totalPaid: 0,
    //       hasOverpayment: false,
    //       totalExcess: 0,
    //       latestPaymentAmount: 0,
    //     }

    //     pubsub.publish(SUB_TRIGGER, {
    //       entryChanged: {
    //         type: "APPROVE",
    //         entry: subscriptionEntry,
    //       },
    //     })

    //     await transporter.sendMail({
    //       from: `"${finalEntry?.event?.tournament?.name}" <${process.env.SMTP_USER}>`,
    //       to: [
    //         finalEntry.player1Entry.email,
    //         finalEntry.player2Entry?.email,
    //       ]
    //         .filter(Boolean)
    //         .join(", "),
    //       replyTo: process.env.REPLY_TO,
    //   cc: process.env.CC,
    //       subject: `Entry Approved and Ready for Payment | ${finalEntry?.event?.tournament?.name}`,
    //       html: await render(
    //         createElement(ApprovedEmail, {
    //           entry: finalEntry,
    //           event: finalEntry.event,
    //           tournament: finalEntry.event.tournament,
    //           entryEventAmountDetails:
    //             await entryResolvers.Query.entryEventAmountDetails(
    //               _,
    //               {
    //                 referenceNumber: `${finalEntry.entryNumber}_${finalEntry.entryKey}`,
    //               },
    //               ctx,
    //             ),
    //         }),
    //       ),
    //     })

    //     return {
    //       ok: true,
    //       message: "Entry approved successfully",
    //     }
    //   } catch (error) {
    //     throw error
    //   }
    // }),

    approveEntry: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT, Role.LEVELLER],
      }),
    )(async (_: any, args: { _id: string }, ctx: IContext) => {
      try {
        const existingEntry = await Entry.findById(args._id)
          .populate({
            path: "event",
            populate: { path: "tournament" },
          })
          .lean();

        if (!existingEntry)
          throw new GraphQLError("Entry not found", {
            extensions: { code: "NOT_FOUND" },
          });

        const event = existingEntry.event as any;
        const pendingAmount =
          event.type === "DOUBLES"
            ? 2 *
              (existingEntry.isEarlyBird
                ? event.earlyBirdPricePerPlayer
                : event.pricePerPlayer)
            : existingEntry.isEarlyBird
              ? event.earlyBirdPricePerPlayer
              : event.pricePerPlayer;

        // 3days
        const levelApprovedDate = new Date();
        // End of day 11:59
        const earlyBirdExpiryDate = new Date(levelApprovedDate);

        earlyBirdExpiryDate.setDate(earlyBirdExpiryDate.getDate() + 3);
        earlyBirdExpiryDate.setHours(23, 59, 59, 999);
        const formattedExpiryDate = format(
          earlyBirdExpiryDate,
          "MMM dd, yyyy h:mm a",
        );

        const updatedEntry = await Entry.findByIdAndUpdate(
          args._id,
          {
            $push: {
              statuses: {
                $each: [
                  {
                    status: EntryStatus.LEVEL_APPROVED,
                    date: levelApprovedDate,
                    by: ctx.user!._id,
                  },
                  {
                    status: EntryStatus.PAYMENT_PENDING,
                    date: new Date(),
                    by: ctx.user!._id,
                    reason: existingEntry.isEarlyBird
                      ? `Early bird rate valid until ${formattedExpiryDate}. Please complete payment before expiry.`
                      : `Payment required: ₱${pendingAmount.toLocaleString()}`,
                  },
                ],
              },
            },
            earlyBirdExpiryDate: existingEntry.isEarlyBird
              ? earlyBirdExpiryDate
              : null,
          },
          {
            new: true,
            populate: {
              path: "event",
              populate: { path: "tournament" },
            },
          },
        );

        if (!updatedEntry)
          throw new GraphQLError("Entry not found", {
            extensions: { code: "NOT_FOUND" },
          });

        await Entry.updateOne(
          {
            _id: args._id,
            "transactions.transactionType": TransactionType.INITIAL_FEE,
          },
          {
            $set: {
              "transactions.$.pendingAmount": pendingAmount,
            },
          },
        );

        const finalEntry = await Entry.findById(args._id).populate({
          path: "event",
          populate: { path: "tournament" },
        });

        if (!finalEntry) throw new GraphQLError("Entry not found");

        try {
          const Log = logsModel;
          const player1Name = `${existingEntry.player1Entry.firstName} ${existingEntry.player1Entry.lastName}`;
          const player2Name = existingEntry.player2Entry
            ? `${existingEntry.player2Entry.firstName} ${existingEntry.player2Entry.lastName}`
            : null;
          const eventTypeDisplay =
            (existingEntry.event as any).type === "SINGLES"
              ? "Singles"
              : "Doubles";
          const players = player2Name
            ? `${player1Name} & ${player2Name}`
            : player1Name;

          await Log.create({
            user: ctx.user._id,
            action: `Approved ${eventTypeDisplay} entry ${existingEntry.entryNumber} (${players}) for ${(existingEntry.event as any).tournament.name} - ${(existingEntry.event as any).name}`,
            metadata: {
              entryNumber: existingEntry.entryNumber,
              tournamentName: (existingEntry.event as any).tournament.name,
              eventName: (existingEntry.event as any).name,
              eventType: (existingEntry.event as any).type,
              player1: player1Name,
              player2: player2Name,
              previousStatus:
                existingEntry.statuses[existingEntry.statuses.length - 1]
                  ?.status || "PENDING",
              newStatus: "LEVEL_APPROVED",
              approvedBy: {
                userId: ctx.user._id,
                email: ctx.user.email,
                name: ctx.user.name,
              },
              nextStatus: "PAYMENT_PENDING",
              notes: existingEntry.isEarlyBird
                ? `Entry approved with early bird rate. Must pay by ${formattedExpiryDate} (10 minutes)`
                : "Entry approved with regular rate.",
              earlyBirdExpiryDate: existingEntry.isEarlyBird
                ? earlyBirdExpiryDate
                : null,
            },
          });
        } catch (logError) {
          console.error("Failed to create log entry:", logError);
        }

        const subscriptionEntry = {
          _id: finalEntry._id,
          dateUpdated: new Date(),
          entryNumber: finalEntry.entryNumber,
          entryKey: finalEntry.entryKey,
          playerList: {
            player1Name: `${finalEntry.player1Entry.firstName} ${finalEntry.player1Entry.lastName}`,
            player2Name: finalEntry.player2Entry
              ? `${finalEntry.player2Entry.firstName} ${finalEntry.player2Entry.lastName}`
              : null,
          },
          eventName: (finalEntry.event as any).name,
          tournamentName: (finalEntry.event as any).tournament?.name,
          club: finalEntry.club,
          isInSoftware: finalEntry.isInSoftware,
          isEarlyBird: finalEntry.isEarlyBird,
          currentStatus:
            finalEntry.statuses[finalEntry.statuses.length - 1]?.status ||
            "PENDING",
          pendingAmount: pendingAmount,
          totalRefundAmount: 0,
          hasRefunds: false,
          totalPaid: 0,
          hasOverpayment: false,
          totalExcess: 0,
          latestPaymentAmount: 0,
          earlyBirdExpiryDate: existingEntry.isEarlyBird
            ? earlyBirdExpiryDate
            : null,
        };

        pubsub.publish(SUB_TRIGGER, {
          entryChanged: {
            type: "APPROVE",
            entry: subscriptionEntry,
          },
        });

        await transporter.sendMail({
          from: `"${finalEntry?.event?.tournament?.name}" <${process.env.SMTP_USER}>`,
          to: [finalEntry.player1Entry.email, finalEntry.player2Entry?.email]
            .filter(Boolean)
            .join(", "),
          replyTo: process.env.REPLY_TO,
          cc: process.env.CC,
          subject: `Entry Approved and Ready for Payment | ${finalEntry?.event?.tournament?.name}`,
          html: await render(
            createElement(ApprovedEmail, {
              entry: finalEntry,
              event: finalEntry.event,
              tournament: finalEntry.event.tournament,
              entryEventAmountDetails: {
                ...(await entryResolvers.Query.entryEventAmountDetails(
                  _,
                  {
                    referenceNumber: `${finalEntry.entryNumber}_${finalEntry.entryKey}`,
                  },
                  ctx,
                )),
                earlyBirdExpiryDate: existingEntry.isEarlyBird
                  ? earlyBirdExpiryDate
                  : null,
                formattedExpiryDate: existingEntry.isEarlyBird
                  ? formattedExpiryDate
                  : null,
                expiryTimeMinutes: 10,
              },
            }),
          ),
          attachments: [
            {
              filename: "paymaya.png",
              path: "https://res.cloudinary.com/dqjcswchm/image/upload/v1774419074/qr-payment_p1zn3i.png",
              cid: "logo", // 👈 important
            },
          ],
        });

        return {
          ok: true,
          message: existingEntry.isEarlyBird
            ? `Entry approved successfully with early bird rate. Payment must be completed by ${formattedExpiryDate}.`
            : "Entry approved successfully.",
        };
      } catch (error) {
        throw error;
      }
    }),

    rejectEntry: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT, Role.LEVELLER],
      }),
    )(
      async (
        _: any,
        args: { input: { _id: string; reason: string } },
        ctx: IContext,
      ) => {
        try {
          const existingEntry = await Entry.findById(args.input._id)
            .populate({
              path: "event",
              populate: { path: "tournament" },
            })
            .lean();

          if (!existingEntry)
            throw new GraphQLError("Entry not found", {
              extensions: { code: "NOT_FOUND" },
            });

          const updatedEntry = await Entry.findByIdAndUpdate(
            args.input._id,
            {
              ...existingEntry,
              statuses: [
                ...(existingEntry?.statuses || []),
                {
                  status: EntryStatus.REJECTED,
                  date: new Date(),
                  by: ctx.user!._id,
                  reason: args.input.reason,
                },
              ],
            },
            {
              new: true,
              populate: {
                path: "event",
                populate: { path: "tournament" },
              },
            },
          );

          if (!updatedEntry)
            throw new GraphQLError("Entry not found", {
              extensions: { code: "NOT_FOUND" },
            });

          try {
            const Log = logsModel;

            const player1Name = `${existingEntry.player1Entry.firstName} ${existingEntry.player1Entry.lastName}`;
            const player2Name = existingEntry.player2Entry
              ? `${existingEntry.player2Entry.firstName} ${existingEntry.player2Entry.lastName}`
              : null;

            const eventTypeDisplay =
              (existingEntry.event as any).type === "SINGLES"
                ? "Singles"
                : "Doubles";
            const players = player2Name
              ? `${player1Name} & ${player2Name}`
              : player1Name;

            await Log.create({
              user: ctx.user._id,
              action: `Rejected ${eventTypeDisplay} entry ${existingEntry.entryNumber} (${players}) for ${(existingEntry.event as any).tournament.name} - ${(existingEntry.event as any).name}`,
              metadata: {
                entryNumber: existingEntry.entryNumber,
                tournamentName: (existingEntry.event as any).tournament.name,
                eventName: (existingEntry.event as any).name,
                eventType: (existingEntry.event as any).type,
                player1: player1Name,
                player2: player2Name,
                previousStatus:
                  existingEntry.statuses[existingEntry.statuses.length - 1]
                    ?.status || "PENDING",
                newStatus: "REJECTED",
                rejectedBy: {
                  userId: ctx.user._id,
                  email: ctx.user.email,
                  name: ctx.user.name,
                },
                rejectionReason: args.input.reason,
                notes: "Entry rejected by leveler/organizer",
              },
            });
          } catch (logError) {
            console.error(
              "Failed to create log entry for rejection:",
              logError,
            );
          }

          const player1FullName =
            `${updatedEntry.player1Entry.firstName} ${updatedEntry.player1Entry.lastName}`
              .toLowerCase()
              .trim();
          const player2FullName = updatedEntry.player2Entry
            ? `${updatedEntry.player2Entry.firstName} ${updatedEntry.player2Entry.lastName}`
                .toLowerCase()
                .trim()
            : null;

          const allJerseys = await jerseyModel
            .find({
              tournament: updatedEntry.event.tournament._id,
            })
            .populate("player")
            .populate("tournament");

          const matchingJersey = allJerseys.find((jersey) => {
            if (!jersey.player) return false;

            const jerseyPlayerFullName =
              `${jersey.player.firstName} ${jersey.player.lastName}`
                .toLowerCase()
                .trim();
            return (
              jerseyPlayerFullName === player1FullName ||
              (player2FullName && jerseyPlayerFullName === player2FullName)
            );
          });

          if (matchingJersey) {
            matchingJersey.statuses.push({
              status: JerseyStatus.CANCELLED,
              dateUpdated: new Date(),
            });
            await matchingJersey.save();

            try {
              const Log = logsModel;
              await Log.create({
                user: ctx.user._id,
                action: `Cancelled jersey for rejected entry ${existingEntry.entryNumber} (${matchingJersey.player.firstName} ${matchingJersey.player.lastName})`,
                metadata: {
                  entryNumber: existingEntry.entryNumber,
                  jerseyId: matchingJersey._id,
                  playerName: `${matchingJersey.player.firstName} ${matchingJersey.player.lastName}`,
                  jerseySize: matchingJersey.size,
                  cancelledBy: {
                    userId: ctx.user._id,
                    email: ctx.user.email,
                    name: ctx.user.name,
                  },
                  cancellationReason: "Entry rejected",
                  relatedEntry: existingEntry.entryNumber,
                },
              });
            } catch (jerseyLogError) {
              console.error(
                "Failed to create jersey cancellation log:",
                jerseyLogError,
              );
            }

            const populatedJersey = await jerseyModel
              .findById(matchingJersey._id)
              .populate("player")
              .populate("tournament")
              .populate("statuses");

            if (populatedJersey) {
              const jerseyForSubscription = {
                ...populatedJersey.toObject(),
                _id: populatedJersey._id.toString(),
                playerName: populatedJersey.player
                  ? `${populatedJersey.player.firstName || ""} ${populatedJersey.player.lastName || ""}`.trim()
                  : "Unknown Player",
                tournamentName:
                  populatedJersey.tournament?.name || "Unknown Tournament",
                currentStatus: JerseyStatus.CANCELLED,
                size: populatedJersey.size,
              };

              pubsub.publish("JERSEY_CHANGED", {
                jerseyChanged: {
                  type: "UPDATE",
                  jersey: jerseyForSubscription,
                },
              });
            }
          }

          pubsub.publish(SUB_TRIGGER, {
            entryChanged: {
              type: "REJECT",
              entry: {
                _id: updatedEntry?._id,
                dateUpdated: new Date(),
                entryNumber: updatedEntry?.entryNumber,
                entryKey: updatedEntry?.entryKey,
                playerList: {
                  player1Name:
                    updatedEntry?.player1Entry.firstName +
                    " " +
                    updatedEntry?.player1Entry.lastName,
                  player2Name: updatedEntry?.player2Entry
                    ? updatedEntry?.player2Entry.firstName +
                      " " +
                      updatedEntry?.player2Entry.lastName
                    : null,
                },
                eventName: updatedEntry?.event?.name,
                tournamentName: updatedEntry?.event?.tournament?.name,
                club: updatedEntry?.club,
                isInSoftware: updatedEntry?.isInSoftware,
                isEarlyBird: updatedEntry?.isEarlyBird,
                currentStatus:
                  updatedEntry?.statuses[updatedEntry?.statuses?.length - 1]
                    ?.status || "PENDING",
              },
            },
          });

          await transporter.sendMail({
            from: `"${updatedEntry.event.tournament.name}" <${process.env.SMTP_USER}>`,
            to: [
              updatedEntry.player1Entry.email,
              updatedEntry.player2Entry?.email,
            ]
              .filter(Boolean)
              .join(", "),
            replyTo: process.env.REPLY_TO,
            cc: process.env.CC,
            subject: `Entry Rejected | ${updatedEntry.event.tournament.name}`,
            html: await render(
              createElement(RejectedEmail, {
                entry: updatedEntry,
                event: updatedEntry.event,
                tournament: updatedEntry.event.tournament,
              }),
            ),
          });

          return {
            ok: true,
            message: "Entry rejected successfully",
          };
        } catch (error) {
          throw error;
        }
      },
    ),
    // cancelEntry: compose(
    //   validateAuth({
    //     allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT, Role.LEVELLER],
    //   }),
    // )(
    //   async (
    //     _: any,
    //     args: { input: { _id: string; reason: string } },
    //     ctx: IContext,
    //   ) => {
    //     try {
    //       const entry = await Entry.findById(args.input._id).populate({
    //         path: "event",
    //         populate: { path: "tournament" },
    //       })

    //       if (!entry)
    //         throw new GraphQLError("Entry not found", {
    //           extensions: { code: "NOT_FOUND" },
    //         })

    //       const event = await Event.findById(entry.event._id)
    //       if (!event)
    //         throw new GraphQLError("Event not found", {
    //           extensions: { code: "NOT_FOUND" },
    //         })

    //       const tournament = await Tournament.findById(event.tournament)
    //       if (!tournament)
    //         throw new GraphQLError("Tournament not found", {
    //           extensions: { code: "NOT_FOUND" },
    //         })

    //       const previousStatus =
    //         entry.statuses[entry.statuses.length - 1]?.status || "PENDING"

    //       entry?.set("statuses", [
    //         ...entry.statuses,
    //         {
    //           status: "CANCELLED",
    //           date: new Date(),
    //           by: ctx.user ? ctx.user._id : null,
    //           reason: args.input.reason,
    //         },
    //       ])
    //       await entry?.save()

    //       // Log the cancellation
    //       try {
    //         const Log = logsModel

    //         const player1Name = `${entry.player1Entry.firstName} ${entry.player1Entry.lastName}`
    //         const player2Name = entry.player2Entry
    //           ? `${entry.player2Entry.firstName} ${entry.player2Entry.lastName}`
    //           : null

    //         const eventTypeDisplay =
    //           event.type === "SINGLES" ? "Singles" : "Doubles"
    //         const players = player2Name
    //           ? `${player1Name} & ${player2Name}`
    //           : player1Name

    //         await Log.create({
    //           user: ctx.user._id,
    //           action: `Cancelled ${eventTypeDisplay} entry ${entry.entryNumber} (${players}) for ${tournament.name} - ${event.name}`,
    //           metadata: {
    //             entryNumber: entry.entryNumber,
    //             tournamentName: tournament.name,
    //             eventName: event.name,
    //             eventType: event.type,
    //             player1: player1Name,
    //             player2: player2Name,
    //             previousStatus: previousStatus,
    //             newStatus: "CANCELLED",
    //             cancelledBy: {
    //               userId: ctx.user._id,
    //               email: ctx.user.email,
    //               name: ctx.user.name,
    //             },
    //             cancellationReason: args.input.reason,
    //             notes: "Entry cancelled by user",
    //           },
    //         })

    //         console.log(
    //           `✓ Log created for cancelled entry ${entry.entryNumber} by ${ctx.user.email}`,
    //         )
    //       } catch (logError) {
    //         console.error(
    //           "Failed to create log entry for cancellation:",
    //           logError,
    //         )
    //       }

    //       pubsub.publish(SUB_TRIGGER, {
    //         entryChanged: {
    //           type: "CANCEL",
    //           entry: {
    //             _id: entry._id,
    //             dateUpdated: new Date(),
    //             entryNumber: entry.entryNumber,
    //             entryKey: entry.entryKey,
    //             playerList: {
    //               player1Name: entry.player1Entry.firstName + " " + entry.player1Entry.lastName,
    //               player2Name: entry.player2Entry
    //                 ? entry.player2Entry.firstName + " " + entry.player2Entry.lastName
    //                 : null,
    //             },
    //             eventName: event.name,
    //             tournamentName: tournament.name,
    //             club: entry.club,
    //             isInSoftware: entry.isInSoftware,
    //             isEarlyBird: entry.isEarlyBird,
    //             currentStatus: "CANCELLED",
    //           },
    //         },
    //       })

    //       const jersey = await jerseyModel
    //         .findOne({
    //           player: {
    //             $in: [entry.connectedPlayer1, entry.connectedPlayer2].filter(
    //               Boolean,
    //             ),
    //           },
    //           tournament: entry.event.tournament._id,
    //         })
    //         .populate("player")
    //         .populate("tournament")

    //       if (jersey) {
    //         jersey.statuses.push({
    //           status: JerseyStatus.CANCELLED,
    //           dateUpdated: new Date(),
    //         })
    //         await jersey.save()

    //         try {
    //           const Log = logsModel
    //           await Log.create({
    //             user: ctx.user._id,
    //             action: `Cancelled jersey for cancelled entry ${entry.entryNumber} (${jersey.player.firstName} ${jersey.player.lastName})`,
    //             metadata: {
    //               entryNumber: entry.entryNumber,
    //               jerseyId: jersey._id,
    //               playerName: `${jersey.player.firstName} ${jersey.player.lastName}`,
    //               jerseySize: jersey.size,
    //               cancelledBy: {
    //                 userId: ctx.user._id,
    //                 email: ctx.user.email,
    //                 name: ctx.user.name,
    //               },
    //               cancellationReason: "Entry cancelled",
    //               relatedEntry: entry.entryNumber,
    //             },
    //           })
    //         } catch (jerseyLogError) {
    //           console.error(
    //             "Failed to create jersey cancellation log:",
    //             jerseyLogError,
    //           )
    //         }

    //         const populatedJersey = await jerseyModel
    //           .findById(jersey._id)
    //           .populate("player")
    //           .populate("tournament")
    //           .lean()

    //         if (populatedJersey) {
    //           const jerseyForSubscription = {
    //             ...populatedJersey,
    //             _id: populatedJersey._id.toString(),
    //             playerName: populatedJersey.player
    //               ? `${populatedJersey.player.firstName || ""} ${populatedJersey.player.lastName || ""}`.trim()
    //               : "Unknown Player",
    //             tournamentName:
    //               populatedJersey.tournament?.name || "Unknown Tournament",
    //             currentStatus: JerseyStatus.CANCELLED,
    //             size: populatedJersey.size,
    //           }

    //           pubsub.publish("JERSEY_CHANGED", {
    //             jerseyChanged: {
    //               type: "UPDATE",
    //               jersey: jerseyForSubscription,
    //             },
    //           })
    //         }
    //       }

    //       await transporter.sendMail({
    //         from: `"${tournament.name}" <${process.env.SMTP_USER}>`,
    //         to: [entry.player1Entry.email, entry.player2Entry?.email]
    //           .filter(Boolean)
    //           .join(", "),
    //         replyTo: process.env.REPLY_TO,
    //  cc: process.env.CC,
    //         subject: `Entry Cancelled | ${tournament.name}`,
    //         html: await render(
    //           createElement(CancelledEmail, {
    //             entry,
    //             event,
    //             tournament,
    //           }),
    //         ),
    //       })

    //       return {
    //         ok: true,
    //         message: "Entry cancelled successfully",
    //       }
    //     } catch (error) {
    //       throw error
    //     }
    //   },
    // ),
    cancelEntry: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT, Role.LEVELLER],
      }),
    )(
      async (
        _: any,
        args: { input: { _id: string; reason: string } },
        ctx: IContext,
      ) => {
        try {
          const entry = await Entry.findById(args.input._id).populate({
            path: "event",
            populate: { path: "tournament" },
          });

          if (!entry)
            throw new GraphQLError("Entry not found", {
              extensions: { code: "NOT_FOUND" },
            });

          const event = await Event.findById(entry.event._id);
          if (!event)
            throw new GraphQLError("Event not found", {
              extensions: { code: "NOT_FOUND" },
            });

          const tournament = await Tournament.findById(event.tournament);
          if (!tournament)
            throw new GraphQLError("Tournament not found", {
              extensions: { code: "NOT_FOUND" },
            });

          const previousStatus =
            entry.statuses[entry.statuses.length - 1]?.status || "PENDING";

          entry?.set("statuses", [
            ...entry.statuses,
            {
              status: "CANCELLED",
              date: new Date(),
              by: ctx.user ? ctx.user._id : null,
              reason: args.input.reason,
            },
          ]);
          await entry?.save();

          try {
            const Log = logsModel;

            const player1Name = `${entry.player1Entry.firstName} ${entry.player1Entry.lastName}`;
            const player2Name = entry.player2Entry
              ? `${entry.player2Entry.firstName} ${entry.player2Entry.lastName}`
              : null;

            const eventTypeDisplay =
              event.type === "SINGLES" ? "Singles" : "Doubles";
            const players = player2Name
              ? `${player1Name} & ${player2Name}`
              : player1Name;

            await Log.create({
              user: ctx.user._id,
              action: `Cancelled ${eventTypeDisplay} entry ${entry.entryNumber} (${players}) for ${tournament.name} - ${event.name}`,
              metadata: {
                entryNumber: entry.entryNumber,
                tournamentName: tournament.name,
                eventName: event.name,
                eventType: event.type,
                player1: player1Name,
                player2: player2Name,
                previousStatus: previousStatus,
                newStatus: "CANCELLED",
                cancelledBy: {
                  userId: ctx.user._id,
                  email: ctx.user.email,
                  name: ctx.user.name,
                },
                cancellationReason: args.input.reason,
                notes: "Entry cancelled by user",
              },
            });
          } catch (logError) {
            console.error(
              "Failed to create log entry for cancellation:",
              logError,
            );
          }

          const latestTransaction =
            entry.transactions?.[entry.transactions.length - 1];
          const pendingAmount = latestTransaction?.pendingAmount ?? 0;
          const hasOverpayment = pendingAmount < 0;
          const totalExcess = hasOverpayment ? Math.abs(pendingAmount) : 0;

          const totalPaid =
            entry.transactions
              ?.filter(
                (t: any) =>
                  t.transactionType === "BALANCE_PAYMENT" &&
                  t.amountChanged > 0,
              )
              .reduce(
                (sum: number, t: any) => sum + (t.amountChanged || 0),
                0,
              ) || 0;

          const totalRefundAmount =
            entry.transactions
              ?.filter((t: any) => t.transactionType === "REFUND_PAYMENT")
              .reduce(
                (sum: number, t: any) => sum + Math.abs(t.amountChanged),
                0,
              ) || 0;

          const hasRefunds = totalRefundAmount > 0;

          pubsub.publish(SUB_TRIGGER, {
            entryChanged: {
              type: "CANCEL",
              entry: {
                _id: entry._id,
                dateUpdated: new Date(),
                entryNumber: entry.entryNumber,
                entryKey: entry.entryKey,
                playerList: {
                  player1Name:
                    entry.player1Entry.firstName +
                    " " +
                    entry.player1Entry.lastName,
                  player2Name: entry.player2Entry
                    ? entry.player2Entry.firstName +
                      " " +
                      entry.player2Entry.lastName
                    : null,
                },
                eventName: event.name,
                tournamentName: tournament.name,
                club: entry.club,
                isInSoftware: entry.isInSoftware,
                isEarlyBird: entry.isEarlyBird,
                currentStatus: "CANCELLED",
                hasOverpayment: hasOverpayment,
                totalExcess: totalExcess,
                pendingAmount: pendingAmount,
                totalPaid: totalPaid,
                totalRefundAmount: totalRefundAmount,
                hasRefunds: hasRefunds,
                latestPaymentAmount: 0,
              },
            },
          });

          const playerIds = [
            entry.connectedPlayer1,
            entry.connectedPlayer2,
          ].filter(Boolean);

          if (playerIds.length > 0) {
            const jerseys = await jerseyModel
              .find({
                player: { $in: playerIds },
                tournament: entry.event.tournament._id,
              })
              .populate("player")
              .populate("tournament");

            for (const jersey of jerseys) {
              jersey.statuses.push({
                status: JerseyStatus.CANCELLED,
                dateUpdated: new Date(),
              });
              await jersey.save();

              try {
                const Log = logsModel;
                await Log.create({
                  user: ctx.user._id,
                  action: `Cancelled jersey for cancelled entry ${entry.entryNumber} (${jersey.player.firstName} ${jersey.player.lastName})`,
                  metadata: {
                    entryNumber: entry.entryNumber,
                    jerseyId: jersey._id,
                    playerName: `${jersey.player.firstName} ${jersey.player.lastName}`,
                    jerseySize: jersey.size,
                    cancelledBy: {
                      userId: ctx.user._id,
                      email: ctx.user.email,
                      name: ctx.user.name,
                    },
                    cancellationReason: "Entry cancelled",
                    relatedEntry: entry.entryNumber,
                  },
                });
              } catch (jerseyLogError) {
                console.error(
                  "Failed to create jersey cancellation log:",
                  jerseyLogError,
                );
              }

              const populatedJersey = await jerseyModel
                .findById(jersey._id)
                .populate("player")
                .populate("tournament")
                .lean();

              if (populatedJersey) {
                const jerseyForSubscription = {
                  ...populatedJersey,
                  _id: populatedJersey._id.toString(),
                  playerName: populatedJersey.player
                    ? `${populatedJersey.player.firstName || ""} ${populatedJersey.player.lastName || ""}`.trim()
                    : "Unknown Player",
                  tournamentName:
                    populatedJersey.tournament?.name || "Unknown Tournament",
                  currentStatus: JerseyStatus.CANCELLED,
                  size: populatedJersey.size,
                };

                pubsub.publish("JERSEY_CHANGED", {
                  jerseyChanged: {
                    type: "UPDATE",
                    jersey: jerseyForSubscription,
                  },
                });
              }
            }
          }

          await transporter.sendMail({
            from: `"${tournament.name}" <${process.env.SMTP_USER}>`,
            to: [entry.player1Entry.email, entry.player2Entry?.email]
              .filter(Boolean)
              .join(", "),
            replyTo: process.env.REPLY_TO,
            cc: process.env.CC,
            subject: `Entry Cancelled | ${tournament.name}`,
            html: await render(
              createElement(CancelledEmail, {
                entry,
                event,
                tournament,
              }),
            ),
          });

          return {
            ok: true,
            message: "Entry cancelled successfully",
          };
        } catch (error) {
          throw error;
        }
      },
    ),
  },
  Subscription: {
    entryChanged: {
      subscribe: () => pubsub.asyncIterableIterator(SUB_TRIGGER),
    },
  },
};

export default entryResolvers;
