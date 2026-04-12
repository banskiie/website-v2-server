import { type IRefundInput } from "../../types/refund.interface.js";
import Refund from "../../models/refund.model.js";
import { Role } from "../../types/user.interface.js";
import {
  compose,
  validateAuth,
  validateInput,
} from "../../helpers/validate.js";
import { GraphQLError } from "graphql";
import type {
  IContext,
  IDataTableInput,
} from "../../types/shared.interface.js";
import { endOfDay, startOfDay } from "date-fns";
import { fromCursor, toCursor } from "../../helpers/cursor.js";
import { Types, type PipelineStage } from "mongoose";
import Entry from "../../models/entry.model.js";
import { pubsub } from "../../conf/pubsub.js";
import { transporter } from "../../lib/mailer.js";
import { render } from "@react-email/components";
import { createElement } from "react";
import type { ITournament } from "../../types/tournament.interface.js";
import RefundEmail from "../../../emails/refund-email.js";
import {
  CreateRefundSchema,
  UpdateRefundSchema,
} from "../../validators/refund.validator.js";
import logsModel from "../../models/logs.model.js";
import { EntryStatus, TransactionType } from "../../types/entry.interface.js";
import paymentModel from "../../models/payment.model.js";
import { PaymentStatus } from "../../types/payment.interface.js";
import { enrichPaymentForSubscription } from "./payment.resolver.js";

const SUB_TRIGGER = "REFUND_CHANGED";

const refundResolvers = {
  Query: {
    refund: compose(
      validateAuth({
        allowedRoles: [
          Role.ADMIN,
          Role.ORGANIZER,
          Role.SUPPORT,
          Role.ACCOUNTING,
        ],
      }),
    )(async (_: any, args: { _id: string }) => {
      try {
        const refund = await Refund.findById(args._id)
          .populate({
            path: "entryList",
            model: "Entry",
            populate: {
              path: "player1Entry player2Entry",
            },
          })
          .populate([
            {
              path: "uploadedBy",
              model: "User",
            },
            {
              path: "remarks.by",
              model: "User",
            },
          ]);

        if (!refund)
          throw new GraphQLError("Refund not found", {
            extensions: { code: "NOT_FOUND" },
          });

        return refund;
      } catch (error) {
        throw error;
      }
    }),

    refunds: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
      }),
    )(
      async (
        _: any,
        { first = 10, after, search, filter, sort }: IDataTableInput,
      ) => {
        try {
          const matchStage: Record<string, any> = {};

          // Handle global search
          if (search)
            matchStage.$or = [
              { payerName: { $regex: search, $options: "i" } },
              { referenceNumber: { $regex: search, $options: "i" } },
              { method: { $regex: search, $options: "i" } },
              {
                "entryList.entry.entryNumber": {
                  $regex: search,
                  $options: "i",
                },
              },
            ];

          // Handle filters
          if (filter && filter.length)
            matchStage.$and = filter.map(({ key, value, type }) => {
              switch (type) {
                case "TEXT":
                  return { [key]: { $regex: value, $options: "i" } };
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
                  const [start, end] = value
                    .split(",")
                    .map((date) => new Date(date));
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
            if (type !== "refund") throw new Error("Invalid cursor");
            matchStage._id = {
              // If sort is provided, use it to determine the direction of pagination
              ...(sort && sort?.order === "ASC"
                ? { $gt: new Types.ObjectId(id) }
                : { $lt: new Types.ObjectId(id) }),
            };
          }

          const pipeline: PipelineStage[] = [
            {
              $lookup: {
                from: "entries",
                localField: "entryList",
                foreignField: "_id",
                as: "entryDocs",
              },
            },
            {
              $addFields: {
                entries: {
                  $reduce: {
                    input: "$entryDocs.entryNumber",
                    initialValue: "",
                    in: {
                      $cond: [
                        { $eq: ["$$value", ""] },
                        "$$this",
                        { $concat: ["$$value", ", ", "$$this"] },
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
                  : { _id: -1 }), // Default to sorting by latest _id if no sort is provided
              },
            },
            { $limit: first + 1 },
            {
              $project: {
                _id: 1,
                payerName: 1,
                referenceNumber: 1,
                amount: 1,
                method: 1,
                refundDate: 1,
                entries: 1,
              },
            },
          ];

          // Fetch from DB
          let data = await Refund.aggregate(pipeline);

          const edges = data.slice(0, first).map((edge) => ({
            node: edge,
            // Encode the cursor
            cursor: toCursor("refund", edge._id.toString()),
          }));

          // Get total count (remove id and count all documents that match other criteria)
          const total = await Refund.aggregate([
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

    checkDuplicateReferenceRefund: compose(
      validateAuth({
        allowedRoles: [
          Role.ADMIN,
          Role.ORGANIZER,
          Role.SUPPORT,
          Role.ACCOUNTING,
        ],
      }),
    )(async (_: any, args: { referenceNumber: string }) => {
      try {
        const refunds = await Refund.find({
          referenceNumber: args.referenceNumber,
        })
          .populate({
            path: "entryList",
            model: "Entry",
            select: "entryNumber",
          })
          .limit(5); // Limit to 5 results max

        return refunds;
      } catch (error) {
        throw error;
      }
    }),
  },

  Mutation: {
    // Old
    //     createRefund: compose(validateInput(CreateRefundSchema))(
    //   async (_: any, args: { input: IRefundInput }, ctx: IContext) => {
    //     try {
    //       const entries = await Entry.find({
    //         entryNumber: { $in: args.input.entryList },
    //       }).populate([
    //         {
    //           path: "event",
    //           populate: { path: "tournament" },
    //         },
    //         {
    //           path: "player1Entry player2Entry",
    //         },
    //       ]);

    //       if (!entries.length) {
    //         throw new GraphQLError("No entries found", {
    //           extensions: { code: "NOT_FOUND" },
    //         });
    //       }

    //       interface EntryData {
    //         entry: (typeof entries)[0];
    //         currentPendingAmount: number;
    //         totalPaid: number;
    //         refundableAmount: number;
    //         eventPrice: number;
    //         hasExcess: boolean;
    //         excessAmount: number;
    //         paidAmount: number;
    //         verifiedPayments: Array<{
    //           paymentId: string;
    //           amount: number;
    //           date: Date;
    //         }>;
    //       }

    //       let totalRefundableAmount = 0;
    //       const entriesData: EntryData[] = [];

    //       for (const entry of entries) {
    //         const lastTransaction =
    //           entry.transactions?.[entry.transactions.length - 1];
    //         const currentPendingAmount = lastTransaction?.pendingAmount || 0;

    //         const totalPaid =
    //           entry.transactions
    //             ?.filter(
    //               (t) =>
    //                 t.transactionType === TransactionType.BALANCE_PAYMENT &&
    //                 t.amountChanged > 0,
    //             )
    //             .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0;

    //         const refundableAmount = totalPaid - currentPendingAmount;

    //         const hasExcess = currentPendingAmount < 0;
    //         const excessAmount = hasExcess ? Math.abs(currentPendingAmount) : 0;

    //         const eventPrice =
    //           entry.event.type === "DOUBLES"
    //             ? entry.isEarlyBird
    //               ? (entry.event.earlyBirdPricePerPlayer || 0) * 2
    //               : (entry.event.pricePerPlayer || 0) * 2
    //             : entry.isEarlyBird
    //               ? entry.event.earlyBirdPricePerPlayer || 0
    //               : entry.event.pricePerPlayer || 0;

    //         const allPayments = await paymentModel.find({
    //           "entryList.entry": entry._id,
    //         });

    //         const verifiedPayments = allPayments
    //           .filter((p) => {
    //             const latestStatus = p.statuses[p.statuses.length - 1]?.status;
    //             return latestStatus === PaymentStatus.VERIFIED;
    //           })
    //           .map((p) => ({
    //             paymentId: p._id.toString(),
    //             amount: p.amount,
    //             date: p.paymentDate,
    //           }))
    //           .sort(
    //             (a, b) =>
    //               new Date(b.date).getTime() - new Date(a.date).getTime(),
    //           ); // newest first

    //         // if (refundableAmount > 0) {
    //         //   totalRefundableAmount += refundableAmount;
    //         //   entriesData.push({
    //         //     entry,
    //         //     currentPendingAmount,
    //         //     totalPaid,
    //         //     refundableAmount,
    //         //     eventPrice,
    //         //     hasExcess,
    //         //     excessAmount,
    //         //     paidAmount: totalPaid - excessAmount,
    //         //     verifiedPayments,
    //         //   });
    //         // }
    //         const isCancelled = entry.statuses?.some(
    //           (s) => s.status === "CANCELLED",
    //         );

    //         if (refundableAmount > 0 || isCancelled) {
    //           totalRefundableAmount += refundableAmount;
    //           entriesData.push({
    //             entry,
    //             currentPendingAmount,
    //             totalPaid,
    //             refundableAmount: isCancelled ? totalPaid : refundableAmount,
    //             eventPrice,
    //             hasExcess,
    //             excessAmount,
    //             paidAmount: totalPaid - excessAmount,
    //             verifiedPayments,
    //           });
    //         }
    //       }

    //       if (entriesData.length === 0) {
    //         throw new GraphQLError(
    //           "No refundable amount available for selected entries",
    //           {
    //             extensions: { code: "INVALID_OPERATION" },
    //           },
    //         );
    //       }

    //       const refund = await Refund.create({
    //         ...args.input,
    //         entryList: entries.map((e) => e._id),
    //         uploadedBy: ctx.user?._id,
    //       });
    //       let remainingAmount = args.input.amount;
    //       const updatedEntries: typeof entries = [];

    //       for (let i = 0; i < entriesData.length; i++) {
    //         const {
    //           entry,
    //           currentPendingAmount,
    //           refundableAmount,
    //           totalPaid,
    //           eventPrice,
    //           hasExcess,
    //           excessAmount,
    //           verifiedPayments,
    //         }: any = entriesData[i];

    //         let entryRefundAmount = 0;

    //         if (i === entriesData.length - 1) {
    //           entryRefundAmount = Number(remainingAmount.toFixed(2));
    //         } else {
    //           entryRefundAmount = Number(
    //             Math.min(
    //               (refundableAmount / totalRefundableAmount) *
    //               args.input.amount,
    //               refundableAmount,
    //               remainingAmount,
    //             ).toFixed(2),
    //           );
    //         }

    //         if (entryRefundAmount <= 0) continue;

    //         const currentEntry = await Entry.findById(entry._id).select(
    //           "statuses",
    //         );
    //         const lastStatus =
    //           currentEntry?.statuses?.[currentEntry.statuses.length - 1]
    //             ?.status;
    //         const isCancelled = lastStatus === EntryStatus.CANCELLED;

    //         let remainingRefund = entryRefundAmount;
    //         const refundAllocation: Array<{
    //           paymentId: string;
    //           amount: number;
    //         }> = [];

    //         for (const vp of verifiedPayments) {
    //           if (remainingRefund <= 0) break;

    //           const amountFromThisPayment = Math.min(
    //             remainingRefund,
    //             vp.amount,
    //           );
    //           refundAllocation.push({
    //             paymentId: vp.paymentId,
    //             amount: amountFromThisPayment,
    //           });

    //           remainingRefund -= amountFromThisPayment;
    //         }

    //         const netPaidAfterRefund = totalPaid - entryRefundAmount;

    //         const remainsFullyPaid = netPaidAfterRefund >= eventPrice;

    //         let newPendingAmount: number;
    //         let refundAppliedToExcess = 0;
    //         let excessAfterRefund = 0;
    //         let overRefundAmount = 0;

    //         // ============= FIXED: Handle CANCELLED entries properly =============
    //         if (isCancelled) {
    //           // For cancelled entries, the entire paid amount should be refundable
    //           // Calculate how much of this refund goes to each verified payment
    //           const cancelledRefundAllocation: Array<{
    //             paymentId: string;
    //             amount: number;
    //           }> = [];

    //           let remainingForCancelled = entryRefundAmount;
    //           for (const vp of verifiedPayments) {
    //             if (remainingForCancelled <= 0) break;

    //             const amountFromThisPayment = Math.min(
    //               remainingForCancelled,
    //               vp.amount,
    //             );
    //             cancelledRefundAllocation.push({
    //               paymentId: vp.paymentId,
    //               amount: amountFromThisPayment,
    //             });
    //             remainingForCancelled -= amountFromThisPayment;
    //           }

    //           // Add REFUND_PAYMENT transactions for each payment
    //           const refundTimestamp = new Date();
    //           for (const allocation of cancelledRefundAllocation) {
    //             await Entry.findByIdAndUpdate(entry._id, {
    //               $push: {
    //                 transactions: {
    //                   transactionId: allocation.paymentId,
    //                   transactionType: TransactionType.REFUND_PAYMENT,
    //                   pendingAmount: 0,  // ← CHANGE: Set to 0 instead of -excessAmount
    //                   amountChanged: -allocation.amount,
    //                   transactionDate: refundTimestamp,
    //                 },
    //               },
    //             });
    //           }

    //           // Calculate the new pending amount after refund
    //           // Get all REFUND_PAYMENT transactions for this entry
    //           const totalRefundedAmount = entry.transactions
    //             ?.filter(t => t.transactionType === TransactionType.REFUND_PAYMENT)
    //             .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

    //           // Add current refund amount
    //           const newTotalRefunded = totalRefundedAmount + entryRefundAmount;

    //           // If fully refunded, newPendingAmount should be 0
    //           // If partially refunded, newPendingAmount should be positive (remaining amount to refund)
    //           newPendingAmount = Math.max(0, totalPaid - newTotalRefunded);

    //           // Add status update for the refund
    //           const isNowFullyRefunded = newTotalRefunded >= totalPaid;

    //           await Entry.findByIdAndUpdate(entry._id, {
    //             $push: {
    //               statuses: {
    //                 status: isNowFullyRefunded ? EntryStatus.CANCELLED : EntryStatus.CANCELLED,
    //                 date: refundTimestamp,
    //                 by: ctx.user?._id,
    //                 reason: `Refund of ₱${entryRefundAmount.toFixed(2)} processed for cancelled entry. Total paid: ₱${totalPaid.toFixed(2)}. Total refunded: ₱${newTotalRefunded.toFixed(2)}. Remaining: ₱${newPendingAmount.toFixed(2)}. Refund Ref: ${refund.referenceNumber}`,
    //               },
    //             },
    //           });

    //           // Update or add a BALANCE_PAYMENT transaction to reflect the current state
    //           // This is crucial for the frontend to display correct remaining amount
    //           const existingBalanceTx = entry.transactions?.find(
    //             t => t.transactionType === TransactionType.BALANCE_PAYMENT
    //           );

    //           if (existingBalanceTx) {
    //             // Update existing BALANCE_PAYMENT transaction
    //             await Entry.updateOne(
    //               { _id: entry._id, "transactions.transactionId": existingBalanceTx.transactionId },
    //               {
    //                 $set: {
    //                   "transactions.$.pendingAmount": newPendingAmount,
    //                   "transactions.$.amountChanged": totalPaid - newTotalRefunded,
    //                   "transactions.$.transactionDate": refundTimestamp,
    //                 },
    //               }
    //             );
    //           } else if (newPendingAmount !== totalPaid) {
    //             await Entry.findByIdAndUpdate(entry._id, {
    //               $push: {
    //                 transactions: {
    //                   transactionId: refund._id.toString(),
    //                   transactionType: TransactionType.BALANCE_PAYMENT,
    //                   pendingAmount: newPendingAmount,
    //                   amountChanged: totalPaid - newTotalRefunded,
    //                   transactionDate: refundTimestamp,
    //                 },
    //               },
    //             });
    //           }

    //           overRefundAmount = 0;
    //           refundAppliedToExcess = 0;
    //           excessAfterRefund = excessAmount;
    //         }
    //         // ============= END OF CANCELLED HANDLING =============
    //         else if (hasExcess) {
    //           // NORMAL STATUS WITH EXCESS - First apply to excess, then to balance
    //           refundAppliedToExcess = Math.min(entryRefundAmount, excessAmount);

    //           const refundAfterExcess =
    //             entryRefundAmount - refundAppliedToExcess;

    //           newPendingAmount = Number(
    //             (
    //               currentPendingAmount +
    //               refundAppliedToExcess +
    //               refundAfterExcess
    //             ).toFixed(2),
    //           );
    //           overRefundAmount = refundAfterExcess;

    //           excessAfterRefund = Math.max(
    //             0,
    //             excessAmount - refundAppliedToExcess,
    //           );
    //         } else {
    //           newPendingAmount = Number(
    //             (currentPendingAmount + entryRefundAmount).toFixed(2),
    //           );
    //           overRefundAmount = entryRefundAmount;
    //         }

    //         const isOverRefund = newPendingAmount > 0;

    //         let newEntryStatus: EntryStatus;

    //         if (isCancelled) {
    //           newEntryStatus = EntryStatus.CANCELLED;
    //         } else if (remainsFullyPaid) {
    //           // Entry was VERIFIED and still fully paid after refund
    //           newEntryStatus = EntryStatus.VERIFIED;
    //         } else if (netPaidAfterRefund === 0) {
    //           newEntryStatus = EntryStatus.PAYMENT_PENDING;
    //         } else if (
    //           netPaidAfterRefund < eventPrice &&
    //           netPaidAfterRefund > 0
    //         ) {
    //           newEntryStatus = EntryStatus.PAYMENT_PARTIALLY_PAID;
    //         } else {
    //           newEntryStatus = EntryStatus.PAYMENT_PAID;
    //         }

    //         const refundTimestamp = new Date();
    //         const balanceTimestamp = new Date(refundTimestamp.getTime() + 1000);

    //         // Only add REFUND_PAYMENT transactions if not already added in cancelled block
    //         if (!isCancelled) {
    //           for (const allocation of refundAllocation) {
    //             await Entry.findByIdAndUpdate(entry._id, {
    //               $push: {
    //                 transactions: {
    //                   transactionId: allocation.paymentId,
    //                   transactionType: TransactionType.REFUND_PAYMENT,
    //                   pendingAmount: newPendingAmount,
    //                   amountChanged: -allocation.amount,
    //                   transactionDate: refundTimestamp,
    //                 },
    //               },
    //             });
    //           }
    //         }

    //         // Add status update if not cancelled (already added above for cancelled)
    //         if (!isCancelled) {
    //           await Entry.findByIdAndUpdate(entry._id, {
    //             $push: {
    //               statuses: {
    //                 status: newEntryStatus,
    //                 date: refundTimestamp,
    //                 by: ctx.user?._id,
    //                 reason: `Refund of ₱${entryRefundAmount.toFixed(2)} processed from ${refundAllocation.length} verified payment(s). ${remainsFullyPaid ? "Entry remains fully paid." : ""} Refund Ref: ${refund.referenceNumber}`,
    //               },
    //             },
    //           });
    //         }

    //         if (isOverRefund && overRefundAmount > 0 && !isCancelled) {
    //           const entryWithTransactions = await Entry.findById(
    //             entry._id,
    //           ).select("transactions");

    //           let latestBalanceTxId = refund._id.toString();
    //           let originalAmountChanged = 0;

    //           if (entryWithTransactions && entryWithTransactions.transactions) {
    //             const balanceTransactions = entryWithTransactions.transactions
    //               .filter(
    //                 (t) =>
    //                   t.transactionType === TransactionType.BALANCE_PAYMENT,
    //               )
    //               .sort(
    //                 (a, b) =>
    //                   new Date(b.transactionDate).getTime() -
    //                   new Date(a.transactionDate).getTime(),
    //               );

    //             if (balanceTransactions.length > 0) {
    //               const latestTransaction = balanceTransactions[0];
    //               if (latestTransaction) {
    //                 latestBalanceTxId = latestTransaction.transactionId;
    //                 originalAmountChanged = latestTransaction.amountChanged;
    //               }
    //             }
    //           }

    //           let pendAmount = newPendingAmount;
    //           let balanceAmounts = 0;

    //           const updateObject: any = {
    //             $push: {
    //               transactions: {
    //                 transactionId: latestBalanceTxId,
    //                 transactionType: TransactionType.BALANCE_PAYMENT,
    //                 pendingAmount: pendAmount,
    //                 amountChanged: balanceAmounts,
    //                 transactionDate: balanceTimestamp,
    //               },
    //             },
    //           };

    //           if (!isCancelled) {
    //             if (!updateObject.$push.statuses) {
    //               updateObject.$push.statuses = [];
    //             }
    //             updateObject.$push.statuses.push({
    //               status: newEntryStatus,
    //               date: balanceTimestamp,
    //               by: ctx.user?._id,
    //               reason: `Refund of ₱${entryRefundAmount.toFixed(2)} processed. ${remainsFullyPaid ? "Entry remains fully paid." : `New balance due: ₱${Math.max(0, eventPrice - netPaidAfterRefund).toFixed(2)}`} Refund Ref: ${refund.referenceNumber}`,
    //             });
    //           }

    //           await Entry.findByIdAndUpdate(entry._id, updateObject);
    //         }

    //         // Fetch the fully updated entry
    //         const fullyUpdatedEntry = await Entry.findById(entry._id).populate([
    //           {
    //             path: "event",
    //             populate: { path: "tournament" },
    //           },
    //           {
    //             path: "player1Entry player2Entry",
    //           },
    //         ]);

    //         if (fullyUpdatedEntry) {
    //           // Sort transactions by date
    //           if (fullyUpdatedEntry.transactions) {
    //             fullyUpdatedEntry.transactions.sort(
    //               (a, b) =>
    //                 new Date(a.transactionDate).getTime() -
    //                 new Date(b.transactionDate).getTime(),
    //             );
    //           }
    //           updatedEntries.push(fullyUpdatedEntry);
    //         }

    //         remainingAmount = Number(
    //           (remainingAmount - entryRefundAmount).toFixed(2),
    //         );
    //       }

    //       // Update payment records after refund
    //       try {
    //         const affectedPaymentIds = new Set<string>();

    //         for (const entry of entries) {
    //           const paymentTx =
    //             entry.transactions?.filter(
    //               (t) => t.transactionType === TransactionType.BALANCE_PAYMENT,
    //             ) || [];

    //           paymentTx.forEach((tx) => {
    //             if (tx.transactionId) {
    //               affectedPaymentIds.add(tx.transactionId);
    //             }
    //           });
    //         }

    //         for (const paymentId of affectedPaymentIds) {
    //           const payment = await paymentModel.findById(paymentId);
    //           if (!payment) continue;

    //           let totalRefunded = 0;
    //           for (const entry of entries) {
    //             const entryRefunds =
    //               entry.transactions?.filter(
    //                 (t) =>
    //                   t.transactionId === paymentId &&
    //                   t.transactionType === TransactionType.REFUND_PAYMENT,
    //               ) || [];

    //             totalRefunded += entryRefunds.reduce(
    //               (sum, t) => sum + Math.abs(t.amountChanged),
    //               0,
    //             );
    //           }

    //           if (totalRefunded >= payment.amount) {
    //             payment.statuses.push({
    //               status: PaymentStatus.REFUNDED,
    //               date: new Date(),
    //               by: ctx.user,
    //               reason: `Full refund processed via refund ${refund.referenceNumber}`,
    //             });
    //             await payment.save();

    //             pubsub.publish("PAYMENT_CHANGED", {
    //               paymentChanged: {
    //                 type: "UPDATE",
    //                 payment: {
    //                   _id: payment._id,
    //                   payerName: payment.payerName,
    //                   referenceNumber: payment.referenceNumber,
    //                   amount: payment.amount,
    //                   method: payment.method,
    //                   paymentDate: payment.paymentDate,
    //                   currentStatus: PaymentStatus.REFUNDED,
    //                   entries: entries.map((e) => e.entryNumber).join(", "),
    //                 },
    //               },
    //             });
    //           } else if (totalRefunded > 0) {
    //             payment.remarks = payment.remarks || [];
    //             payment.remarks.push({
    //               remark: `Partial refund of ₱${totalRefunded.toLocaleString()} processed via refund ${refund.referenceNumber}`,
    //               date: new Date(),
    //               by: ctx.user,
    //             });
    //             await payment.save();

    //             pubsub.publish("PAYMENT_CHANGED", {
    //               paymentChanged: {
    //                 type: "UPDATE",
    //                 payment: {
    //                   _id: payment._id,
    //                   payerName: payment.payerName,
    //                   referenceNumber: payment.referenceNumber,
    //                   amount: payment.amount,
    //                   method: payment.method,
    //                   paymentDate: payment.paymentDate,
    //                   currentStatus:
    //                     payment.statuses[payment.statuses.length - 1]?.status ||
    //                     PaymentStatus.VERIFIED,
    //                   entries: entries.map((e) => e.entryNumber).join(", "),
    //                 },
    //               },
    //             });
    //           }
    //         }
    //       } catch (paymentUpdateError) {
    //         console.error(
    //           "Failed to update payment records after refund:",
    //           paymentUpdateError,
    //         );
    //       }

    //       try {
    //         const entryNumbers = entries.map((e) => e.entryNumber).join(", ");
    //         await logsModel.create({
    //           user: ctx.user?._id,
    //           action: `Processed refund of ₱${args.input.amount.toFixed(2)} for entries: ${entryNumbers}`,
    //           metadata: {
    //             refundId: refund._id,
    //             refundReference: refund.referenceNumber,
    //             refundAmount: args.input.amount,
    //             entryNumbers: entries.map((e) => e.entryNumber),
    //             reason: args.input.remarks || "No reason provided",
    //             processedBy: {
    //               userId: ctx.user?._id,
    //               email: ctx.user?.email,
    //               name: ctx.user?.name,
    //             },
    //           },
    //         });
    //       } catch (logError) {
    //         console.error("Failed to create refund log:", logError);
    //       }

    //       pubsub.publish(SUB_TRIGGER, {
    //         refundChanged: {
    //           type: "CREATE",
    //           refund: {
    //             _id: refund._id,
    //             payerName: refund.payerName,
    //             referenceNumber: refund.referenceNumber,
    //             amount: refund.amount,
    //             method: refund.method,
    //             refundDate: refund.refundDate,
    //             entries: entries.map((e) => e.entryNumber).join(", "),
    //           },
    //         },
    //       });

    //       for (const updatedEntry of updatedEntries) {
    //         const latestTransaction =
    //           updatedEntry.transactions?.[updatedEntry.transactions.length - 1];
    //         const pendingAmount = latestTransaction?.pendingAmount ?? 0;
    //         const hasOverpayment = pendingAmount < 0;
    //         const hasOverRefund = pendingAmount > 0;
    //         const totalExcess = hasOverpayment ? Math.abs(pendingAmount) : 0;
    //         const totalOverRefund = hasOverRefund ? pendingAmount : 0;
    //         const currentStatus =
    //           updatedEntry.statuses?.[updatedEntry.statuses.length - 1]?.status;

    //         const totalPaid =
    //           updatedEntry.transactions
    //             ?.filter(
    //               (t) =>
    //                 t.transactionType === TransactionType.BALANCE_PAYMENT &&
    //                 t.amountChanged > 0,
    //             )
    //             .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0;

    //         const totalRefundAmount =
    //           updatedEntry.transactions
    //             ?.filter(
    //               (t) => t.transactionType === TransactionType.REFUND_PAYMENT,
    //             )
    //             .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

    //         const hasRefunds = totalRefundAmount > 0;

    //         // ADD THIS: Calculate remaining principal for cancelled entries
    //         const remainingPrincipal = totalPaid - totalRefundAmount;
    //         const isFullyRefunded = currentStatus === "CANCELLED" && remainingPrincipal === 0;

    //         const latestPaymentAmount =
    //           updatedEntry.transactions
    //             ?.filter(
    //               (t) =>
    //                 t.transactionType === TransactionType.BALANCE_PAYMENT &&
    //                 t.amountChanged > 0,
    //             )
    //             .sort(
    //               (a, b) =>
    //                 new Date(b.transactionDate).getTime() -
    //                 new Date(a.transactionDate).getTime(),
    //             )[0]?.amountChanged || 0;

    //         pubsub.publish("ENTRY_CHANGED", {
    //           entryChanged: {
    //             type: "REFUND",
    //             entry: {
    //               _id: updatedEntry._id,
    //               dateUpdated: new Date(),
    //               entryNumber: updatedEntry.entryNumber,
    //               entryKey: updatedEntry.entryKey,
    //               playerList: {
    //                 player1Name: `${updatedEntry.player1Entry.firstName} ${updatedEntry.player1Entry.lastName}`,
    //                 player2Name: updatedEntry.player2Entry
    //                   ? `${updatedEntry.player2Entry.firstName} ${updatedEntry.player2Entry.lastName}`
    //                   : null,
    //               },
    //               eventName: updatedEntry.event.name,
    //               tournamentName: updatedEntry.event.tournament.name,
    //               club: updatedEntry.club,
    //               isInSoftware: updatedEntry.isInSoftware,
    //               isEarlyBird: updatedEntry.isEarlyBird,
    //               currentStatus: currentStatus || EntryStatus.PENDING,
    //               hasOverpayment: hasOverpayment,
    //               totalExcess: totalExcess,
    //               pendingAmount: pendingAmount,
    //               totalPaid: totalPaid,
    //               totalRefundAmount: totalRefundAmount,
    //               hasRefunds: hasRefunds,
    //               latestPaymentAmount: latestPaymentAmount,
    //               remainingPrincipal: remainingPrincipal,
    //               isFullyRefunded: isFullyRefunded,
    //             },
    //           },
    //         });
    //       }

    //       // Send email asynchronously
    //       Promise.resolve()
    //         .then(async () => {
    //           try {
    //             const tournament = entries[0]?.event?.tournament as
    //               | ITournament
    //               | undefined;
    //             if (!tournament) {
    //               console.error(
    //                 "Tournament not found for refund email notification",
    //               );
    //               return;
    //             }

    //             const allEmails = entries
    //               .flatMap((entry) => [
    //                 entry.player1Entry.email,
    //                 entry.player2Entry?.email,
    //               ])
    //               .filter((email): email is string => !!email);

    //             const uniqueEmails = [...new Set(allEmails)];

    //             if (uniqueEmails.length === 0) {
    //               console.error(
    //                 "No valid email addresses found for refund notification",
    //               );
    //               return;
    //             }

    //             await transporter.sendMail({
    //               from: `"${tournament.name}" <${process.env.SMTP_USER}>`,
    //               to: uniqueEmails.join(", "),
    //               replyTo: [process.env.REPLY_TO, "badmintonchallenge@c-one.ph"].filter(Boolean).join(", "),
    //               cc: [process.env.CC, "courts.accounting@c-one.ph"].join(", "),
    //               subject: `${tournament.name} | Refund Processed`,
    //               html: await render(
    //                 createElement(RefundEmail, {
    //                   refund,
    //                   entries,
    //                   tournament,
    //                 }),
    //               ),
    //               attachments: [
    //                 {
    //                   filename: "refund.png",
    //                   path: args.input.proofOfRefundURL,
    //                   cid: "logo", // 👈 important
    //                 },
    //               ],
    //             });
    //           } catch (emailError) {
    //             console.error("Failed to send refund email:", emailError);

    //             try {
    //               await logsModel.create({
    //                 user: ctx.user?._id || null,
    //                 action: `Failed to send email for refund ${refund.referenceNumber}`,
    //                 metadata: {
    //                   refundId: refund._id,
    //                   refundReference: refund.referenceNumber,
    //                   error:
    //                     emailError instanceof Error
    //                       ? emailError.message
    //                       : String(emailError),
    //                   entries: entries.map((e) => e.entryNumber).join(", "),
    //                 },
    //               });
    //             } catch (logError) {
    //               console.error("Failed to log email error:", logError);
    //             }
    //           }
    //         })
    //         .catch((error) => {
    //           console.error(
    //             "Unhandled error in refund email sending promise:",
    //             error,
    //           );
    //         });

    //       return {
    //         ok: true,
    //         message: `Refund of ₱${args.input.amount.toFixed(2)} successfully processed for ${entries.length} entr${entries.length > 1 ? "ies" : "y"}.`,
    //       };
    //     } catch (error) {
    //       console.error("=== Refund failed ===");
    //       console.error("Error:", error);

    //       try {
    //         await logsModel.create({
    //           user: ctx.user?._id || null,
    //           action: `Refund failed for entries: ${args.input.entryList?.join(", ") || "unknown"}`,
    //           metadata: {
    //             error: error instanceof Error ? error.message : String(error),
    //             refundAmount: args.input.amount,
    //             entryNumbers: args.input.entryList,
    //             attemptedBy: ctx.user
    //               ? {
    //                 userId: ctx.user._id,
    //                 email: ctx.user.email,
    //                 name: ctx.user.name,
    //               }
    //               : null,
    //           },
    //         });
    //       } catch (logError) {
    //         console.error("Failed to create error log:", logError);
    //       }

    //       throw error;
    //     }
    //   },
    // ),

    // March 11, 2026
    // createRefund: compose(validateInput(CreateRefundSchema))(
    //   async (_: any, args: { input: IRefundInput }, ctx: IContext) => {
    //     try {
    //       const entries = await Entry.find({
    //         entryNumber: { $in: args.input.entryList },
    //       }).populate([
    //         {
    //           path: "event",
    //           populate: { path: "tournament" },
    //         },
    //         {
    //           path: "player1Entry player2Entry",
    //         },
    //       ]);

    //       if (!entries.length) {
    //         throw new GraphQLError("No entries found", {
    //           extensions: { code: "NOT_FOUND" },
    //         });
    //       }

    //       interface EntryData {
    //         entry: (typeof entries)[0];
    //         currentPendingAmount: number;
    //         totalPaid: number;
    //         refundableAmount: number;
    //         eventPrice: number;
    //         hasExcess: boolean;
    //         excessAmount: number;
    //         paidAmount: number;
    //         verifiedPayments: Array<{
    //           paymentId: string;
    //           amount: number;
    //           date: Date;
    //         }>;
    //       }

    //       let totalRefundableAmount = 0;
    //       const entriesData: EntryData[] = [];

    //       for (const entry of entries) {
    //         const lastTransaction =
    //           entry.transactions?.[entry.transactions.length - 1];
    //         const currentPendingAmount = lastTransaction?.pendingAmount || 0;

    //         const totalPaid =
    //           entry.transactions
    //             ?.filter(
    //               (t) =>
    //                 t.transactionType === TransactionType.BALANCE_PAYMENT &&
    //                 t.amountChanged > 0,
    //             )
    //             .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0;

    //         const refundableAmount = totalPaid - currentPendingAmount;

    //         const hasExcess = currentPendingAmount < 0;
    //         const excessAmount = hasExcess ? Math.abs(currentPendingAmount) : 0;

    //         const eventPrice =
    //           entry.event.type === "DOUBLES"
    //             ? entry.isEarlyBird
    //               ? (entry.event.earlyBirdPricePerPlayer || 0) * 2
    //               : (entry.event.pricePerPlayer || 0) * 2
    //             : entry.isEarlyBird
    //               ? entry.event.earlyBirdPricePerPlayer || 0
    //               : entry.event.pricePerPlayer || 0;

    //         const allPayments = await paymentModel.find({
    //           "entryList.entry": entry._id,
    //         });

    //         const verifiedPayments = allPayments
    //           .filter((p) => {
    //             const latestStatus = p.statuses[p.statuses.length - 1]?.status;
    //             return latestStatus === PaymentStatus.VERIFIED;
    //           })
    //           .map((p) => ({
    //             paymentId: p._id.toString(),
    //             amount: p.amount,
    //             date: p.paymentDate,
    //           }))
    //           .sort(
    //             (a, b) =>
    //               new Date(b.date).getTime() - new Date(a.date).getTime(),
    //           );

    //         const isCancelled = entry.statuses?.some(
    //           (s) => s.status === "CANCELLED",
    //         );

    //         if (refundableAmount > 0 || isCancelled) {
    //           totalRefundableAmount += refundableAmount;
    //           entriesData.push({
    //             entry,
    //             currentPendingAmount,
    //             totalPaid,
    //             refundableAmount: isCancelled ? totalPaid : refundableAmount,
    //             eventPrice,
    //             hasExcess,
    //             excessAmount,
    //             paidAmount: totalPaid - excessAmount,
    //             verifiedPayments,
    //           });
    //         }
    //       }

    //       if (entriesData.length === 0) {
    //         throw new GraphQLError(
    //           "No refundable amount available for selected entries",
    //           {
    //             extensions: { code: "INVALID_OPERATION" },
    //           },
    //         );
    //       }

    //       const refund = await Refund.create({
    //         ...args.input,
    //         entryList: entries.map((e) => e._id),
    //         uploadedBy: ctx.user?._id,
    //       });

    //       let remainingAmount = args.input.amount;
    //       const updatedEntries: typeof entries = [];

    //       // Track affected payment IDs to update them after all entries are processed
    //       const affectedPaymentIds = new Set<string>();

    //       for (let i = 0; i < entriesData.length; i++) {
    //         const {
    //           entry,
    //           currentPendingAmount,
    //           refundableAmount,
    //           totalPaid,
    //           eventPrice,
    //           hasExcess,
    //           excessAmount,
    //           verifiedPayments,
    //         }: any = entriesData[i];

    //         let entryRefundAmount = 0;

    //         if (i === entriesData.length - 1) {
    //           entryRefundAmount = Number(remainingAmount.toFixed(2));
    //         } else {
    //           entryRefundAmount = Number(
    //             Math.min(
    //               (refundableAmount / totalRefundableAmount) *
    //               args.input.amount,
    //               refundableAmount,
    //               remainingAmount,
    //             ).toFixed(2),
    //           );
    //         }

    //         if (entryRefundAmount <= 0) continue;

    //         const currentEntry = await Entry.findById(entry._id).select(
    //           "statuses",
    //         );
    //         const lastStatus =
    //           currentEntry?.statuses?.[currentEntry.statuses.length - 1]
    //             ?.status;
    //         const isCancelled = lastStatus === EntryStatus.CANCELLED;

    //         let remainingRefund = entryRefundAmount;
    //         const refundAllocation: Array<{
    //           paymentId: string;
    //           amount: number;
    //         }> = [];

    //         for (const vp of verifiedPayments) {
    //           if (remainingRefund <= 0) break;

    //           const amountFromThisPayment = Math.min(
    //             remainingRefund,
    //             vp.amount,
    //           );
    //           refundAllocation.push({
    //             paymentId: vp.paymentId,
    //             amount: amountFromThisPayment,
    //           });

    //           // Track affected payment IDs
    //           affectedPaymentIds.add(vp.paymentId);

    //           remainingRefund -= amountFromThisPayment;
    //         }

    //         const netPaidAfterRefund = totalPaid - entryRefundAmount;
    //         const remainsFullyPaid = netPaidAfterRefund >= eventPrice;

    //         let newPendingAmount: number;
    //         let refundAppliedToExcess = 0;
    //         let excessAfterRefund = 0;
    //         let overRefundAmount = 0;

    //         // Handle CANCELLED entries properly
    //         if (isCancelled) {
    //           const cancelledRefundAllocation: Array<{
    //             paymentId: string;
    //             amount: number;
    //           }> = [];

    //           let remainingForCancelled = entryRefundAmount;
    //           for (const vp of verifiedPayments) {
    //             if (remainingForCancelled <= 0) break;

    //             const amountFromThisPayment = Math.min(
    //               remainingForCancelled,
    //               vp.amount,
    //             );
    //             cancelledRefundAllocation.push({
    //               paymentId: vp.paymentId,
    //               amount: amountFromThisPayment,
    //             });
    //             affectedPaymentIds.add(vp.paymentId);
    //             remainingForCancelled -= amountFromThisPayment;
    //           }

    //           const refundTimestamp = new Date();
    //           for (const allocation of cancelledRefundAllocation) {
    //             await Entry.findByIdAndUpdate(entry._id, {
    //               $push: {
    //                 transactions: {
    //                   transactionId: allocation.paymentId,
    //                   transactionType: TransactionType.REFUND_PAYMENT,
    //                   pendingAmount: 0,
    //                   amountChanged: -allocation.amount,
    //                   transactionDate: refundTimestamp,
    //                 },
    //               },
    //             });
    //           }

    //           const totalRefundedAmount = entry.transactions
    //             ?.filter(t => t.transactionType === TransactionType.REFUND_PAYMENT)
    //             .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

    //           const newTotalRefunded = totalRefundedAmount + entryRefundAmount;
    //           newPendingAmount = Math.max(0, totalPaid - newTotalRefunded);
    //           const isNowFullyRefunded = newTotalRefunded >= totalPaid;

    //           await Entry.findByIdAndUpdate(entry._id, {
    //             $push: {
    //               statuses: {
    //                 status: EntryStatus.CANCELLED,
    //                 date: refundTimestamp,
    //                 by: ctx.user?._id,
    //                 reason: `Refund of ₱${entryRefundAmount.toFixed(2)} processed for cancelled entry. Total paid: ₱${totalPaid.toFixed(2)}. Total refunded: ₱${newTotalRefunded.toFixed(2)}. Remaining: ₱${newPendingAmount.toFixed(2)}. Refund Ref: ${refund.referenceNumber}`,
    //               },
    //             },
    //           });

    //           const existingBalanceTx = entry.transactions?.find(
    //             t => t.transactionType === TransactionType.BALANCE_PAYMENT
    //           );

    //           if (existingBalanceTx) {
    //             await Entry.updateOne(
    //               { _id: entry._id, "transactions.transactionId": existingBalanceTx.transactionId },
    //               {
    //                 $set: {
    //                   "transactions.$.pendingAmount": newPendingAmount,
    //                   "transactions.$.amountChanged": totalPaid - newTotalRefunded,
    //                   "transactions.$.transactionDate": refundTimestamp,
    //                 },
    //               }
    //             );
    //           } else if (newPendingAmount !== totalPaid) {
    //             await Entry.findByIdAndUpdate(entry._id, {
    //               $push: {
    //                 transactions: {
    //                   transactionId: refund._id.toString(),
    //                   transactionType: TransactionType.BALANCE_PAYMENT,
    //                   pendingAmount: newPendingAmount,
    //                   amountChanged: totalPaid - newTotalRefunded,
    //                   transactionDate: refundTimestamp,
    //                 },
    //               },
    //             });
    //           }

    //           overRefundAmount = 0;
    //           refundAppliedToExcess = 0;
    //           excessAfterRefund = excessAmount;
    //         }
    //         else if (hasExcess) {
    //           refundAppliedToExcess = Math.min(entryRefundAmount, excessAmount);
    //           const refundAfterExcess = entryRefundAmount - refundAppliedToExcess;
    //           newPendingAmount = Number(
    //             (
    //               currentPendingAmount +
    //               refundAppliedToExcess +
    //               refundAfterExcess
    //             ).toFixed(2),
    //           );
    //           overRefundAmount = refundAfterExcess;
    //           excessAfterRefund = Math.max(0, excessAmount - refundAppliedToExcess);
    //         } else {
    //           newPendingAmount = Number(
    //             (currentPendingAmount + entryRefundAmount).toFixed(2),
    //           );
    //           overRefundAmount = entryRefundAmount;
    //         }

    //         const isOverRefund = newPendingAmount > 0;

    //         let newEntryStatus: EntryStatus;

    //         if (isCancelled) {
    //           newEntryStatus = EntryStatus.CANCELLED;
    //         } else if (remainsFullyPaid) {
    //           newEntryStatus = EntryStatus.VERIFIED;
    //         } else if (netPaidAfterRefund === 0) {
    //           newEntryStatus = EntryStatus.PAYMENT_PENDING;
    //         } else if (netPaidAfterRefund < eventPrice && netPaidAfterRefund > 0) {
    //           newEntryStatus = EntryStatus.PAYMENT_PARTIALLY_PAID;
    //         } else {
    //           newEntryStatus = EntryStatus.PAYMENT_PAID;
    //         }

    //         const refundTimestamp = new Date();
    //         const balanceTimestamp = new Date(refundTimestamp.getTime() + 1000);

    //         if (!isCancelled) {
    //           for (const allocation of refundAllocation) {
    //             await Entry.findByIdAndUpdate(entry._id, {
    //               $push: {
    //                 transactions: {
    //                   transactionId: allocation.paymentId,
    //                   transactionType: TransactionType.REFUND_PAYMENT,
    //                   pendingAmount: newPendingAmount,
    //                   amountChanged: -allocation.amount,
    //                   transactionDate: refundTimestamp,
    //                 },
    //               },
    //             });
    //           }
    //         }

    //         if (!isCancelled) {
    //           await Entry.findByIdAndUpdate(entry._id, {
    //             $push: {
    //               statuses: {
    //                 status: newEntryStatus,
    //                 date: refundTimestamp,
    //                 by: ctx.user?._id,
    //                 reason: `Refund of ₱${entryRefundAmount.toFixed(2)} processed from ${refundAllocation.length} verified payment(s). ${remainsFullyPaid ? "Entry remains fully paid." : ""} Refund Ref: ${refund.referenceNumber}`,
    //               },
    //             },
    //           });
    //         }

    //         if (isOverRefund && overRefundAmount > 0 && !isCancelled) {
    //           const entryWithTransactions = await Entry.findById(
    //             entry._id,
    //           ).select("transactions");

    //           let latestBalanceTxId = refund._id.toString();
    //           let originalAmountChanged = 0;

    //           if (entryWithTransactions && entryWithTransactions.transactions) {
    //             const balanceTransactions = entryWithTransactions.transactions
    //               .filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT)
    //               .sort(
    //                 (a, b) =>
    //                   new Date(b.transactionDate).getTime() -
    //                   new Date(a.transactionDate).getTime(),
    //               );

    //             if (balanceTransactions.length > 0) {
    //               const latestTransaction = balanceTransactions[0];
    //               if (latestTransaction) {
    //                 latestBalanceTxId = latestTransaction.transactionId;
    //                 originalAmountChanged = latestTransaction.amountChanged;
    //               }
    //             }
    //           }

    //           let pendAmount = newPendingAmount;
    //           let balanceAmounts = 0;

    //           const updateObject: any = {
    //             $push: {
    //               transactions: {
    //                 transactionId: latestBalanceTxId,
    //                 transactionType: TransactionType.BALANCE_PAYMENT,
    //                 pendingAmount: pendAmount,
    //                 amountChanged: balanceAmounts,
    //                 transactionDate: balanceTimestamp,
    //               },
    //             },
    //           };

    //           if (!isCancelled) {
    //             if (!updateObject.$push.statuses) {
    //               updateObject.$push.statuses = [];
    //             }
    //             updateObject.$push.statuses.push({
    //               status: newEntryStatus,
    //               date: balanceTimestamp,
    //               by: ctx.user?._id,
    //               reason: `Refund of ₱${entryRefundAmount.toFixed(2)} processed. ${remainsFullyPaid ? "Entry remains fully paid." : `New balance due: ₱${Math.max(0, eventPrice - netPaidAfterRefund).toFixed(2)}`} Refund Ref: ${refund.referenceNumber}`,
    //             });
    //           }

    //           await Entry.findByIdAndUpdate(entry._id, updateObject);
    //         }

    //         const fullyUpdatedEntry = await Entry.findById(entry._id).populate([
    //           {
    //             path: "event",
    //             populate: { path: "tournament" },
    //           },
    //           {
    //             path: "player1Entry player2Entry",
    //           },
    //         ]);

    //         if (fullyUpdatedEntry) {
    //           if (fullyUpdatedEntry.transactions) {
    //             fullyUpdatedEntry.transactions.sort(
    //               (a, b) =>
    //                 new Date(a.transactionDate).getTime() -
    //                 new Date(b.transactionDate).getTime(),
    //             );
    //           }
    //           updatedEntries.push(fullyUpdatedEntry);
    //         }

    //         remainingAmount = Number(
    //           (remainingAmount - entryRefundAmount).toFixed(2),
    //         );
    //       }

    //       // ============= CRITICAL FIX: Fetch UPDATED entries after all refund processing =============
    //       // Get the updated entries with all refund transactions
    //       const updatedEntriesList = await Entry.find({
    //         _id: { $in: entries.map(e => e._id) }
    //       }).populate([
    //         {
    //           path: "event",
    //           populate: { path: "tournament" },
    //         },
    //         {
    //           path: "player1Entry player2Entry",
    //         },
    //       ]);

    //       // Update payment records after refund using the UPDATED entries
    //       for (const paymentId of affectedPaymentIds) {
    //         try {
    //           const payment = await paymentModel.findById(paymentId);
    //           if (!payment) continue;

    //           let totalRefunded = 0;
    //           for (const entry of updatedEntriesList) {
    //             const entryRefunds =
    //               entry.transactions?.filter(
    //                 (t) =>
    //                   t.transactionId === paymentId &&
    //                   t.transactionType === TransactionType.REFUND_PAYMENT,
    //               ) || [];

    //             totalRefunded += entryRefunds.reduce(
    //               (sum, t) => sum + Math.abs(t.amountChanged),
    //               0,
    //             );
    //           }

    //           // Update payment status if fully refunded
    //           if (totalRefunded >= payment.amount) {
    //             const hasRefundedStatus = payment.statuses.some(
    //               (s) => s.status === PaymentStatus.REFUNDED
    //             );
    //             if (!hasRefundedStatus) {
    //               payment.statuses.push({
    //                 status: PaymentStatus.REFUNDED,
    //                 date: new Date(),
    //                 by: ctx.user,
    //                 reason: `Full refund processed via refund ${refund.referenceNumber}`,
    //               });
    //               await payment.save();
    //             }
    //           } else if (totalRefunded > 0) {
    //             payment.remarks = payment.remarks || [];
    //             payment.remarks.push({
    //               remark: `Partial refund of ₱${totalRefunded.toLocaleString()} processed via refund ${refund.referenceNumber}`,
    //               date: new Date(),
    //               by: ctx.user,
    //             });
    //             await payment.save();
    //           }

    //           // CRITICAL: Fetch fresh payment with populated entries and their transactions
    //           const freshPayment = await paymentModel.findById(payment._id)
    //             .populate({
    //               path: "entryList.entry",
    //               populate: {
    //                 path: "transactions" // This ensures refund transactions are included
    //               }
    //             });

    //           if (freshPayment) {
    //             // Pass the UPDATED entries list to the enrich function
    //             const enrichedPayment = await enrichPaymentForSubscription(freshPayment, updatedEntriesList);

    //             pubsub.publish("PAYMENT_CHANGED", {
    //               paymentChanged: {
    //                 type: "UPDATE",
    //                 payment: enrichedPayment,
    //               },
    //             });
    //           }
    //         } catch (paymentUpdateError) {
    //           console.error(
    //             `Failed to update payment ${paymentId} after refund:`,
    //             paymentUpdateError,
    //           );
    //         }
    //       }

    //       // Create log entry
    //       try {
    //         const entryNumbers = entries.map((e) => e.entryNumber).join(", ");
    //         await logsModel.create({
    //           user: ctx.user?._id,
    //           action: `Processed refund of ₱${args.input.amount.toFixed(2)} for entries: ${entryNumbers}`,
    //           metadata: {
    //             refundId: refund._id,
    //             refundReference: refund.referenceNumber,
    //             refundAmount: args.input.amount,
    //             entryNumbers: entries.map((e) => e.entryNumber),
    //             reason: args.input.remarks || "No reason provided",
    //             processedBy: {
    //               userId: ctx.user?._id,
    //               email: ctx.user?.email,
    //               name: ctx.user?.name,
    //             },
    //           },
    //         });
    //       } catch (logError) {
    //         console.error("Failed to create refund log:", logError);
    //       }

    //       // Publish refund created event
    //       pubsub.publish(SUB_TRIGGER, {
    //         refundChanged: {
    //           type: "CREATE",
    //           refund: {
    //             _id: refund._id,
    //             payerName: refund.payerName,
    //             referenceNumber: refund.referenceNumber,
    //             amount: refund.amount,
    //             method: refund.method,
    //             refundDate: refund.refundDate,
    //             entries: entries.map((e) => e.entryNumber).join(", "),
    //           },
    //         },
    //       });

    //       // Publish entry changed events
    //       for (const updatedEntry of updatedEntries) {
    //         const latestTransaction =
    //           updatedEntry.transactions?.[updatedEntry.transactions.length - 1];
    //         const pendingAmount = latestTransaction?.pendingAmount ?? 0;
    //         const hasOverpayment = pendingAmount < 0;
    //         const hasOverRefund = pendingAmount > 0;
    //         const totalExcess = hasOverpayment ? Math.abs(pendingAmount) : 0;
    //         const totalOverRefund = hasOverRefund ? pendingAmount : 0;
    //         const currentStatus =
    //           updatedEntry.statuses?.[updatedEntry.statuses.length - 1]?.status;

    //         const totalPaid =
    //           updatedEntry.transactions
    //             ?.filter(
    //               (t) =>
    //                 t.transactionType === TransactionType.BALANCE_PAYMENT &&
    //                 t.amountChanged > 0,
    //             )
    //             .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0;

    //         const totalRefundAmount =
    //           updatedEntry.transactions
    //             ?.filter(
    //               (t) => t.transactionType === TransactionType.REFUND_PAYMENT,
    //             )
    //             .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

    //         const hasRefunds = totalRefundAmount > 0;
    //         const remainingPrincipal = totalPaid - totalRefundAmount;
    //         const isFullyRefunded = currentStatus === "CANCELLED" && remainingPrincipal === 0;

    //         const latestPaymentAmount =
    //           updatedEntry.transactions
    //             ?.filter(
    //               (t) =>
    //                 t.transactionType === TransactionType.BALANCE_PAYMENT &&
    //                 t.amountChanged > 0,
    //             )
    //             .sort(
    //               (a, b) =>
    //                 new Date(b.transactionDate).getTime() -
    //                 new Date(a.transactionDate).getTime(),
    //             )[0]?.amountChanged || 0;

    //         pubsub.publish("ENTRY_CHANGED", {
    //           entryChanged: {
    //             type: "REFUND",
    //             entry: {
    //               _id: updatedEntry._id,
    //               dateUpdated: new Date(),
    //               entryNumber: updatedEntry.entryNumber,
    //               entryKey: updatedEntry.entryKey,
    //               playerList: {
    //                 player1Name: `${updatedEntry.player1Entry.firstName} ${updatedEntry.player1Entry.lastName}`,
    //                 player2Name: updatedEntry.player2Entry
    //                   ? `${updatedEntry.player2Entry.firstName} ${updatedEntry.player2Entry.lastName}`
    //                   : null,
    //               },
    //               eventName: updatedEntry.event.name,
    //               tournamentName: updatedEntry.event.tournament.name,
    //               club: updatedEntry.club,
    //               isInSoftware: updatedEntry.isInSoftware,
    //               isEarlyBird: updatedEntry.isEarlyBird,
    //               currentStatus: currentStatus || EntryStatus.PENDING,
    //               hasOverpayment: hasOverpayment,
    //               totalExcess: totalExcess,
    //               pendingAmount: pendingAmount,
    //               totalPaid: totalPaid,
    //               totalRefundAmount: totalRefundAmount,
    //               hasRefunds: hasRefunds,
    //               latestPaymentAmount: latestPaymentAmount,
    //               remainingPrincipal: remainingPrincipal,
    //               isFullyRefunded: isFullyRefunded,
    //             },
    //           },
    //         });
    //       }

    //       // Send email asynchronously (same as before)
    //       Promise.resolve()
    //         .then(async () => {
    //           try {
    //             const tournament = entries[0]?.event?.tournament as
    //               | ITournament
    //               | undefined;
    //             if (!tournament) {
    //               console.error(
    //                 "Tournament not found for refund email notification",
    //               );
    //               return;
    //             }

    //             const allEmails = entries
    //               .flatMap((entry) => [
    //                 entry.player1Entry.email,
    //                 entry.player2Entry?.email,
    //               ])
    //               .filter((email): email is string => !!email);

    //             const uniqueEmails = [...new Set(allEmails)];

    //             if (uniqueEmails.length === 0) {
    //               console.error(
    //                 "No valid email addresses found for refund notification",
    //               );
    //               return;
    //             }

    //             await transporter.sendMail({
    //               from: `"${tournament.name}" <${process.env.SMTP_USER}>`,
    //               to: uniqueEmails.join(", "),
    //               replyTo: process.env.REPLY_TO,
    //               cc: [process.env.CC, "courts.accounting@c-one.ph"].join(", "),
    //               subject: `${tournament.name} | Refund Processed`,
    //               html: await render(
    //                 createElement(RefundEmail, {
    //                   refund,
    //                   entries,
    //                   tournament,
    //                 }),
    //               ),
    //               attachments: [
    //                 {
    //                   filename: "refund.png",
    //                   path: args.input.proofOfRefundURL,
    //                   cid: "logo",
    //                 },
    //               ],
    //             });
    //           } catch (emailError) {
    //             console.error("Failed to send refund email:", emailError);

    //             try {
    //               await logsModel.create({
    //                 user: ctx.user?._id || null,
    //                 action: `Failed to send email for refund ${refund.referenceNumber}`,
    //                 metadata: {
    //                   refundId: refund._id,
    //                   refundReference: refund.referenceNumber,
    //                   error:
    //                     emailError instanceof Error
    //                       ? emailError.message
    //                       : String(emailError),
    //                   entries: entries.map((e) => e.entryNumber).join(", "),
    //                 },
    //               });
    //             } catch (logError) {
    //               console.error("Failed to log email error:", logError);
    //             }
    //           }
    //         })
    //         .catch((error) => {
    //           console.error(
    //             "Unhandled error in refund email sending promise:",
    //             error,
    //           );
    //         });

    //       return {
    //         ok: true,
    //         message: `Refund of ₱${args.input.amount.toFixed(2)} successfully processed for ${entries.length} entr${entries.length > 1 ? "ies" : "y"}.`,
    //       };
    //     } catch (error) {
    //       console.error("=== Refund failed ===");
    //       console.error("Error:", error);

    //       try {
    //         await logsModel.create({
    //           user: ctx.user?._id || null,
    //           action: `Refund failed for entries: ${args.input.entryList?.join(", ") || "unknown"}`,
    //           metadata: {
    //             error: error instanceof Error ? error.message : String(error),
    //             refundAmount: args.input.amount,
    //             entryNumbers: args.input.entryList,
    //             attemptedBy: ctx.user
    //               ? {
    //                 userId: ctx.user._id,
    //                 email: ctx.user.email,
    //                 name: ctx.user.name,
    //               }
    //               : null,
    //           },
    //         });
    //       } catch (logError) {
    //         console.error("Failed to create error log:", logError);
    //       }

    //       throw error;
    //     }
    //   },
    // ),

    createRefund: compose(validateInput(CreateRefundSchema))(
      async (_: any, args: { input: IRefundInput }, ctx: IContext) => {
        try {
          const entries = await Entry.find({
            entryNumber: { $in: args.input.entryList },
          }).populate([
            {
              path: "event",
              populate: { path: "tournament" },
            },
            {
              path: "player1Entry player2Entry",
            },
          ]);

          if (!entries.length) {
            throw new GraphQLError("No entries found", {
              extensions: { code: "NOT_FOUND" },
            });
          }

          interface EntryData {
            entry: (typeof entries)[0];
            currentPendingAmount: number;
            totalPaid: number;
            refundableAmount: number;
            eventPrice: number;
            hasExcess: boolean;
            excessAmount: number;
            paidAmount: number;
            allPayments: Array<{
              paymentId: string;
              amount: number;
              date: Date;
              status: string;
            }>;
          }

          let totalRefundableAmount = 0;
          const entriesData: EntryData[] = [];

          for (const entry of entries) {
            const lastTransaction =
              entry.transactions?.[entry.transactions.length - 1];
            const currentPendingAmount = lastTransaction?.pendingAmount || 0;

            // Get ALL payments for this entry (not just verified)
            const allPayments = await paymentModel.find({
              "entryList.entry": entry._id,
            });

            // Calculate total paid from ALL payments (sum of amounts)
            const totalPaid = allPayments.reduce((sum, p) => sum + p.amount, 0);

            // Calculate total refunded so far
            const totalRefundedSoFar =
              entry.transactions
                ?.filter(
                  (t) => t.transactionType === TransactionType.REFUND_PAYMENT,
                )
                .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

            // Refundable amount = total paid - total already refunded
            const refundableAmount = totalPaid - totalRefundedSoFar;

            const hasExcess = currentPendingAmount < 0;
            const excessAmount = hasExcess ? Math.abs(currentPendingAmount) : 0;

            const eventPrice =
              entry.event.type === "DOUBLES"
                ? entry.isEarlyBird
                  ? (entry.event.earlyBirdPricePerPlayer || 0) * 2
                  : (entry.event.pricePerPlayer || 0) * 2
                : entry.isEarlyBird
                  ? entry.event.earlyBirdPricePerPlayer || 0
                  : entry.event.pricePerPlayer || 0;

            const isCancelled = entry.statuses?.some(
              (s) => s.status === "CANCELLED",
            );

            // For cancelled entries, we should be able to refund ALL payments
            if (isCancelled && refundableAmount > 0) {
              totalRefundableAmount += refundableAmount;

              // Get ALL payments (including SENT, VERIFIED, etc.) for cancelled entries
              const allPaymentsList = allPayments
                .map((p) => ({
                  paymentId: p._id.toString(),
                  amount: p.amount,
                  date: p.paymentDate,
                  status:
                    p.statuses[p.statuses.length - 1]?.status || "UNKNOWN",
                }))
                .sort(
                  (a, b) =>
                    new Date(b.date).getTime() - new Date(a.date).getTime(),
                );

              entriesData.push({
                entry,
                currentPendingAmount,
                totalPaid,
                refundableAmount,
                eventPrice,
                hasExcess,
                excessAmount,
                paidAmount: totalPaid - excessAmount,
                allPayments: allPaymentsList,
              });
            } else if (refundableAmount > 0) {
              totalRefundableAmount += refundableAmount;

              // For non-cancelled entries, only include VERIFIED payments
              const verifiedPayments = allPayments
                .filter((p) => {
                  const latestStatus =
                    p.statuses[p.statuses.length - 1]?.status;
                  return latestStatus === PaymentStatus.VERIFIED;
                })
                .map((p) => ({
                  paymentId: p._id.toString(),
                  amount: p.amount,
                  date: p.paymentDate,
                  status: PaymentStatus.VERIFIED,
                }))
                .sort(
                  (a, b) =>
                    new Date(b.date).getTime() - new Date(a.date).getTime(),
                );

              entriesData.push({
                entry,
                currentPendingAmount,
                totalPaid,
                refundableAmount,
                eventPrice,
                hasExcess,
                excessAmount,
                paidAmount: totalPaid - excessAmount,
                allPayments: verifiedPayments,
              });
            }
          }

          if (entriesData.length === 0) {
            throw new GraphQLError(
              "No refundable amount available for selected entries",
              {
                extensions: { code: "INVALID_OPERATION" },
              },
            );
          }

          const refund = await Refund.create({
            ...args.input,
            entryList: entries.map((e) => e._id),
            uploadedBy: ctx.user?._id,
          });

          let remainingAmount = args.input.amount;
          const updatedEntries: typeof entries = [];

          // Track affected payment IDs to update them after all entries are processed
          const affectedPaymentIds = new Set<string>();

          for (let i = 0; i < entriesData.length; i++) {
            const {
              entry,
              currentPendingAmount,
              refundableAmount,
              totalPaid,
              eventPrice,
              hasExcess,
              excessAmount,
              allPayments,
            }: any = entriesData[i];

            let entryRefundAmount = 0;

            if (i === entriesData.length - 1) {
              entryRefundAmount = Number(remainingAmount.toFixed(2));
            } else {
              entryRefundAmount = Number(
                Math.min(
                  (refundableAmount / totalRefundableAmount) *
                    args.input.amount,
                  refundableAmount,
                  remainingAmount,
                ).toFixed(2),
              );
            }

            if (entryRefundAmount <= 0) continue;

            const currentEntry = await Entry.findById(entry._id).select(
              "statuses",
            );
            const lastStatus =
              currentEntry?.statuses?.[currentEntry.statuses.length - 1]
                ?.status;
            const isCancelled = lastStatus === EntryStatus.CANCELLED;

            let remainingRefund = entryRefundAmount;
            const refundAllocation: Array<{
              paymentId: string;
              amount: number;
            }> = [];

            // For cancelled entries, allocate refund across ALL payments
            // For non-cancelled, allocate across verified payments only
            for (const payment of allPayments) {
              if (remainingRefund <= 0) break;

              const amountFromThisPayment = Math.min(
                remainingRefund,
                payment.amount,
              );
              refundAllocation.push({
                paymentId: payment.paymentId,
                amount: amountFromThisPayment,
              });

              // Track affected payment IDs
              affectedPaymentIds.add(payment.paymentId);

              remainingRefund -= amountFromThisPayment;
            }

            const netPaidAfterRefund = totalPaid - entryRefundAmount;
            const remainsFullyPaid = netPaidAfterRefund >= eventPrice;

            let newPendingAmount: number;
            let refundAppliedToExcess = 0;
            let excessAfterRefund = 0;
            let overRefundAmount = 0;

            // Handle CANCELLED entries properly
            if (isCancelled) {
              const refundTimestamp = new Date();

              // Add REFUND_PAYMENT transactions for each payment
              for (const allocation of refundAllocation) {
                await Entry.findByIdAndUpdate(entry._id, {
                  $push: {
                    transactions: {
                      transactionId: allocation.paymentId,
                      transactionType: TransactionType.REFUND_PAYMENT,
                      pendingAmount: 0,
                      amountChanged: -allocation.amount,
                      transactionDate: refundTimestamp,
                    },
                  },
                });
              }

              // Calculate new total refunded amount
              const totalRefundedAmount =
                entry.transactions
                  ?.filter(
                    (t) => t.transactionType === TransactionType.REFUND_PAYMENT,
                  )
                  .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

              const newTotalRefunded = totalRefundedAmount + entryRefundAmount;
              newPendingAmount = Math.max(0, totalPaid - newTotalRefunded);
              const isNowFullyRefunded = newTotalRefunded >= totalPaid;

              // Add status update for the refund
              await Entry.findByIdAndUpdate(entry._id, {
                $push: {
                  statuses: {
                    status: EntryStatus.CANCELLED,
                    date: refundTimestamp,
                    by: ctx.user?._id,
                    reason: `Refund of ₱${entryRefundAmount.toFixed(2)} processed for cancelled entry. Total paid: ₱${totalPaid.toFixed(2)}. Total refunded: ₱${newTotalRefunded.toFixed(2)}. Remaining: ₱${newPendingAmount.toFixed(2)}. Refund Ref: ${refund.referenceNumber}`,
                  },
                },
              });

              // Update or add a BALANCE_PAYMENT transaction to reflect the current state
              const existingBalanceTx = entry.transactions?.find(
                (t) => t.transactionType === TransactionType.BALANCE_PAYMENT,
              );

              if (existingBalanceTx) {
                await Entry.updateOne(
                  {
                    _id: entry._id,
                    "transactions.transactionId":
                      existingBalanceTx.transactionId,
                  },
                  {
                    $set: {
                      "transactions.$.pendingAmount": newPendingAmount,
                      "transactions.$.amountChanged":
                        totalPaid - newTotalRefunded,
                      "transactions.$.transactionDate": refundTimestamp,
                    },
                  },
                );
              } else if (newPendingAmount !== totalPaid) {
                await Entry.findByIdAndUpdate(entry._id, {
                  $push: {
                    transactions: {
                      transactionId: refund._id.toString(),
                      transactionType: TransactionType.BALANCE_PAYMENT,
                      pendingAmount: newPendingAmount,
                      amountChanged: totalPaid - newTotalRefunded,
                      transactionDate: refundTimestamp,
                    },
                  },
                });
              }

              overRefundAmount = 0;
              refundAppliedToExcess = 0;
              excessAfterRefund = excessAmount;
            } else if (hasExcess) {
              // NORMAL STATUS WITH EXCESS - First apply to excess, then to balance
              refundAppliedToExcess = Math.min(entryRefundAmount, excessAmount);
              const refundAfterExcess =
                entryRefundAmount - refundAppliedToExcess;
              newPendingAmount = Number(
                (
                  currentPendingAmount +
                  refundAppliedToExcess +
                  refundAfterExcess
                ).toFixed(2),
              );
              overRefundAmount = refundAfterExcess;
              excessAfterRefund = Math.max(
                0,
                excessAmount - refundAppliedToExcess,
              );
            } else {
              newPendingAmount = Number(
                (currentPendingAmount + entryRefundAmount).toFixed(2),
              );
              overRefundAmount = entryRefundAmount;
            }

            const isOverRefund = newPendingAmount > 0;

            let newEntryStatus: EntryStatus;

            if (isCancelled) {
              newEntryStatus = EntryStatus.CANCELLED;
            } else if (remainsFullyPaid) {
              // Entry was VERIFIED and still fully paid after refund
              newEntryStatus = EntryStatus.VERIFIED;
            } else if (netPaidAfterRefund === 0) {
              newEntryStatus = EntryStatus.PAYMENT_PENDING;
            } else if (
              netPaidAfterRefund < eventPrice &&
              netPaidAfterRefund > 0
            ) {
              newEntryStatus = EntryStatus.PAYMENT_PARTIALLY_PAID;
            } else {
              newEntryStatus = EntryStatus.PAYMENT_PAID;
            }

            const refundTimestamp = new Date();
            const balanceTimestamp = new Date(refundTimestamp.getTime() + 1000);

            // Only add REFUND_PAYMENT transactions if not already added in cancelled block
            if (!isCancelled) {
              for (const allocation of refundAllocation) {
                await Entry.findByIdAndUpdate(entry._id, {
                  $push: {
                    transactions: {
                      transactionId: allocation.paymentId,
                      transactionType: TransactionType.REFUND_PAYMENT,
                      pendingAmount: newPendingAmount,
                      amountChanged: -allocation.amount,
                      transactionDate: refundTimestamp,
                    },
                  },
                });
              }
            }

            // Add status update if not cancelled (already added above for cancelled)
            if (!isCancelled) {
              await Entry.findByIdAndUpdate(entry._id, {
                $push: {
                  statuses: {
                    status: newEntryStatus,
                    date: refundTimestamp,
                    by: ctx.user?._id,
                    reason: `Refund of ₱${entryRefundAmount.toFixed(2)} processed from ${refundAllocation.length} payment(s). ${remainsFullyPaid ? "Entry remains fully paid." : ""} Refund Ref: ${refund.referenceNumber}`,
                  },
                },
              });
            }

            if (isOverRefund && overRefundAmount > 0 && !isCancelled) {
              const entryWithTransactions = await Entry.findById(
                entry._id,
              ).select("transactions");

              let latestBalanceTxId = refund._id.toString();
              let originalAmountChanged = 0;

              if (entryWithTransactions && entryWithTransactions.transactions) {
                const balanceTransactions = entryWithTransactions.transactions
                  .filter(
                    (t) =>
                      t.transactionType === TransactionType.BALANCE_PAYMENT,
                  )
                  .sort(
                    (a, b) =>
                      new Date(b.transactionDate).getTime() -
                      new Date(a.transactionDate).getTime(),
                  );

                if (balanceTransactions.length > 0) {
                  const latestTransaction = balanceTransactions[0];
                  if (latestTransaction) {
                    latestBalanceTxId = latestTransaction.transactionId;
                    originalAmountChanged = latestTransaction.amountChanged;
                  }
                }
              }

              let pendAmount = newPendingAmount;
              let balanceAmounts = 0;

              const updateObject: any = {
                $push: {
                  transactions: {
                    transactionId: latestBalanceTxId,
                    transactionType: TransactionType.BALANCE_PAYMENT,
                    pendingAmount: pendAmount,
                    amountChanged: balanceAmounts,
                    transactionDate: balanceTimestamp,
                  },
                },
              };

              if (!isCancelled) {
                if (!updateObject.$push.statuses) {
                  updateObject.$push.statuses = [];
                }
                updateObject.$push.statuses.push({
                  status: newEntryStatus,
                  date: balanceTimestamp,
                  by: ctx.user?._id,
                  reason: `Refund of ₱${entryRefundAmount.toFixed(2)} processed. ${remainsFullyPaid ? "Entry remains fully paid." : `New balance due: ₱${Math.max(0, eventPrice - netPaidAfterRefund).toFixed(2)}`} Refund Ref: ${refund.referenceNumber}`,
                });
              }

              await Entry.findByIdAndUpdate(entry._id, updateObject);
            }

            // Fetch the fully updated entry
            const fullyUpdatedEntry = await Entry.findById(entry._id).populate([
              {
                path: "event",
                populate: { path: "tournament" },
              },
              {
                path: "player1Entry player2Entry",
              },
            ]);

            if (fullyUpdatedEntry) {
              // Sort transactions by date
              if (fullyUpdatedEntry.transactions) {
                fullyUpdatedEntry.transactions.sort(
                  (a, b) =>
                    new Date(a.transactionDate).getTime() -
                    new Date(b.transactionDate).getTime(),
                );
              }
              updatedEntries.push(fullyUpdatedEntry);
            }

            remainingAmount = Number(
              (remainingAmount - entryRefundAmount).toFixed(2),
            );
          }

          // ============= CRITICAL FIX: Fetch UPDATED entries after all refund processing =============
          // Get the updated entries with all refund transactions
          const updatedEntriesList = await Entry.find({
            _id: { $in: entries.map((e) => e._id) },
          }).populate([
            {
              path: "event",
              populate: { path: "tournament" },
            },
            {
              path: "player1Entry player2Entry",
            },
          ]);

          // Update payment records after refund using the UPDATED entries
          for (const paymentId of affectedPaymentIds) {
            try {
              const payment = await paymentModel.findById(paymentId);
              if (!payment) continue;

              let totalRefunded = 0;
              for (const entry of updatedEntriesList) {
                const entryRefunds =
                  entry.transactions?.filter(
                    (t) =>
                      t.transactionId === paymentId &&
                      t.transactionType === TransactionType.REFUND_PAYMENT,
                  ) || [];

                totalRefunded += entryRefunds.reduce(
                  (sum, t) => sum + Math.abs(t.amountChanged),
                  0,
                );
              }

              // Update payment status if fully refunded
              if (totalRefunded >= payment.amount) {
                const hasRefundedStatus = payment.statuses.some(
                  (s) => s.status === PaymentStatus.REFUNDED,
                );
                if (!hasRefundedStatus) {
                  payment.statuses.push({
                    status: PaymentStatus.REFUNDED,
                    date: new Date(),
                    by: ctx.user,
                    reason: `Full refund processed via refund ${refund.referenceNumber}`,
                  });
                  await payment.save();
                }
              } else if (totalRefunded > 0) {
                payment.remarks = payment.remarks || [];
                payment.remarks.push({
                  remark: `Partial refund of ₱${totalRefunded.toLocaleString()} processed via refund ${refund.referenceNumber}`,
                  date: new Date(),
                  by: ctx.user,
                });
                await payment.save();
              }

              // CRITICAL: Fetch fresh payment with populated entries and their transactions
              const freshPayment = await paymentModel
                .findById(payment._id)
                .populate({
                  path: "entryList.entry",
                  populate: {
                    path: "transactions", // This ensures refund transactions are included
                  },
                });

              if (freshPayment) {
                // Pass the UPDATED entries list to the enrich function
                const enrichedPayment = await enrichPaymentForSubscription(
                  freshPayment,
                  updatedEntriesList,
                );

                pubsub.publish("PAYMENT_CHANGED", {
                  paymentChanged: {
                    type: "UPDATE",
                    payment: enrichedPayment,
                  },
                });
              }
            } catch (paymentUpdateError) {
              console.error(
                `Failed to update payment ${paymentId} after refund:`,
                paymentUpdateError,
              );
            }
          }

          // Create log entry
          try {
            const entryNumbers = entries.map((e) => e.entryNumber).join(", ");
            await logsModel.create({
              user: ctx.user?._id,
              action: `Processed refund of ₱${args.input.amount.toFixed(2)} for entries: ${entryNumbers}`,
              metadata: {
                refundId: refund._id,
                refundReference: refund.referenceNumber,
                refundAmount: args.input.amount,
                entryNumbers: entries.map((e) => e.entryNumber),
                reason: args.input.remarks || "No reason provided",
                processedBy: {
                  userId: ctx.user?._id,
                  email: ctx.user?.email,
                  name: ctx.user?.name,
                },
              },
            });
          } catch (logError) {
            console.error("Failed to create refund log:", logError);
          }

          // Publish refund created event
          pubsub.publish(SUB_TRIGGER, {
            refundChanged: {
              type: "CREATE",
              refund: {
                _id: refund._id,
                payerName: refund.payerName,
                referenceNumber: refund.referenceNumber,
                amount: refund.amount,
                method: refund.method,
                refundDate: refund.refundDate,
                entries: entries.map((e) => e.entryNumber).join(", "),
              },
            },
          });

          // Publish entry changed events
          for (const updatedEntry of updatedEntries) {
            const latestTransaction =
              updatedEntry.transactions?.[updatedEntry.transactions.length - 1];
            const pendingAmount = latestTransaction?.pendingAmount ?? 0;
            const hasOverpayment = pendingAmount < 0;
            const hasOverRefund = pendingAmount > 0;
            const totalExcess = hasOverpayment ? Math.abs(pendingAmount) : 0;
            const totalOverRefund = hasOverRefund ? pendingAmount : 0;
            const currentStatus =
              updatedEntry.statuses?.[updatedEntry.statuses.length - 1]?.status;

            const totalPaid =
              updatedEntry.transactions
                ?.filter(
                  (t) =>
                    t.transactionType === TransactionType.BALANCE_PAYMENT &&
                    t.amountChanged > 0,
                )
                .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0;

            const totalRefundAmount =
              updatedEntry.transactions
                ?.filter(
                  (t) => t.transactionType === TransactionType.REFUND_PAYMENT,
                )
                .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

            const hasRefunds = totalRefundAmount > 0;
            const remainingPrincipal = totalPaid - totalRefundAmount;
            const isFullyRefunded =
              currentStatus === "CANCELLED" && remainingPrincipal === 0;

            const latestPaymentAmount =
              updatedEntry.transactions
                ?.filter(
                  (t) =>
                    t.transactionType === TransactionType.BALANCE_PAYMENT &&
                    t.amountChanged > 0,
                )
                .sort(
                  (a, b) =>
                    new Date(b.transactionDate).getTime() -
                    new Date(a.transactionDate).getTime(),
                )[0]?.amountChanged || 0;

            pubsub.publish("ENTRY_CHANGED", {
              entryChanged: {
                type: "REFUND",
                entry: {
                  _id: updatedEntry._id,
                  dateUpdated: new Date(),
                  entryNumber: updatedEntry.entryNumber,
                  entryKey: updatedEntry.entryKey,
                  playerList: {
                    player1Name: `${updatedEntry.player1Entry.firstName} ${updatedEntry.player1Entry.lastName}`,
                    player2Name: updatedEntry.player2Entry
                      ? `${updatedEntry.player2Entry.firstName} ${updatedEntry.player2Entry.lastName}`
                      : null,
                  },
                  eventName: updatedEntry.event.name,
                  tournamentName: updatedEntry.event.tournament.name,
                  club: updatedEntry.club,
                  isInSoftware: updatedEntry.isInSoftware,
                  isEarlyBird: updatedEntry.isEarlyBird,
                  currentStatus: currentStatus || EntryStatus.PENDING,
                  hasOverpayment: hasOverpayment,
                  totalExcess: totalExcess,
                  pendingAmount: pendingAmount,
                  totalPaid: totalPaid,
                  totalRefundAmount: totalRefundAmount,
                  hasRefunds: hasRefunds,
                  latestPaymentAmount: latestPaymentAmount,
                  remainingPrincipal: remainingPrincipal,
                  isFullyRefunded: isFullyRefunded,
                },
              },
            });
          }

          // Send email asynchronously
          Promise.resolve()
            .then(async () => {
              try {
                const tournament = entries[0]?.event?.tournament as
                  | ITournament
                  | undefined;
                if (!tournament) {
                  console.error(
                    "Tournament not found for refund email notification",
                  );
                  return;
                }

                const allEmails = entries
                  .flatMap((entry) => [
                    entry.player1Entry.email,
                    entry.player2Entry?.email,
                  ])
                  .filter((email): email is string => !!email);

                const uniqueEmails = [...new Set(allEmails)];

                if (uniqueEmails.length === 0) {
                  console.error(
                    "No valid email addresses found for refund notification",
                  );
                  return;
                }

                await transporter.sendMail({
                  from: `"${tournament.name}" <${process.env.SMTP_USER}>`,
                  to: uniqueEmails.join(", "),
                  replyTo: [process.env.REPLY_TO, "badmintonchallenge@c-one.ph"].filter(Boolean).join(", "),
                  cc: [process.env.CC, "courts.accounting@c-one.ph"].join(", "),
                  subject: `${tournament.name} | Refund Processed`,
                  html: await render(
                    createElement(RefundEmail, {
                      refund,
                      entries,
                      tournament,
                    }),
                  ),
                  attachments: [
                    {
                      filename: "refund.png",
                      path: args.input.proofOfRefundURL,
                      cid: "logo",
                    },
                  ],
                });
              } catch (emailError) {
                console.error("Failed to send refund email:", emailError);

                try {
                  await logsModel.create({
                    user: ctx.user?._id || null,
                    action: `Failed to send email for refund ${refund.referenceNumber}`,
                    metadata: {
                      refundId: refund._id,
                      refundReference: refund.referenceNumber,
                      error:
                        emailError instanceof Error
                          ? emailError.message
                          : String(emailError),
                      entries: entries.map((e) => e.entryNumber).join(", "),
                    },
                  });
                } catch (logError) {
                  console.error("Failed to log email error:", logError);
                }
              }
            })
            .catch((error) => {
              console.error(
                "Unhandled error in refund email sending promise:",
                error,
              );
            });

          return {
            ok: true,
            message: `Refund of ₱${args.input.amount.toFixed(2)} successfully processed for ${entries.length} entr${entries.length > 1 ? "ies" : "y"}.`,
          };
        } catch (error) {
          console.error("=== Refund failed ===");
          console.error("Error:", error);

          try {
            await logsModel.create({
              user: ctx.user?._id || null,
              action: `Refund failed for entries: ${args.input.entryList?.join(", ") || "unknown"}`,
              metadata: {
                error: error instanceof Error ? error.message : String(error),
                refundAmount: args.input.amount,
                entryNumbers: args.input.entryList,
                attemptedBy: ctx.user
                  ? {
                      userId: ctx.user._id,
                      email: ctx.user.email,
                      name: ctx.user.name,
                    }
                  : null,
              },
            });
          } catch (logError) {
            console.error("Failed to create error log:", logError);
          }

          throw error;
        }
      },
    ),

    updateRefund: compose(
      validateAuth({
        allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
      }),
      validateInput(UpdateRefundSchema),
    )(async (_: any, args: { input: IRefundInput }) => {
      try {
        const refundedEntries = await Entry.find({
          entryNumber: { $in: args.input.entryList },
        });
        if (!refundedEntries.length)
          throw new GraphQLError("No entries found for this refund", {
            extensions: { code: "NOT_FOUND" },
          });

        const refund = await Refund.findByIdAndUpdate(
          args.input._id,
          {
            ...args.input,
            entryList: refundedEntries.map((entry) => entry._id),
          },
          {
            new: true,
          },
        );
        if (!refund)
          throw new GraphQLError("Refund not found", {
            extensions: { code: "NOT_FOUND" },
          });

        // Notify via subscription
        pubsub.publish(SUB_TRIGGER, {
          refundChanged: {
            type: "UPDATE",
            refund: {
              _id: refund._id,
              payerName: refund.payerName,
              referenceNumber: refund.referenceNumber,
              amount: refund.amount,
              method: refund.method,
              refundDate: refund.refundDate,
              entries: refundedEntries
                .map((entry) => entry.entryNumber)
                .join(", "),
            },
          },
        });

        return {
          ok: true,
          message: "Refund updated successfully",
        };
      } catch (error) {
        throw error;
      }
    }),
  },

  Subscription: {
    refundChanged: {
      subscribe: () => pubsub.asyncIterableIterator(SUB_TRIGGER),
    },
  },
};

export default refundResolvers;
