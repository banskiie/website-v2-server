import {
  PaymentStatus,
  TransferEntryStatus,
  type IEnrichedPayment,
  type IPaymentInput,
  type ITransferPaymentInput,
} from "../../types/payment.interface.js";
import Payment from "../../models/payment.model.js";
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
import PaymentSentEmail from "../../../emails/payment-sent-email.js";
import type { ITournament } from "../../types/tournament.interface.js";
import {
  EntryStatus,
  TransactionType,
  type IEntry,
} from "../../types/entry.interface.js";
import entryResolvers from "./entry.resolver.js";
import VerifiedEmail from "../../../emails/verified-email.js";
import PaymentRejectedEmail from "../../../emails/payment-rejected.js";
import jerseyModel from "../../models/jersey.model.js";
import { JerseyStatus } from "../../types/jersey.interface.js";
import logsModel from "../../models/logs.model.js";
import { CreatePaymentSchema } from "../../validators/payment.validator.js";

const SUB_TRIGGER = "PAYMENT_CHANGED";

interface IEntryTransaction {
  transactionId: string;
  transactionType: string;
  pendingAmount: number;
  amountChanged: number;
  transactionDate: Date;
}

interface IEnrichedEntry {
  _id: Types.ObjectId;
  entryNumber: string;
  entryKey: string;
  transactions: IEntryTransaction[];
  currentStatus?: string;
  pendingAmount?: number;
  hasOverpayment?: boolean;
  totalExcess?: number;
}

interface IEnrichedEntryListItem {
  isFullyPaid: boolean;
  entry: IEnrichedEntry;
  paymentInfo?: {
    amountApplied: number;
    hasExcess: boolean;
    excessAmount: number;
  };
}

export const enrichPaymentForSubscription = async (
  payment: any,
  existingEntries?: any[],
) => {
  const enrichedEntryList = await Promise.all(
    (payment.entryList || []).map(async (item: any) => {
      const entryId = Array.isArray(item.entry) ? item.entry[0] : item.entry;

      if (!entryId) return null;

      try {
        const entry = await Entry.findById(entryId)
          .select("entryNumber entryKey transactions statuses")
          .lean();

        if (!entry) return null;
        if (!entry.entryNumber) return null;

        // Get current status from statuses array
        const currentStatus =
          entry.statuses && entry.statuses.length > 0
            ? (entry.statuses[entry.statuses.length - 1] as any)?.status
            : null;

        const lastTransaction =
          entry.transactions && entry.transactions.length > 0
            ? entry.transactions[entry.transactions.length - 1]
            : null;
        const pendingAmount =
          (lastTransaction as IEntryTransaction)?.pendingAmount || 0;

        const paymentTransaction = (entry.transactions || []).find(
          (t: any) =>
            t.transactionId === payment._id.toString() &&
            t.transactionType === "BALANCE_PAYMENT",
        ) as IEntryTransaction | undefined;

        // Calculate refund amount for this specific payment
        const refundTransactions = (entry.transactions || []).filter(
          (t: any) =>
            t.transactionType === "REFUND_PAYMENT" &&
            t.transactionId === payment._id.toString(),
        );

        const totalRefundForThisPayment = refundTransactions.reduce(
          (sum: number, t: any) => sum + Math.abs(t.amountChanged || 0),
          0,
        );

        const hasRefundsForThisPayment = totalRefundForThisPayment > 0;

        const hasExcessForThisPayment =
          (paymentTransaction?.pendingAmount || 0) < 0;
        const excessAmountForThisPayment = hasExcessForThisPayment
          ? Math.abs(paymentTransaction?.pendingAmount || 0)
          : 0;

        // Calculate effective applied amount (original amount minus refunds)
        let effectiveAppliedAmount = paymentTransaction?.amountChanged || 0;

        // For cancelled entries with refunds, the net applied amount is what's left after refunds
        if (currentStatus === "CANCELLED" && hasRefundsForThisPayment) {
          effectiveAppliedAmount = Math.max(
            0,
            effectiveAppliedAmount - totalRefundForThisPayment,
          );
        }

        // Calculate total paid for this entry
        const totalPaidForEntry = (entry.transactions || [])
          .filter(
            (t: any) =>
              t.transactionType === "BALANCE_PAYMENT" && t.amountChanged > 0,
          )
          .reduce((sum: number, t: any) => sum + (t.amountChanged || 0), 0);

        // Calculate total refunded for this entry
        const totalRefundedForEntry = (entry.transactions || [])
          .filter((t: any) => t.transactionType === "REFUND_PAYMENT")
          .reduce(
            (sum: number, t: any) => sum + Math.abs(t.amountChanged || 0),
            0,
          );

        return {
          isFullyPaid: item.isFullyPaid || false,
          entry: {
            _id: entry._id,
            entryNumber: entry.entryNumber,
            entryKey: entry.entryKey,
            transactions: entry.transactions || [],
            currentStatus: currentStatus,
            pendingAmount: pendingAmount,
            hasOverpayment: pendingAmount < 0,
            totalExcess: pendingAmount < 0 ? Math.abs(pendingAmount) : 0,
            totalPaid: totalPaidForEntry,
            totalRefunded: totalRefundedForEntry,
          },
          paymentInfo: {
            amountApplied: effectiveAppliedAmount,
            originalAmountApplied: paymentTransaction?.amountChanged || 0,
            hasExcess: hasExcessForThisPayment,
            excessAmount: excessAmountForThisPayment,
            refundAmountForThisPayment: totalRefundForThisPayment,
            hasRefundsForThisPayment: hasRefundsForThisPayment,
          },
        };
      } catch (error) {
        console.error(`Error enriching entry ${entryId}:`, error);
        return null;
      }
    }),
  );

  const filteredEntryList = enrichedEntryList.filter(
    (item): item is any => item !== null,
  );

  let totalAppliedAmount = 0;
  let totalOriginalAmount = 0;
  let totalExcessAmount = 0;
  let hasAnyExcess = false;
  let totalRefundAmount = 0;
  let hasAnyRefunds = false;

  filteredEntryList.forEach((item) => {
    totalAppliedAmount += item.paymentInfo?.amountApplied || 0;
    totalOriginalAmount += item.paymentInfo?.originalAmountApplied || 0;
    totalExcessAmount += item.paymentInfo?.excessAmount || 0;
    totalRefundAmount += item.paymentInfo?.refundAmountForThisPayment || 0;
    if (item.paymentInfo?.hasExcess) hasAnyExcess = true;
    if (item.paymentInfo?.hasRefundsForThisPayment) hasAnyRefunds = true;
  });

  // Generate entries string with refund status for cancelled entries
  const entriesString = filteredEntryList
    .map((item) => {
      const entryStatus = item.entry.currentStatus;
      const totalPaidForEntry = item.entry.totalPaid || 0;
      const totalRefundedForEntry = item.entry.totalRefunded || 0;
      const refundableAmount = totalPaidForEntry - totalRefundedForEntry;
      const hasRefundsForEntry = totalRefundedForEntry > 0;

      if (entryStatus === "CANCELLED") {
        if (
          hasRefundsForEntry &&
          refundableAmount === 0 &&
          totalPaidForEntry > 0
        ) {
          return `${item.entry.entryNumber} (Fully Refunded)`;
        } else if (hasRefundsForEntry && refundableAmount > 0) {
          return `${item.entry.entryNumber} (Partially Refunded)`;
        } else if (totalPaidForEntry > 0 && refundableAmount > 0) {
          return `${item.entry.entryNumber} (Refund Pending)`;
        }
      }
      return item.entry.entryNumber;
    })
    .join(", ");

  // Also check existingEntries if provided
  const finalEntriesString =
    existingEntries && existingEntries.length > 0
      ? existingEntries
          .map((entry) => {
            // Get status from statuses array
            const entryStatus =
              entry.statuses && entry.statuses.length > 0
                ? entry.statuses[entry.statuses.length - 1]?.status
                : null;

            const totalPaidForEntry =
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

            const totalRefundedForEntry =
              entry.transactions
                ?.filter((t: any) => t.transactionType === "REFUND_PAYMENT")
                .reduce(
                  (sum: number, t: any) => sum + Math.abs(t.amountChanged || 0),
                  0,
                ) || 0;

            const refundableAmount = totalPaidForEntry - totalRefundedForEntry;

            if (entryStatus === "CANCELLED") {
              if (
                totalRefundedForEntry > 0 &&
                refundableAmount === 0 &&
                totalPaidForEntry > 0
              ) {
                return `${entry.entryNumber} (Fully Refunded)`;
              } else if (totalRefundedForEntry > 0 && refundableAmount > 0) {
                return `${entry.entryNumber} (Partially Refunded)`;
              } else if (totalPaidForEntry > 0 && refundableAmount > 0) {
                return `${entry.entryNumber} (Refund Pending)`;
              }
            }
            return entry.entryNumber;
          })
          .join(", ")
      : entriesString;

  return {
    _id: payment._id,
    payerName: payment.payerName,
    referenceNumber: payment.referenceNumber,
    amount: payment.amount,
    method: payment.method,
    paymentDate: payment.paymentDate,
    currentStatus:
      payment.statuses?.[payment.statuses.length - 1]?.status ||
      PaymentStatus.SENT,
    entries: finalEntriesString,
    appliedAmount: totalAppliedAmount || payment.amount,
    hasExcess: hasAnyExcess,
    excessAmount: totalExcessAmount,
    refundAmountForThisPayment: totalRefundAmount,
    hasRefundsForThisPayment: hasAnyRefunds,
    netAmountForThisPayment: totalAppliedAmount - totalRefundAmount,
    entryList: filteredEntryList.map((item) => ({
      isFullyPaid: item.isFullyPaid,
      entry: {
        _id: item.entry._id,
        entryNumber: item.entry.entryNumber,
        entryKey: item.entry.entryKey,
        transactions: item.entry.transactions,
        currentStatus: item.entry.currentStatus,
        totalPaid: item.entry.totalPaid || 0,
        totalRefunded: item.entry.totalRefunded || 0,
      },
    })),
  };
};

const paymentResolvers = {
  Query: {
    payment: compose(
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
        const payment = await Payment.findById(args._id)
          .populate({
            path: "entryList.entry",
            model: "Entry",
            populate: {
              path: "player1Entry player2Entry",
            },
          })
          .populate({
            path: "statuses.by",
          })
          .populate({
            path: "remarks.by",
          });

        if (!payment)
          throw new GraphQLError("Payment not found", {
            extensions: { code: "NOT_FOUND" },
          });

        return payment;
      } catch (error) {
        throw error;
      }
    }),
    paymentsByEntryId: compose(
      validateAuth({
        allowedRoles: [
          Role.ADMIN,
          Role.ORGANIZER,
          Role.SUPPORT,
          Role.ACCOUNTING,
        ],
      }),
    )(async (_: any, args: { entryId: string }, ctx: IContext) => {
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
            path: "entryList.entry",
            model: "Entry",
            populate: {
              path: "player1Entry player2Entry",
            },
          })
          .populate({
            path: "statuses.by",
            select: "name email",
          })
          .populate({
            path: "remarks.by",
            select: "name email",
          })
          .sort({ paymentDate: -1 });

        return payments;
      } catch (error) {
        throw error;
      }
    }),
    checkDuplicateReference: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.SUPPORT, Role.ACCOUNTING],
      }),
    )(async (_: any, args: { referenceNumber: string }) => {
      try {
        const payments = await Payment.find({
          referenceNumber: args.referenceNumber,
        })
          .populate({
            path: "entryList.entry",
            model: "Entry",
            populate: {
              path: "player1Entry player2Entry",
            },
          })
          .populate({
            path: "statuses.by",
            select:
              "name email contactNumber username role isActive createdAt updatedAt",
          })
          .populate({
            path: "remarks.by",
            select:
              "name email contactNumber username role isActive createdAt updatedAt",
          })
          .sort({ createdAt: -1 });

        return payments;
      } catch (error) {
        throw error;
      }
    }),
    checkDuplicateReferenceInPublic: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.SUPPORT, Role.ACCOUNTING],
      }),
    )(async (_: any, args: { referenceNumber: string }) => {
      try {
        const payments = await Payment.find({
          referenceNumber: args.referenceNumber,
        })
          .populate({
            path: "entryList.entry",
            model: "Entry",
            populate: {
              path: "player1Entry player2Entry",
            },
          })
          .populate({
            path: "statuses.by",
            select:
              "name email contactNumber username role isActive createdAt updatedAt",
          })
          .populate({
            path: "remarks.by",
            select:
              "name email contactNumber username role isActive createdAt updatedAt",
          })
          .sort({ createdAt: -1 });

        return payments;
      } catch (error) {
        throw error;
      }
    }),

  payments: compose(
  validateAuth({
    allowedRoles: [
      Role.ADMIN,
      Role.ORGANIZER,
      Role.SUPPORT,
      Role.ACCOUNTING,
    ],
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
        const { type, id } = fromCursor(after);
        if (type !== "payment") throw new Error("Invalid cursor");
        matchStage._id = {
          ...(sort && sort?.order === "ASC"
            ? { $gt: new Types.ObjectId(id) }
            : { $lt: new Types.ObjectId(id) }),
        };
      }

      const pipeline: PipelineStage[] = [
        {
          $lookup: {
            from: "entries",
            localField: "entryList.entry",
            foreignField: "_id",
            as: "populatedEntries",
          },
        },
        {
          $addFields: {
            currentStatus: {
              $arrayElemAt: ["$statuses.status", -1],
            },
            // First, enhance populatedEntries with their current status
            populatedEntriesWithStatus: {
              $map: {
                input: "$populatedEntries",
                as: "entry",
                in: {
                  $mergeObjects: [
                    "$$entry",
                    {
                      currentStatus: {
                        $arrayElemAt: ["$$entry.statuses.status", -1],
                      },
                    },
                  ],
                },
              },
            },
          },
        },
        {
          $addFields: {
            entries: {
              $reduce: {
                input: "$populatedEntriesWithStatus.entryNumber",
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
            // Now use populatedEntriesWithStatus for entryList
            entryList: {
              $map: {
                input: {
                  $filter: {
                    input: "$entryList",
                    as: "item",
                    cond: { $ne: ["$$item.entry", null] },
                  },
                },
                as: "item",
                in: {
                  isFullyPaid: "$$item.isFullyPaid",
                  entry: {
                    $cond: {
                      if: { $ne: ["$$item.entry", null] },
                      then: {
                        $arrayElemAt: [
                          {
                            $filter: {
                              input: "$populatedEntriesWithStatus",
                              as: "entry",
                              cond: { $eq: ["$$entry._id", "$$item.entry"] },
                            },
                          },
                          0,
                        ],
                      },
                      else: null,
                    },
                  },
                },
              },
            },
            excessAmount: {
              $sum: {
                $map: {
                  input: "$populatedEntriesWithStatus",
                  as: "entry",
                  in: {
                    $let: {
                      vars: {
                        // Get all BALANCE_PAYMENT transactions for this payment
                        paymentTransactions: {
                          $filter: {
                            input: { $ifNull: ["$$entry.transactions", []] },
                            as: "transaction",
                            cond: {
                              $and: [
                                { $eq: ["$$transaction.transactionId", { $toString: "$_id" }] },
                                { $eq: ["$$transaction.transactionType", "BALANCE_PAYMENT"] },
                              ],
                            },
                          },
                        },
                        // Get all REFUND_PAYMENT transactions for this payment
                        refundTransactions: {
                          $filter: {
                            input: { $ifNull: ["$$entry.transactions", []] },
                            as: "transaction",
                            cond: {
                              $and: [
                                { $eq: ["$$transaction.transactionId", { $toString: "$_id" }] },
                                { $eq: ["$$transaction.transactionType", "REFUND_PAYMENT"] },
                              ],
                            },
                          },
                        },
                      },
                      in: {
                        $max: [
                          0,
                          {
                            $subtract: [
                              // Total amount from BALANCE_PAYMENT transactions
                              {
                                $sum: {
                                  $map: {
                                    input: "$$paymentTransactions",
                                    as: "pt",
                                    in: "$$pt.amountChanged",
                                  },
                                },
                              },
                              // Subtract total refund amount
                              {
                                $sum: {
                                  $map: {
                                    input: "$$refundTransactions",
                                    as: "rt",
                                    in: { $abs: "$$rt.amountChanged" },
                                  },
                                },
                              },
                            ],
                          },
                        ],
                      },
                    },
                  },
                },
              },
            },
            hasExcess: {
              $gt: [
                {
                  $sum: {
                    $map: {
                      input: "$populatedEntriesWithStatus",
                      as: "entry",
                      in: {
                        $let: {
                          vars: {
                            paymentTransactions: {
                              $filter: {
                                input: { $ifNull: ["$$entry.transactions", []] },
                                as: "transaction",
                                cond: {
                                  $and: [
                                    { $eq: ["$$transaction.transactionId", { $toString: "$_id" }] },
                                    { $eq: ["$$transaction.transactionType", "BALANCE_PAYMENT"] },
                                  ],
                                },
                              },
                            },
                            refundTransactions: {
                              $filter: {
                                input: { $ifNull: ["$$entry.transactions", []] },
                                as: "transaction",
                                cond: {
                                  $and: [
                                    { $eq: ["$$transaction.transactionId", { $toString: "$_id" }] },
                                    { $eq: ["$$transaction.transactionType", "REFUND_PAYMENT"] },
                                  ],
                                },
                              },
                            },
                          },
                          in: {
                            $subtract: [
                              { $sum: "$$paymentTransactions.amountChanged" },
                              {
                                $sum: {
                                  $map: {
                                    input: "$$refundTransactions",
                                    as: "rt",
                                    in: { $abs: "$$rt.amountChanged" },
                                  },
                                },
                              },
                            ],
                          },
                        },
                      },
                    },
                  },
                },
                0,
              ],
            },
            // Keep the original appliedAmount for reference
            appliedAmount: {
              $sum: {
                $map: {
                  input: "$populatedEntriesWithStatus",
                  as: "entry",
                  in: {
                    $reduce: {
                      input: {
                        $filter: {
                          input: { $ifNull: ["$$entry.transactions", []] },
                          as: "transaction",
                          cond: {
                            $and: [
                              {
                                $eq: [
                                  "$$transaction.transactionId",
                                  { $toString: "$_id" },
                                ],
                              },
                              {
                                $eq: [
                                  "$$transaction.transactionType",
                                  "BALANCE_PAYMENT",
                                ],
                              },
                            ],
                          },
                        },
                      },
                      initialValue: 0,
                      in: { $add: ["$$value", "$$this.amountChanged"] },
                    },
                  },
                },
              },
            },
            // Calculate refund amount specifically for this payment
            refundAmountForThisPayment: {
              $sum: {
                $map: {
                  input: "$populatedEntriesWithStatus",
                  as: "entry",
                  in: {
                    $reduce: {
                      input: {
                        $filter: {
                          input: { $ifNull: ["$$entry.transactions", []] },
                          as: "transaction",
                          cond: {
                            $and: [
                              {
                                $eq: [
                                  "$$transaction.transactionId",
                                  { $toString: "$_id" },
                                ],
                              },
                              {
                                $eq: [
                                  "$$transaction.transactionType",
                                  "REFUND_PAYMENT",
                                ],
                              },
                            ],
                          },
                        },
                      },
                      initialValue: 0,
                      in: {
                        $add: ["$$value", { $abs: "$$this.amountChanged" }],
                      },
                    },
                  },
                },
              },
            },
            // Calculate if this payment had any refunds
            hasRefundsForThisPayment: {
              $gt: [
                {
                  $size: {
                    $filter: {
                      input: "$populatedEntriesWithStatus",
                      as: "entry",
                      cond: {
                        $gt: [
                          {
                            $size: {
                              $filter: {
                                input: {
                                  $ifNull: ["$$entry.transactions", []],
                                },
                                as: "transaction",
                                cond: {
                                  $and: [
                                    {
                                      $eq: [
                                        "$$transaction.transactionId",
                                        { $toString: "$_id" },
                                      ],
                                    },
                                    {
                                      $eq: [
                                        "$$transaction.transactionType",
                                        "REFUND_PAYMENT",
                                      ],
                                    },
                                  ],
                                },
                              },
                            },
                          },
                          0,
                        ],
                      },
                    },
                  },
                },
                0,
              ],
            },
            // Net amount after refunds (for this payment only)
            netAmountForThisPayment: {
              $subtract: [
                {
                  $sum: {
                    $map: {
                      input: "$populatedEntriesWithStatus",
                      as: "entry",
                      in: {
                        $reduce: {
                          input: {
                            $filter: {
                              input: {
                                $ifNull: ["$$entry.transactions", []],
                              },
                              as: "transaction",
                              cond: {
                                $and: [
                                  {
                                    $eq: [
                                      "$$transaction.transactionId",
                                      { $toString: "$_id" },
                                    ],
                                  },
                                  {
                                    $eq: [
                                      "$$transaction.transactionType",
                                      "BALANCE_PAYMENT",
                                    ],
                                  },
                                ],
                              },
                            },
                          },
                          initialValue: 0,
                          in: { $add: ["$$value", "$$this.amountChanged"] },
                        },
                      },
                    },
                  },
                },
                {
                  $sum: {
                    $map: {
                      input: "$populatedEntriesWithStatus",
                      as: "entry",
                      in: {
                        $reduce: {
                          input: {
                            $filter: {
                              input: {
                                $ifNull: ["$$entry.transactions", []],
                              },
                              as: "transaction",
                              cond: {
                                $and: [
                                  {
                                    $eq: [
                                      "$$transaction.transactionId",
                                      { $toString: "$_id" },
                                    ],
                                  },
                                  {
                                    $eq: [
                                      "$$transaction.transactionType",
                                      "REFUND_PAYMENT",
                                    ],
                                  },
                                ],
                              },
                            },
                          },
                          initialValue: 0,
                          in: {
                            $add: [
                              "$$value",
                              { $abs: "$$this.amountChanged" },
                            ],
                          },
                        },
                      },
                    },
                  },
                },
              ],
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
            _id: 1,
            payerName: 1,
            referenceNumber: 1,
            amount: 1,
            method: 1,
            paymentDate: 1,
            currentStatus: 1,
            entries: 1,
            entryList: 1,
            appliedAmount: 1,
            hasExcess: 1,
            excessAmount: 1,
            refundAmountForThisPayment: 1,
            hasRefundsForThisPayment: 1,
            netAmountForThisPayment: 1,
          },
        },
      ];

      let data = await Payment.aggregate(pipeline);

      const edges = data.slice(0, first).map((edge) => ({
        node: edge,
        cursor: toCursor("payment", edge._id.toString()),
      }));

      const total = await Payment.aggregate([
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
      console.error(error);
      throw error;
    }
  },
),

    // payments: compose(
//   validateAuth({
//     allowedRoles: [
//       Role.ADMIN,
//       Role.ORGANIZER,
//       Role.SUPPORT,
//       Role.ACCOUNTING,
//     ],
//   }),
// )(
//   async (
//     _: any,
//     { first, after, search, filter, sort }: IDataTableInput,
//   ) => {
//     try {
//       const matchStage: Record<string, any> = {};

//       // Handle global search
//       if (search)
//         matchStage.$or = [
//           { payerName: { $regex: search, $options: "i" } },
//           { referenceNumber: { $regex: search, $options: "i" } },
//           { method: { $regex: search, $options: "i" } },
//           {
//             "entryList.entry.entryNumber": {
//               $regex: search,
//               $options: "i",
//             },
//           },
//         ];

//       // Handle filters
//       if (filter && filter.length)
//         matchStage.$and = filter.map(({ key, value, type }) => {
//           // ... your existing filter logic
//         });

//       // Handle Cursor Pagination
//       if (after) {
//         const { type, id } = fromCursor(after);
//         if (type !== "payment") throw new Error("Invalid cursor");
//         matchStage._id = {
//           ...(sort && sort?.order === "ASC"
//             ? { $gt: new Types.ObjectId(id) }
//             : { $lt: new Types.ObjectId(id) }),
//         };
//       }

//       const pipeline: PipelineStage[] = [
//         {
//           $lookup: {
//             from: "entries",
//             localField: "entryList.entry",
//             foreignField: "_id",
//             as: "populatedEntries",
//           },
//         },
//         {
//           $addFields: {
//             currentStatus: {
//               $arrayElemAt: ["$statuses.status", -1],
//             },
//             // Build entryList with proper entry objects
//             entryListWithDetails: {
//               $map: {
//                 input: "$entryList",
//                 as: "item",
//                 in: {
//                   isFullyPaid: "$$item.isFullyPaid",
//                   entry: {
//                     $arrayElemAt: [
//                       {
//                         $filter: {
//                           input: "$populatedEntries",
//                           as: "entry",
//                           cond: { $eq: ["$$entry._id", "$$item.entry"] },
//                         },
//                       },
//                       0,
//                     ],
//                   },
//                 },
//               },
//             },
//           },
//         },
//         {
//           $addFields: {
//             // FIXED: Get entry numbers from each payment's OWN entryList
//             entries: {
//               $let: {
//                 vars: {
//                   entryNumbers: {
//                     $map: {
//                       input: {
//                         $filter: {
//                           input: "$entryListWithDetails",
//                           as: "item",
//                           cond: { $ne: ["$$item.entry", null] },
//                         },
//                       },
//                       as: "item",
//                       in: "$$item.entry.entryNumber",
//                     },
//                   },
//                 },
//                 in: {
//                   $cond: {
//                     if: { $eq: [{ $size: "$$entryNumbers" }, 0] },
//                     then: "",
//                     else: {
//                       $reduce: {
//                         input: "$$entryNumbers",
//                         initialValue: "",
//                         in: {
//                           $cond: [
//                             { $eq: ["$$value", ""] },
//                             "$$this",
//                             { $concat: ["$$value", ", ", "$$this"] },
//                           ],
//                         },
//                       },
//                     },
//                   },
//                 },
//               },
//             },
//             // Use the detailed entryList
//             entryList: {
//               $filter: {
//                 input: "$entryListWithDetails",
//                 as: "item",
//                 cond: { $ne: ["$$item.entry", null] },
//               },
//             },
//             excessAmount: {
//               $sum: {
//                 $map: {
//                   input: "$populatedEntries",
//                   as: "entry",
//                   in: {
//                     $reduce: {
//                       input: {
//                         $filter: {
//                           input: { $ifNull: ["$$entry.transactions", []] },
//                           as: "transaction",
//                           cond: {
//                             $and: [
//                               {
//                                 $eq: [
//                                   "$$transaction.transactionId",
//                                   { $toString: "$_id" },
//                                 ],
//                               },
//                               {
//                                 $eq: [
//                                   "$$transaction.transactionType",
//                                   "BALANCE_PAYMENT",
//                                 ],
//                               },
//                               { $lt: ["$$transaction.pendingAmount", 0] },
//                             ],
//                           },
//                         },
//                       },
//                       initialValue: 0,
//                       in: {
//                         $add: ["$$value", { $abs: "$$this.pendingAmount" }],
//                       },
//                     },
//                   },
//                 },
//               },
//             },
//             hasExcess: {
//               $gt: [
//                 {
//                   $sum: {
//                     $map: {
//                       input: "$populatedEntries",
//                       as: "entry",
//                       in: {
//                         $reduce: {
//                           input: {
//                             $filter: {
//                               input: {
//                                 $ifNull: ["$$entry.transactions", []],
//                               },
//                               as: "transaction",
//                               cond: {
//                                 $and: [
//                                   {
//                                     $eq: [
//                                       "$$transaction.transactionId",
//                                       { $toString: "$_id" },
//                                     ],
//                                   },
//                                   {
//                                     $eq: [
//                                       "$$transaction.transactionType",
//                                       "BALANCE_PAYMENT",
//                                     ],
//                                   },
//                                   {
//                                     $lt: ["$$transaction.pendingAmount", 0],
//                                   },
//                                 ],
//                               },
//                             },
//                           },
//                           initialValue: 0,
//                           in: { $add: ["$$value", 1] },
//                         },
//                       },
//                     },
//                   },
//                 },
//                 0,
//               ],
//             },
//             appliedAmount: {
//               $sum: {
//                 $map: {
//                   input: "$populatedEntries",
//                   as: "entry",
//                   in: {
//                     $reduce: {
//                       input: {
//                         $filter: {
//                           input: { $ifNull: ["$$entry.transactions", []] },
//                           as: "transaction",
//                           cond: {
//                             $and: [
//                               {
//                                 $eq: [
//                                   "$$transaction.transactionId",
//                                   { $toString: "$_id" },
//                                 ],
//                               },
//                               {
//                                 $eq: [
//                                   "$$transaction.transactionType",
//                                   "BALANCE_PAYMENT",
//                                 ],
//                               },
//                             ],
//                           },
//                         },
//                       },
//                       initialValue: 0,
//                       in: { $add: ["$$value", "$$this.amountChanged"] },
//                     },
//                   },
//                 },
//               },
//             },
//             refundAmountForThisPayment: {
//               $sum: {
//                 $map: {
//                   input: "$populatedEntries",
//                   as: "entry",
//                   in: {
//                     $reduce: {
//                       input: {
//                         $filter: {
//                           input: { $ifNull: ["$$entry.transactions", []] },
//                           as: "transaction",
//                           cond: {
//                             $and: [
//                               {
//                                 $eq: [
//                                   "$$transaction.transactionId",
//                                   { $toString: "$_id" },
//                                 ],
//                               },
//                               {
//                                 $eq: [
//                                   "$$transaction.transactionType",
//                                   "REFUND_PAYMENT",
//                                 ],
//                               },
//                             ],
//                           },
//                         },
//                       },
//                       initialValue: 0,
//                       in: {
//                         $add: ["$$value", { $abs: "$$this.amountChanged" }],
//                       },
//                     },
//                   },
//                 },
//               },
//             },
//             hasRefundsForThisPayment: {
//               $gt: [
//                 {
//                   $size: {
//                     $filter: {
//                       input: "$populatedEntries",
//                       as: "entry",
//                       cond: {
//                         $gt: [
//                           {
//                             $size: {
//                               $filter: {
//                                 input: {
//                                   $ifNull: ["$$entry.transactions", []],
//                                 },
//                                 as: "transaction",
//                                 cond: {
//                                   $and: [
//                                     {
//                                       $eq: [
//                                         "$$transaction.transactionId",
//                                         { $toString: "$_id" },
//                                       ],
//                                     },
//                                     {
//                                       $eq: [
//                                         "$$transaction.transactionType",
//                                         "REFUND_PAYMENT",
//                                       ],
//                                     },
//                                   ],
//                                 },
//                               },
//                             },
//                           },
//                           0,
//                         ],
//                       },
//                     },
//                   },
//                 },
//                 0,
//               ],
//             },
//             netAmountForThisPayment: {
//               $subtract: [
//                 {
//                   $sum: {
//                     $map: {
//                       input: "$populatedEntries",
//                       as: "entry",
//                       in: {
//                         $reduce: {
//                           input: {
//                             $filter: {
//                               input: {
//                                 $ifNull: ["$$entry.transactions", []],
//                               },
//                               as: "transaction",
//                               cond: {
//                                 $and: [
//                                   {
//                                     $eq: [
//                                       "$$transaction.transactionId",
//                                       { $toString: "$_id" },
//                                     ],
//                                   },
//                                   {
//                                     $eq: [
//                                       "$$transaction.transactionType",
//                                       "BALANCE_PAYMENT",
//                                     ],
//                                   },
//                                 ],
//                               },
//                             },
//                           },
//                           initialValue: 0,
//                           in: { $add: ["$$value", "$$this.amountChanged"] },
//                         },
//                       },
//                     },
//                   },
//                 },
//                 {
//                   $sum: {
//                     $map: {
//                       input: "$populatedEntries",
//                       as: "entry",
//                       in: {
//                         $reduce: {
//                           input: {
//                             $filter: {
//                               input: {
//                                 $ifNull: ["$$entry.transactions", []],
//                               },
//                               as: "transaction",
//                               cond: {
//                                 $and: [
//                                   {
//                                     $eq: [
//                                       "$$transaction.transactionId",
//                                       { $toString: "$_id" },
//                                     ],
//                                   },
//                                   {
//                                     $eq: [
//                                       "$$transaction.transactionType",
//                                       "REFUND_PAYMENT",
//                                     ],
//                                   },
//                                 ],
//                               },
//                             },
//                           },
//                           initialValue: 0,
//                           in: {
//                             $add: [
//                               "$$value",
//                               { $abs: "$$this.amountChanged" },
//                             ],
//                           },
//                         },
//                       },
//                     },
//                   },
//                 },
//               ],
//             },
//           },
//         },
//         { $match: matchStage },
//         {
//           $sort: {
//             ...(sort
//               ? { [sort.key]: sort.order === "ASC" ? 1 : -1 }
//               : { _id: -1 }),
//           },
//         },
//         { $limit: first + 1 },
//         {
//           $project: {
//             _id: 1,
//             payerName: 1,
//             referenceNumber: 1,
//             amount: 1,
//             method: 1,
//             paymentDate: 1,
//             currentStatus: 1,
//             entries: 1,
//             entryList: 1,
//             appliedAmount: 1,
//             hasExcess: 1,
//             excessAmount: 1,
//             refundAmountForThisPayment: 1,
//             hasRefundsForThisPayment: 1,
//             netAmountForThisPayment: 1,
//           },
//         },
//       ];

//       let data = await Payment.aggregate(pipeline);

//       const edges = data.slice(0, first).map((edge) => ({
//         node: edge,
//         cursor: toCursor("payment", edge._id.toString()),
//       }));

//       const total = await Payment.aggregate([
//         {
//           $match: (() => {
//             const { _id, ...rest } = matchStage;
//             return rest;
//           })(),
//         },
//         { $count: "total" },
//       ]).then((res) => (res[0] ? res[0].total : 0));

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
//       };
//     } catch (error) {
//       console.error(error);
//       throw error;
//     }
//   },
// ),

  },
  Mutation: {
    //  Dili Split
    // createPayment: compose(
    //   validateAuth({
    //     requireSignIn: false,
    //   }),
    // )(async (_: any, args: { input: IPaymentInput }, ctx: IContext) => {
    //   try {
    //     const entryNumbers = args.input.entryList.flatMap((e) => e.entry);

    //     const userId = ctx.user?._id;

    //     const existingEntries = await Entry.find({
    //       entryNumber: { $in: entryNumbers },
    //     }).populate([
    //       {
    //         path: "event",
    //         populate: { path: "tournament" },
    //       },
    //     ]);

    //     const existingEntryNumbers = existingEntries.map((e) => e.entryNumber);
    //     const missingEntryNumbers = entryNumbers.filter(
    //       (num) => !existingEntryNumbers.includes(num),
    //     );

    //     if (missingEntryNumbers.length > 0) {
    //       throw new GraphQLError(
    //         `Entries not found: ${missingEntryNumbers.join(", ")}`,
    //         {
    //           extensions: { code: "NOT_FOUND" },
    //         },
    //       );
    //     }

    //     const latestEntryStatuses = existingEntries.map(
    //       (entry) => entry.statuses[entry.statuses.length - 1]?.status,
    //     );

    //     if (
    //       latestEntryStatuses.some(
    //         (status) =>
    //           ![
    //             EntryStatus.PAYMENT_PENDING,
    //             EntryStatus.PAYMENT_PARTIALLY_PAID,
    //             EntryStatus.PAYMENT_VERIFIED,
    //           ].includes(status as EntryStatus),
    //       )
    //     ) {
    //       throw new GraphQLError(
    //         `The following entries cannot be paid due to their current entry status: [${existingEntries
    //           .filter(
    //             (_, i) =>
    //               latestEntryStatuses[i] !== EntryStatus.PAYMENT_PENDING &&
    //               latestEntryStatuses[i] !==
    //                 EntryStatus.PAYMENT_PARTIALLY_PAID &&
    //               latestEntryStatuses[i] !== EntryStatus.PAYMENT_VERIFIED,
    //           )
    //           .map((e) => e.entryNumber)
    //           .join(", ")}]`,
    //         {
    //           extensions: { code: "INVALID_OPERATION" },
    //         },
    //       );
    //     }

    //     type PaymentDistributionItem = {
    //       entryId: Types.ObjectId;
    //       entry: IEntry;
    //       amountPaid: number;
    //       isFullyPaid: boolean;
    //       newPendingAmount: number;
    //     };

    //     const entriesWithPending = existingEntries.map((entry) => {
    //       const lastTransaction =
    //         entry.transactions?.[entry.transactions?.length - 1];
    //       const pendingAmount = lastTransaction?.pendingAmount || 0;

    //       return {
    //         entry,
    //         pendingAmount,
    //       };
    //     });

    //     const totalPendingAmount = entriesWithPending.reduce(
    //       (sum, item) => sum + item.pendingAmount,
    //       0,
    //     );
    //     const totalPaymentAmount = args.input.amount;

    //     // Sort entries by pending amount (highest first)
    //     const sortedEntries = [...entriesWithPending].sort(
    //       (a, b) => b.pendingAmount - a.pendingAmount,
    //     );
    //     const paymentDistribution: PaymentDistributionItem[] = [];
    //     let remainingPayment = totalPaymentAmount;

    //     // Distribute payment to entries
    //     for (const entryItem of args.input.entryList) {
    //       const entryWithPending = entriesWithPending.find((item) =>
    //         entryItem.entry.includes(item.entry.entryNumber),
    //       );

    //       if (!entryWithPending) continue;
    //       if (remainingPayment <= 0) break;

    //       // Calculate amount for this entry - either full pending amount or remaining payment
    //       const amountForThisEntry = Math.min(
    //         remainingPayment,
    //         entryWithPending.pendingAmount,
    //       );
    //       const isFullyPaid =
    //         amountForThisEntry >= entryWithPending.pendingAmount;

    //       // Calculate new pending amount (can be negative if overpaid)
    //       const newPendingAmount =
    //         entryWithPending.pendingAmount - amountForThisEntry;

    //       paymentDistribution.push({
    //         entryId: entryWithPending.entry._id,
    //         entry: entryWithPending.entry,
    //         amountPaid: amountForThisEntry,
    //         isFullyPaid,
    //         newPendingAmount: newPendingAmount,
    //       });

    //       remainingPayment -= amountForThisEntry;
    //     }

    //     const lastEntry = paymentDistribution[paymentDistribution.length - 1];
    //     if (lastEntry) {
    //       lastEntry.newPendingAmount -= remainingPayment;
    //       lastEntry.amountPaid += remainingPayment;
    //     }

    //     const totalOverpayment = remainingPayment > 0 ? remainingPayment : 0;

    //     const payment = await Payment.create({
    //       ...args.input,
    //       entryList: paymentDistribution.map((item) => ({
    //         entry: [item.entryId],
    //         isFullyPaid: item.isFullyPaid,
    //       })),
    //       statuses: [
    //         {
    //           status: PaymentStatus.SENT,
    //           date: new Date(),
    //           by: ctx.user?._id,
    //         },
    //       ],
    //     });

    //     if (userId) {
    //       try {
    //         const Log = logsModel;

    //         const entryNumbersList = existingEntries
    //           .map((e) => e.entryNumber)
    //           .join(", ");
    //         const payerName = args.input.payerName || "Anonymous";
    //         const paymentMethod = args.input.method || "Unknown";

    //         await Log.create({
    //           user: userId,
    //           action: `Created payment ${payment.referenceNumber} for entries: ${entryNumbersList}`,
    //           metadata: {
    //             paymentId: payment._id,
    //             referenceNumber: payment.referenceNumber,
    //             amount: payment.amount,
    //             method: paymentMethod,
    //             payerName: payerName,
    //             paymentDate: payment.paymentDate,
    //             entries: entryNumbersList,
    //             entryCount: existingEntries.length,
    //             createdBy: {
    //               userId: userId,
    //               email: ctx.user?.email,
    //               name: ctx.user?.name,
    //             },
    //             distribution: paymentDistribution.map((dist) => ({
    //               entryNumber: dist.entry.entryNumber,
    //               amountPaid: dist.amountPaid,
    //               isFullyPaid: dist.isFullyPaid,
    //               newPendingAmount: dist.newPendingAmount,
    //             })),
    //             totalPendingAmount: totalPendingAmount,
    //             totalPaymentAmount: totalPaymentAmount,
    //             overpayment: totalOverpayment,
    //           },
    //         });
    //       } catch (logError) {
    //         console.error("Failed to create payment log:", logError);
    //       }
    //     } else {
    //       console.error(
    //         `Payment created anonymously: ${payment.referenceNumber}`,
    //       );
    //     }

    //     await Promise.all(
    //       paymentDistribution.map(async (dist) => {
    //         const thisEntry = dist.entry;

    //         // Determine new status based on pending amount
    //         let newStatus: EntryStatus;
    //         if (dist.newPendingAmount < 0) {
    //           // Overpayment case - still considered paid but with excess
    //           newStatus = EntryStatus.PAYMENT_PAID;
    //         } else if (dist.newPendingAmount === 0) {
    //           newStatus = EntryStatus.PAYMENT_PAID;
    //         } else {
    //           newStatus = EntryStatus.PAYMENT_PARTIALLY_PAID;
    //         }

    //         const newTransaction = {
    //           transactionId: payment._id.toString(),
    //           transactionType: TransactionType.BALANCE_PAYMENT,
    //           pendingAmount: dist.newPendingAmount,
    //           amountChanged: dist.amountPaid,
    //           transactionDate: new Date(),
    //         };

    //         const updatedEntry = await Entry.findByIdAndUpdate(
    //           thisEntry._id,
    //           {
    //             $push: {
    //               statuses: {
    //                 status: newStatus,
    //                 date: new Date(),
    //                 by: ctx.user?._id || null,
    //                 reason: `Payment of ₱${dist.amountPaid.toFixed(2)} - Payment Ref: ${payment.referenceNumber}${dist.newPendingAmount < 0 ? ` (Excess: ₱${Math.abs(dist.newPendingAmount).toFixed(2)})` : ""}`,
    //               },
    //               transactions: newTransaction,
    //             },
    //           },
    //           {
    //             new: true,
    //             populate: {
    //               path: "event",
    //               populate: { path: "tournament" },
    //             },
    //           },
    //         );

    //         if (!updatedEntry) return;

    //         // Calculate all the fields needed for the frontend
    //         const lastTransaction =
    //           updatedEntry.transactions?.[updatedEntry.transactions.length - 1];
    //         const pendingAmount = lastTransaction?.pendingAmount ?? 0;
    //         const hasOverpayment = pendingAmount < 0;
    //         const totalExcess = hasOverpayment ? Math.abs(pendingAmount) : 0;

    //         // Calculate total paid from all BALANCE_PAYMENT transactions
    //         const totalPaid =
    //           updatedEntry.transactions
    //             ?.filter(
    //               (t) =>
    //                 t.transactionType === TransactionType.BALANCE_PAYMENT &&
    //                 t.amountChanged > 0,
    //             )
    //             .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0;

    //         // Calculate total refund amount
    //         const totalRefundAmount =
    //           updatedEntry.transactions
    //             ?.filter(
    //               (t) => t.transactionType === TransactionType.REFUND_PAYMENT,
    //             )
    //             .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

    //         const hasRefunds = totalRefundAmount > 0;

    //         // For individual entry logs - only create if user is authenticated
    //         if (userId) {
    //           try {
    //             const Log = logsModel;
    //             const player1Name = `${thisEntry.player1Entry.firstName} ${thisEntry.player1Entry.lastName}`;
    //             const player2Name = thisEntry.player2Entry
    //               ? `${thisEntry.player2Entry.firstName} ${thisEntry.player2Entry.lastName}`
    //               : null;

    //             await Log.create({
    //               user: userId,
    //               action: `Updated entry ${thisEntry.entryNumber} with payment ${payment.referenceNumber}`,
    //               metadata: {
    //                 entryNumber: thisEntry.entryNumber,
    //                 paymentReference: payment.referenceNumber,
    //                 amountPaid: dist.amountPaid,
    //                 newPendingAmount: dist.newPendingAmount,
    //                 isFullyPaid: dist.isFullyPaid,
    //                 hasExcess: dist.newPendingAmount < 0,
    //                 excessAmount:
    //                   dist.newPendingAmount < 0
    //                     ? Math.abs(dist.newPendingAmount)
    //                     : 0,
    //                 newStatus: newStatus,
    //                 player1: player1Name,
    //                 player2: player2Name,
    //                 eventName: (thisEntry.event as any)?.name,
    //                 tournamentName: (thisEntry.event as any)?.tournament?.name,
    //                 updatedBy: {
    //                   userId: userId,
    //                   email: ctx.user?.email,
    //                   name: ctx.user?.name,
    //                 },
    //               },
    //             });
    //           } catch (entryLogError) {
    //             console.error(
    //               `Failed to create log for entry ${thisEntry.entryNumber}:`,
    //               entryLogError,
    //             );
    //           }
    //         }

    //         const hasOverPayment = dist.newPendingAmount < 0;
    //         const totalExcessAmount = hasOverPayment
    //           ? Math.abs(dist.newPendingAmount)
    //           : 0;

    //         // Publish with all the fields needed for the frontend
    //         pubsub.publish("ENTRY_CHANGED", {
    //           entryChanged: {
    //             type: dist.isFullyPaid ? "PAID" : "PARTIALLY_PAID",
    //             entry: {
    //               _id: updatedEntry._id,
    //               dateUpdated: new Date(),
    //               entryNumber: updatedEntry.entryNumber,
    //               entryKey: updatedEntry.entryKey,
    //               playerList: {
    //                 player1Name:
    //                   updatedEntry.player1Entry.firstName +
    //                   " " +
    //                   updatedEntry.player1Entry.lastName,
    //                 player2Name: updatedEntry.player2Entry
    //                   ? updatedEntry.player2Entry.firstName +
    //                     " " +
    //                     updatedEntry.player2Entry.lastName
    //                   : null,
    //               },
    //               eventName: (updatedEntry.event as any).name,
    //               tournamentName: (updatedEntry.event as any).tournament?.name,
    //               club: updatedEntry.club,
    //               isInSoftware: updatedEntry.isInSoftware,
    //               isEarlyBird: updatedEntry.isEarlyBird,
    //               currentStatus: newStatus,
    //               hasOverpayment: hasOverPayment,
    //               totalExcess: totalExcessAmount,
    //               pendingAmount: dist.newPendingAmount,
    //               latestPaymentAmount: dist.amountPaid,
    //               totalRefundAmount: totalRefundAmount,
    //               hasRefunds: hasRefunds,
    //               totalPaid: totalPaid,
    //               transactions: updatedEntry.transactions,
    //             },
    //           },
    //         });
    //       }),
    //     );

    //     // Enrich payment data for subscription
    //     const enrichedPayment = await enrichPaymentForSubscription(
    //       payment,
    //       existingEntries,
    //     );

    //     pubsub.publish(SUB_TRIGGER, {
    //       paymentChanged: {
    //         type: "CREATE",
    //         payment: enrichedPayment,
    //       },
    //     });

    //     const tournament = existingEntries[0]?.event?.tournament;
    //     const allPlayersEmails = existingEntries
    //       .flatMap((entry) => [
    //         entry.player1Entry.email,
    //         entry.player2Entry?.email,
    //       ])
    //       .filter(
    //         (email, index, self) => email && self.indexOf(email) === index,
    //       );

    //     await transporter.sendMail({
    //       from: `"${tournament?.name}" <${process.env.SMTP_USER}>`,
    //       to: allPlayersEmails.filter(Boolean).join(", "),
    //       replyTo: process.env.REPLY_TO,
    //       cc: process.env.CC,
    //       subject: `${tournament?.name} | Payment Sent Under Review`,
    //       html: await render(
    //         createElement(PaymentSentEmail, {
    //           payment,
    //           entries: existingEntries,
    //           tournament: tournament as ITournament,
    //         }),
    //       ),
    //     });

    //     return {
    //       ok: true,
    //       message: "Payment successfully saved",
    //     };
    //   } catch (error) {
    //     if (ctx.user?._id) {
    //       try {
    //         const Log = logsModel;
    //         await Log.create({
    //           user: ctx.user._id,
    //           action: `Failed to create payment`,
    //           metadata: {
    //             error: (error as any).message,
    //             entryNumbers: args.input.entryList
    //               .flatMap((e) => e.entry)
    //               .join(", "),
    //             amount: args.input.amount,
    //             attemptedBy: {
    //               userId: ctx.user._id,
    //               email: ctx.user.email,
    //               name: ctx.user.name,
    //             },
    //           },
    //         });
    //       } catch (logError) {
    //         console.error("Failed to create error log:", logError);
    //       }
    //     }

    //     throw error;
    //   }
    // }),

    // Not Split if bulk payment
    // createPaymentByAdmin: compose(
    //   validateAuth({
    //     allowedRoles: [
    //       Role.ADMIN,
    //       Role.ORGANIZER,
    //       Role.SUPPORT,
    //       Role.ACCOUNTING,
    //     ],
    //   }),
    //   validateInput(CreatePaymentSchema),
    // )(async (_: any, args: { input: IPaymentInput }, ctx: IContext) => {
    //   try {
    //     const entryNumbers = args.input.entryList.flatMap((e) => e.entry);

    //     const userId = ctx.user?._id;

    //     const existingEntries = await Entry.find({
    //       entryNumber: { $in: entryNumbers },
    //     }).populate([
    //       {
    //         path: "event",
    //         populate: { path: "tournament" },
    //       },
    //     ]);

    //     const existingEntryNumbers = existingEntries.map((e) => e.entryNumber);
    //     const missingEntryNumbers = entryNumbers.filter(
    //       (num) => !existingEntryNumbers.includes(num),
    //     );

    //     if (missingEntryNumbers.length > 0) {
    //       throw new GraphQLError(
    //         `Entries not found: ${missingEntryNumbers.join(", ")}`,
    //         {
    //           extensions: { code: "NOT_FOUND" },
    //         },
    //       );
    //     }

    //     const latestEntryStatuses = existingEntries.map(
    //       (entry) => entry.statuses[entry.statuses.length - 1]?.status,
    //     );

    //     if (
    //       latestEntryStatuses.some(
    //         (status) =>
    //           ![
    //             EntryStatus.PAYMENT_PENDING,
    //             EntryStatus.PAYMENT_PARTIALLY_PAID,
    //             EntryStatus.PAYMENT_VERIFIED,
    //           ].includes(status as EntryStatus),
    //       )
    //     ) {
    //       throw new GraphQLError(
    //         `The following entries cannot be paid due to their current entry status: [${existingEntries
    //           .filter(
    //             (_, i) =>
    //               latestEntryStatuses[i] !== EntryStatus.PAYMENT_PENDING &&
    //               latestEntryStatuses[i] !==
    //                 EntryStatus.PAYMENT_PARTIALLY_PAID &&
    //               latestEntryStatuses[i] !== EntryStatus.PAYMENT_VERIFIED,
    //           )
    //           .map((e) => e.entryNumber)
    //           .join(", ")}]`,
    //         {
    //           extensions: { code: "INVALID_OPERATION" },
    //         },
    //       );
    //     }

    //     type PaymentDistributionItem = {
    //       entryId: Types.ObjectId;
    //       entry: IEntry;
    //       amountPaid: number;
    //       isFullyPaid: boolean;
    //       newPendingAmount: number;
    //     };

    //     const entriesWithPending = existingEntries.map((entry) => {
    //       const lastTransaction =
    //         entry.transactions?.[entry.transactions?.length - 1];
    //       const pendingAmount = lastTransaction?.pendingAmount || 0;

    //       return {
    //         entry,
    //         pendingAmount,
    //       };
    //     });

    //     const totalPendingAmount = entriesWithPending.reduce(
    //       (sum, item) => sum + item.pendingAmount,
    //       0,
    //     );
    //     const totalPaymentAmount = args.input.amount;

    //     // Sort entries by pending amount (highest first)
    //     const sortedEntries = [...entriesWithPending].sort(
    //       (a, b) => b.pendingAmount - a.pendingAmount,
    //     );
    //     const paymentDistribution: PaymentDistributionItem[] = [];
    //     let remainingPayment = totalPaymentAmount;

    //     // Distribute payment to entries
    //     for (const entryItem of args.input.entryList) {
    //       const entryWithPending = entriesWithPending.find((item) =>
    //         entryItem.entry.includes(item.entry.entryNumber),
    //       );

    //       if (!entryWithPending) continue;
    //       if (remainingPayment <= 0) break;

    //       // Calculate amount for this entry - either full pending amount or remaining payment
    //       const amountForThisEntry = Math.min(
    //         remainingPayment,
    //         entryWithPending.pendingAmount,
    //       );
    //       const isFullyPaid =
    //         amountForThisEntry >= entryWithPending.pendingAmount;

    //       // Calculate new pending amount (can be negative if overpaid)
    //       const newPendingAmount =
    //         entryWithPending.pendingAmount - amountForThisEntry;

    //       paymentDistribution.push({
    //         entryId: entryWithPending.entry._id,
    //         entry: entryWithPending.entry,
    //         amountPaid: amountForThisEntry,
    //         isFullyPaid,
    //         newPendingAmount: newPendingAmount, // This will be negative for overpayments
    //       });

    //       remainingPayment -= amountForThisEntry;
    //     }

    //     // Handle remaining payment (overpayment) by adding to the last entry as excess
    //     const lastEntry = paymentDistribution[paymentDistribution.length - 1];
    //     if (lastEntry) {
    //       lastEntry.newPendingAmount -= remainingPayment;
    //       lastEntry.amountPaid += remainingPayment;
    //     }
    //     // Calculate if there's any overpayment for logging
    //     const totalOverpayment = remainingPayment > 0 ? remainingPayment : 0;

    //     const payment = await Payment.create({
    //       ...args.input,
    //       entryList: paymentDistribution.map((item) => ({
    //         entry: [item.entryId],
    //         isFullyPaid: item.isFullyPaid,
    //       })),
    //       statuses: [
    //         {
    //           status: PaymentStatus.SENT,
    //           date: new Date(),
    //           by: ctx.user?._id,
    //         },
    //       ],
    //     });

    //     if (userId) {
    //       try {
    //         const Log = logsModel;

    //         const entryNumbersList = existingEntries
    //           .map((e) => e.entryNumber)
    //           .join(", ");
    //         const payerName = args.input.payerName || "Anonymous";
    //         const paymentMethod = args.input.method || "Unknown";

    //         await Log.create({
    //           user: userId,
    //           action: `Created payment ${payment.referenceNumber} for entries: ${entryNumbersList}`,
    //           metadata: {
    //             paymentId: payment._id,
    //             referenceNumber: payment.referenceNumber,
    //             amount: payment.amount,
    //             method: paymentMethod,
    //             payerName: payerName,
    //             paymentDate: payment.paymentDate,
    //             entries: entryNumbersList,
    //             entryCount: existingEntries.length,
    //             createdBy: {
    //               userId: userId,
    //               email: ctx.user?.email,
    //               name: ctx.user?.name,
    //             },
    //             distribution: paymentDistribution.map((dist) => ({
    //               entryNumber: dist.entry.entryNumber,
    //               amountPaid: dist.amountPaid,
    //               isFullyPaid: dist.isFullyPaid,
    //               newPendingAmount: dist.newPendingAmount,
    //             })),
    //             totalPendingAmount: totalPendingAmount,
    //             totalPaymentAmount: totalPaymentAmount,
    //             overpayment: totalOverpayment,
    //           },
    //         });
    //       } catch (logError) {
    //         console.error("Failed to create payment log:", logError);
    //       }
    //     } else {
    //       console.error(
    //         `Payment created anonymously: ${payment.referenceNumber}`,
    //       );
    //     }

    //     await Promise.all(
    //       paymentDistribution.map(async (dist) => {
    //         const thisEntry = dist.entry;

    //         // Calculate total refunds so far
    //         const totalRefundsSoFar =
    //           thisEntry.transactions
    //             ?.filter(
    //               (t) => t.transactionType === TransactionType.REFUND_PAYMENT,
    //             )
    //             .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

    //         // Calculate total paid so far (including this payment)
    //         const totalPaidSoFar =
    //           (thisEntry.transactions
    //             ?.filter(
    //               (t) =>
    //                 t.transactionType === TransactionType.BALANCE_PAYMENT &&
    //                 t.amountChanged > 0,
    //             )
    //             .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0) +
    //           dist.amountPaid;

    //         // Calculate net paid after this payment and all refunds
    //         const netPaidAfterThisPayment = totalPaidSoFar - totalRefundsSoFar;

    //         // Calculate entry fee
    //         const eventPrice =
    //           thisEntry.event.type === "DOUBLES"
    //             ? thisEntry.isEarlyBird
    //               ? (thisEntry.event.earlyBirdPricePerPlayer || 0) * 2
    //               : (thisEntry.event.pricePerPlayer || 0) * 2
    //             : thisEntry.isEarlyBird
    //               ? thisEntry.event.earlyBirdPricePerPlayer || 0
    //               : thisEntry.event.pricePerPlayer || 0;

    //         const isFullyPaidAfterThisPayment =
    //           netPaidAfterThisPayment >= eventPrice;

    //         let newStatus: EntryStatus;
    //         if (dist.newPendingAmount < 0) {
    //           newStatus = EntryStatus.PAYMENT_PAID;
    //         } else if (isFullyPaidAfterThisPayment) {
    //           newStatus = EntryStatus.PAYMENT_PAID;
    //         } else if (dist.newPendingAmount === 0) {
    //           newStatus = EntryStatus.PAYMENT_PAID;
    //         } else {
    //           newStatus = EntryStatus.PAYMENT_PARTIALLY_PAID;
    //         }

    //         const newTransaction = {
    //           transactionId: payment._id.toString(),
    //           transactionType: TransactionType.BALANCE_PAYMENT,
    //           pendingAmount: dist.newPendingAmount,
    //           amountChanged: dist.amountPaid,
    //           transactionDate: new Date(),
    //         };

    //         const updatedEntry = await Entry.findByIdAndUpdate(
    //           thisEntry._id,
    //           {
    //             $push: {
    //               statuses: {
    //                 status: newStatus,
    //                 date: new Date(),
    //                 by: ctx.user?._id || null,
    //                 reason: `Payment of ₱${dist.amountPaid.toFixed(2)} - Payment Ref: ${payment.referenceNumber}${dist.newPendingAmount < 0 ? ` (Excess: ₱${Math.abs(dist.newPendingAmount).toFixed(2)})` : ""}`,
    //               },
    //               transactions: newTransaction,
    //             },
    //           },
    //           {
    //             new: true,
    //             populate: {
    //               path: "event",
    //               populate: { path: "tournament" },
    //             },
    //           },
    //         );

    //         if (!updatedEntry) return;

    //         // Calculate all the fields needed for the frontend
    //         const lastTransaction =
    //           updatedEntry.transactions?.[updatedEntry.transactions.length - 1];
    //         const pendingAmount = lastTransaction?.pendingAmount ?? 0;
    //         const hasOverpayment = pendingAmount < 0;
    //         const totalExcess = hasOverpayment ? Math.abs(pendingAmount) : 0;

    //         // Calculate total paid from all BALANCE_PAYMENT transactions
    //         const totalPaid =
    //           updatedEntry.transactions
    //             ?.filter(
    //               (t) =>
    //                 t.transactionType === TransactionType.BALANCE_PAYMENT &&
    //                 t.amountChanged > 0,
    //             )
    //             .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0;

    //         // Calculate total refund amount
    //         const totalRefundAmount =
    //           updatedEntry.transactions
    //             ?.filter(
    //               (t) => t.transactionType === TransactionType.REFUND_PAYMENT,
    //             )
    //             .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

    //         const hasRefunds = totalRefundAmount > 0;

    //         // For individual entry logs - only create if user is authenticated
    //         if (userId) {
    //           try {
    //             const Log = logsModel;
    //             const player1Name = `${thisEntry.player1Entry.firstName} ${thisEntry.player1Entry.lastName}`;
    //             const player2Name = thisEntry.player2Entry
    //               ? `${thisEntry.player2Entry.firstName} ${thisEntry.player2Entry.lastName}`
    //               : null;

    //             await Log.create({
    //               user: userId,
    //               action: `Updated entry ${thisEntry.entryNumber} with payment ${payment.referenceNumber}`,
    //               metadata: {
    //                 entryNumber: thisEntry.entryNumber,
    //                 paymentReference: payment.referenceNumber,
    //                 amountPaid: dist.amountPaid,
    //                 newPendingAmount: dist.newPendingAmount,
    //                 isFullyPaid: dist.isFullyPaid,
    //                 hasExcess: dist.newPendingAmount < 0,
    //                 excessAmount:
    //                   dist.newPendingAmount < 0
    //                     ? Math.abs(dist.newPendingAmount)
    //                     : 0,
    //                 newStatus: newStatus,
    //                 player1: player1Name,
    //                 player2: player2Name,
    //                 eventName: (thisEntry.event as any)?.name,
    //                 tournamentName: (thisEntry.event as any)?.tournament?.name,
    //                 updatedBy: {
    //                   userId: userId,
    //                   email: ctx.user?.email,
    //                   name: ctx.user?.name,
    //                 },
    //               },
    //             });
    //           } catch (entryLogError) {
    //             console.error(
    //               `Failed to create log for entry ${thisEntry.entryNumber}:`,
    //               entryLogError,
    //             );
    //           }
    //         }

    //         const hasOverPayment = dist.newPendingAmount < 0;
    //         const totalExcessAmount = hasOverPayment
    //           ? Math.abs(dist.newPendingAmount)
    //           : 0;

    //         // Publish with all the fields needed for the frontend
    //         pubsub.publish("ENTRY_CHANGED", {
    //           entryChanged: {
    //             type: dist.isFullyPaid ? "PAID" : "PARTIALLY_PAID",
    //             entry: {
    //               _id: updatedEntry._id,
    //               dateUpdated: new Date(),
    //               entryNumber: updatedEntry.entryNumber,
    //               entryKey: updatedEntry.entryKey,
    //               playerList: {
    //                 player1Name:
    //                   updatedEntry.player1Entry.firstName +
    //                   " " +
    //                   updatedEntry.player1Entry.lastName,
    //                 player2Name: updatedEntry.player2Entry
    //                   ? updatedEntry.player2Entry.firstName +
    //                     " " +
    //                     updatedEntry.player2Entry.lastName
    //                   : null,
    //               },
    //               eventName: (updatedEntry.event as any).name,
    //               tournamentName: (updatedEntry.event as any).tournament?.name,
    //               club: updatedEntry.club,
    //               isInSoftware: updatedEntry.isInSoftware,
    //               isEarlyBird: updatedEntry.isEarlyBird,
    //               currentStatus: newStatus,
    //               hasOverpayment: hasOverPayment,
    //               totalExcess: totalExcessAmount,
    //               pendingAmount: dist.newPendingAmount,
    //               latestPaymentAmount: dist.amountPaid,
    //               totalRefundAmount: totalRefundAmount,
    //               hasRefunds: hasRefunds,
    //               totalPaid: totalPaid,
    //               transactions: updatedEntry.transactions,
    //             },
    //           },
    //         });
    //       }),
    //     );

    //     // Enrich payment data for subscription
    //     const enrichedPayment = await enrichPaymentForSubscription(
    //       payment,
    //       existingEntries,
    //     );

    //     pubsub.publish(SUB_TRIGGER, {
    //       paymentChanged: {
    //         type: "CREATE",
    //         payment: enrichedPayment,
    //       },
    //     });

    //     // Send email asynchronously
    //     Promise.resolve()
    //       .then(async () => {
    //         try {
    //           const tournament = existingEntries[0]?.event?.tournament;
    //           if (!tournament) {
    //             console.error("Tournament not found for email notification");
    //             return;
    //           }

    //           const allPlayersEmails = existingEntries
    //             .flatMap((entry) => [
    //               entry.player1Entry.email,
    //               entry.player2Entry?.email,
    //             ])
    //             .filter(
    //               (email, index, self) =>
    //                 email && self.indexOf(email) === index,
    //             );

    //           if (allPlayersEmails.length === 0) {
    //             console.error(
    //               "No valid email addresses found for payment notification",
    //             );
    //             return;
    //           }

    //           await transporter.sendMail({
    //             from: `"${tournament?.name}" <${process.env.SMTP_USER}>`,
    //             to: allPlayersEmails.join(", "),
    //             replyTo: process.env.REPLY_TO,
    //             cc: process.env.CC,
    //             subject: `${tournament?.name} | Payment Sent Under Review`,
    //             html: await render(
    //               createElement(PaymentSentEmail, {
    //                 payment,
    //                 entries: existingEntries,
    //                 tournament: tournament as ITournament,
    //               }),
    //             ),
    //           });
    //         } catch (emailError) {
    //           console.error(
    //             "Failed to send payment confirmation email:",
    //             emailError,
    //           );

    //           try {
    //             const Log = logsModel;
    //             await Log.create({
    //               user: userId,
    //               action: `Failed to send email for payment ${payment.referenceNumber}`,
    //               metadata: {
    //                 paymentId: payment._id,
    //                 paymentReference: payment.referenceNumber,
    //                 error:
    //                   emailError instanceof Error
    //                     ? emailError.message
    //                     : String(emailError),
    //                 entries: existingEntries
    //                   .map((e) => e.entryNumber)
    //                   .join(", "),
    //               },
    //             });
    //           } catch (logError) {
    //             console.error("Failed to log email error:", logError);
    //           }
    //         }
    //       })
    //       .catch((error) => {
    //         console.error("Unhandled error in email sending promise:", error);
    //       });

    //     return {
    //       ok: true,
    //       message: "Payment successfully saved",
    //     };
    //   } catch (error) {
    //     if (ctx.user?._id) {
    //       try {
    //         const Log = logsModel;
    //         await Log.create({
    //           user: ctx.user._id,
    //           action: `Failed to create payment`,
    //           metadata: {
    //             error: (error as any).message,
    //             entryNumbers: args.input.entryList
    //               .flatMap((e) => e.entry)
    //               .join(", "),
    //             amount: args.input.amount,
    //             attemptedBy: {
    //               userId: ctx.user._id,
    //               email: ctx.user.email,
    //               name: ctx.user.name,
    //             },
    //           },
    //         });
    //       } catch (logError) {
    //         console.error("Failed to create error log:", logError);
    //       }
    //     }

    //     throw error;
    //   }
    // }),

    // Split nani if bulk payment
    //     createPayment: compose(
    //   validateAuth({
    //     requireSignIn: false,
    //   }),
    // )(async (_: any, args: { input: IPaymentInput }, ctx: IContext) => {
    //   try {
    //     const entryNumbers = args.input.entryList.flatMap((e) => e.entry);
    //     const userId = ctx.user?._id;

    //     const existingEntries = await Entry.find({
    //       entryNumber: { $in: entryNumbers },
    //     }).populate([
    //       {
    //         path: "event",
    //         populate: { path: "tournament" },
    //       },
    //     ]);

    //     const existingEntryNumbers = existingEntries.map((e) => e.entryNumber);
    //     const missingEntryNumbers = entryNumbers.filter(
    //       (num) => !existingEntryNumbers.includes(num),
    //     );

    //     if (missingEntryNumbers.length > 0) {
    //       throw new GraphQLError(
    //         `Entries not found: ${missingEntryNumbers.join(", ")}`,
    //         {
    //           extensions: { code: "NOT_FOUND" },
    //         },
    //       );
    //     }

    //     const latestEntryStatuses = existingEntries.map(
    //       (entry) => entry.statuses[entry.statuses.length - 1]?.status,
    //     );

    //     if (
    //       latestEntryStatuses.some(
    //         (status) =>
    //           ![
    //             EntryStatus.PAYMENT_PENDING,
    //             EntryStatus.PAYMENT_PARTIALLY_PAID,
    //             EntryStatus.PAYMENT_VERIFIED,
    //           ].includes(status as EntryStatus),
    //       )
    //     ) {
    //       throw new GraphQLError(
    //         `The following entries cannot be paid due to their current entry status: [${existingEntries
    //           .filter(
    //             (_, i) =>
    //               latestEntryStatuses[i] !== EntryStatus.PAYMENT_PENDING &&
    //               latestEntryStatuses[i] !==
    //                 EntryStatus.PAYMENT_PARTIALLY_PAID &&
    //               latestEntryStatuses[i] !== EntryStatus.PAYMENT_VERIFIED,
    //           )
    //           .map((e) => e.entryNumber)
    //           .join(", ")}]`,
    //         {
    //           extensions: { code: "INVALID_OPERATION" },
    //         },
    //       );
    //     }

    //     type PaymentDistributionItem = {
    //       entryId: Types.ObjectId;
    //       entry: IEntry;
    //       amountPaid: number;
    //       isFullyPaid: boolean;
    //       newPendingAmount: number;
    //     };

    //     const entriesWithPending = existingEntries.map((entry) => {
    //       const lastTransaction =
    //         entry.transactions?.[entry.transactions?.length - 1];
    //       const pendingAmount = lastTransaction?.pendingAmount || 0;

    //       return {
    //         entry,
    //         pendingAmount,
    //       };
    //     });

    //     const totalPendingAmount = entriesWithPending.reduce(
    //       (sum, item) => sum + item.pendingAmount,
    //       0,
    //     );
    //     const totalPaymentAmount = args.input.amount;

    //     // Calculate distribution per entry
    //     const sortedEntries = [...entriesWithPending].sort(
    //       (a, b) => b.pendingAmount - a.pendingAmount,
    //     );
    //     const paymentDistribution: PaymentDistributionItem[] = [];
    //     let remainingPayment = totalPaymentAmount;

    //     for (const entryItem of args.input.entryList) {
    //       const entryWithPending = entriesWithPending.find((item) =>
    //         entryItem.entry.includes(item.entry.entryNumber),
    //       );

    //       if (!entryWithPending) continue;
    //       if (remainingPayment <= 0) break;

    //       const amountForThisEntry = Math.min(
    //         remainingPayment,
    //         entryWithPending.pendingAmount,
    //       );
    //       const isFullyPaid = amountForThisEntry >= entryWithPending.pendingAmount;
    //       const newPendingAmount =
    //         entryWithPending.pendingAmount - amountForThisEntry;

    //       paymentDistribution.push({
    //         entryId: entryWithPending.entry._id,
    //         entry: entryWithPending.entry,
    //         amountPaid: amountForThisEntry,
    //         isFullyPaid,
    //         newPendingAmount: newPendingAmount,
    //       });

    //       remainingPayment -= amountForThisEntry;
    //     }

    //     const lastEntry = paymentDistribution[paymentDistribution.length - 1];
    //     if (lastEntry) {
    //       lastEntry.newPendingAmount -= remainingPayment;
    //       lastEntry.amountPaid += remainingPayment;
    //     }

    //     const totalOverpayment = remainingPayment > 0 ? remainingPayment : 0;

    //     // ============= SPLIT INTO SEPARATE PAYMENTS =============
    //     const createdPayments: any[] = [];

    //     for (const distribution of paymentDistribution) {
    //       // Generate a unique reference number for each split payment
    //       const splitReferenceNumber = args.input.referenceNumber
    //         ? `${args.input.referenceNumber}-${distribution.entry.entryNumber}`
    //         : `PAY-${Date.now()}-${distribution.entry.entryNumber}`;

    //       // Calculate the amount for this specific entry payment
    //       const entryAmount = distribution.amountPaid;

    //       // Create a separate payment for this entry
    //       const splitPayment = await Payment.create({
    //         payerName: args.input.payerName,
    //         referenceNumber: splitReferenceNumber,
    //         amount: entryAmount,
    //         method: args.input.method,
    //         proofOfPaymentURL: args.input.proofOfPaymentURL,
    //         paymentDate: args.input.paymentDate,
    //         entryList: [
    //           {
    //             entry: distribution.entryId,
    //             isFullyPaid: distribution.isFullyPaid,
    //           },
    //         ],
    //         statuses: [
    //           {
    //             status: PaymentStatus.SENT,
    //             date: new Date(),
    //             by: ctx.user?._id,
    //           },
    //         ],
    //         remarks: args.input.remarks || [],
    //       });

    //       createdPayments.push(splitPayment);

    //       // Update the entry with the payment transaction
    //       const thisEntry = distribution.entry;
    //       const entryFee = thisEntry.transactions?.find(
    //         (t: any) => t.transactionType === TransactionType.INITIAL_FEE,
    //       )?.pendingAmount || 0;

    //       // Calculate total paid after this payment
    //       const allPaymentsForEntry = await Payment.find({
    //         "entryList.entry": thisEntry._id,
    //         _id: { $ne: splitPayment._id },
    //       });

    //       let totalPaidForEntry = 0;
    //       for (const p of allPaymentsForEntry) {
    //         const latestStatus = p.statuses[p.statuses.length - 1]?.status;
    //         if (latestStatus !== PaymentStatus.REJECTED && latestStatus !== PaymentStatus.CANCELLED) {
    //           totalPaidForEntry += p.amount;
    //         }
    //       }
    //       totalPaidForEntry += entryAmount;

    //       const newPendingAmount = Math.max(0, entryFee - totalPaidForEntry);
    //       const isEntryNowFullyPaid = totalPaidForEntry >= entryFee;

    //       let newStatus: EntryStatus;
    //       if (newPendingAmount < 0) {
    //         newStatus = EntryStatus.PAYMENT_PAID;
    //       } else if (newPendingAmount === 0) {
    //         newStatus = EntryStatus.PAYMENT_PAID;
    //       } else if (totalPaidForEntry > 0) {
    //         newStatus = EntryStatus.PAYMENT_PARTIALLY_PAID;
    //       } else {
    //         newStatus = EntryStatus.PAYMENT_PENDING;
    //       }

    //       const newTransaction = {
    //         transactionId: splitPayment._id.toString(),
    //         transactionType: TransactionType.BALANCE_PAYMENT,
    //         pendingAmount: newPendingAmount,
    //         amountChanged: entryAmount,
    //         transactionDate: new Date(),
    //       };

    //       await Entry.findByIdAndUpdate(
    //         thisEntry._id,
    //         {
    //           $push: {
    //             statuses: {
    //               status: newStatus,
    //               date: new Date(),
    //               by: ctx.user?._id || null,
    //               reason: `Payment of ₱${entryAmount.toFixed(2)} - Payment Ref: ${splitReferenceNumber}${newPendingAmount < 0 ? ` (Excess: ₱${Math.abs(newPendingAmount).toFixed(2)})` : ""}`,
    //             },
    //             transactions: newTransaction,
    //           },
    //         },
    //         {
    //           new: true,
    //           populate: {
    //             path: "event",
    //             populate: { path: "tournament" },
    //           },
    //         },
    //       );

    //       // Log individual payment creation (only if user is authenticated)
    //       if (userId) {
    //         try {
    //           const Log = logsModel;
    //           await Log.create({
    //             user: userId,
    //             action: `Created split payment ${splitReferenceNumber} for entry ${thisEntry.entryNumber}`,
    //             metadata: {
    //               paymentId: splitPayment._id,
    //               referenceNumber: splitReferenceNumber,
    //               amount: entryAmount,
    //               entryNumber: thisEntry.entryNumber,
    //               originalPaymentReference: args.input.referenceNumber,
    //               originalAmount: totalPaymentAmount,
    //               createdBy: {
    //                 userId: userId,
    //                 email: ctx.user?.email,
    //                 name: ctx.user?.name,
    //               },
    //             },
    //           });
    //         } catch (logError) {
    //           console.error("Failed to create split payment log:", logError);
    //         }
    //       }

    //       // Publish entry changed event
    //       const updatedEntry = await Entry.findById(thisEntry._id)
    //         .populate({ path: "event", populate: { path: "tournament" } })
    //         .populate("player1Entry")
    //         .populate("player2Entry");

    //       if (updatedEntry) {
    //         pubsub.publish("ENTRY_CHANGED", {
    //           entryChanged: {
    //             type: distribution.isFullyPaid ? "PAID" : "PARTIALLY_PAID",
    //             entry: {
    //               _id: updatedEntry._id,
    //               dateUpdated: new Date(),
    //               entryNumber: updatedEntry.entryNumber,
    //               entryKey: updatedEntry.entryKey,
    //               playerList: {
    //                 player1Name:
    //                   updatedEntry.player1Entry.firstName +
    //                   " " +
    //                   updatedEntry.player1Entry.lastName,
    //                 player2Name: updatedEntry.player2Entry
    //                   ? updatedEntry.player2Entry.firstName +
    //                     " " +
    //                     updatedEntry.player2Entry.lastName
    //                   : null,
    //               },
    //               eventName: (updatedEntry.event as any)?.name,
    //               tournamentName: (updatedEntry.event as any)?.tournament?.name,
    //               club: updatedEntry.club,
    //               isInSoftware: updatedEntry.isInSoftware,
    //               isEarlyBird: updatedEntry.isEarlyBird,
    //               currentStatus: newStatus,
    //               pendingAmount: newPendingAmount,
    //               latestPaymentAmount: entryAmount,
    //               totalPaid: totalPaidForEntry,
    //               transactions: updatedEntry.transactions,
    //             },
    //           },
    //         });
    //       }

    //       // Publish payment changed event for each split payment
    //       const enrichedSplitPayment = await enrichPaymentForSubscription(
    //         splitPayment,
    //         [thisEntry],
    //       );

    //       pubsub.publish(SUB_TRIGGER, {
    //         paymentChanged: {
    //           type: "CREATE",
    //           payment: enrichedSplitPayment,
    //         },
    //       });
    //     }

    //     // Send email notification
    //     const tournament = existingEntries[0]?.event?.tournament;
    //     const allPlayersEmails = existingEntries
    //       .flatMap((entry) => [
    //         entry.player1Entry.email,
    //         entry.player2Entry?.email,
    //       ])
    //       .filter(
    //         (email, index, self) => email && self.indexOf(email) === index,
    //       );

    //     // Prepare split payments info for email
    //     const splitPaymentsInfo = createdPayments.map(p => {
    //       const entryId = p.entryList[0]?.entry;
    //       const entry = existingEntries.find(e => e._id.toString() === entryId?.toString());
    //       return {
    //         referenceNumber: p.referenceNumber || 'N/A',
    //         amount: p.amount,
    //         entryNumber: entry?.entryNumber || 'Unknown',
    //       };
    //     });

    //     // Send email asynchronously
    //     Promise.resolve()
    //       .then(async () => {
    //         try {
    //           if (!tournament) {
    //             console.error("Tournament not found for email notification");
    //             return;
    //           }

    //           if (allPlayersEmails.length === 0) {
    //             console.error("No valid email addresses found for payment notification");
    //             return;
    //           }

    //           const referenceNumber = args.input.referenceNumber || 'NO-REF-NUMBER';

    //           await transporter.sendMail({
    //             from: `"${tournament?.name}" <${process.env.SMTP_USER}>`,
    //             to: allPlayersEmails.join(", "),
    //             replyTo: process.env.REPLY_TO,
    //             cc: process.env.CC,
    //             subject: `${tournament?.name} | Payment Confirmation - ${createdPayments.length} Payment${createdPayments.length > 1 ? 's' : ''} Created`,
    //             html: await render(
    //               createElement(PaymentSentEmail, {
    //                 payment: {
    //                   referenceNumber: referenceNumber,
    //                   amount: totalPaymentAmount,
    //                   payerName: args.input.payerName,
    //                   method: args.input.method,
    //                   paymentDate: args.input.paymentDate,
    //                 },
    //                 entries: existingEntries,
    //                 tournament: tournament as ITournament,
    //                 isSplitPayment: createdPayments.length > 1,
    //                 splitCount: createdPayments.length,
    //                 splitPayments: splitPaymentsInfo,
    //               }),
    //             ),
    //           });
    //         } catch (emailError) {
    //           console.error("Failed to send payment confirmation email:", emailError);
    //         }
    //       })
    //       .catch((error) => {
    //         console.error("Unhandled error in email sending promise:", error);
    //       });

    //     return {
    //       ok: true,
    //       message: `Payment successfully split into ${createdPayments.length} separate payment${createdPayments.length === 1 ? '' : 's'} for ${paymentDistribution.length} entr${paymentDistribution.length === 1 ? 'y' : 'ies'}.`,
    //     };
    //   } catch (error) {
    //     if (ctx.user?._id) {
    //       try {
    //         const Log = logsModel;
    //         await Log.create({
    //           user: ctx.user._id,
    //           action: `Failed to create payment`,
    //           metadata: {
    //             error: (error as any).message,
    //             entryNumbers: args.input.entryList
    //               .flatMap((e) => e.entry)
    //               .join(", "),
    //             amount: args.input.amount,
    //             attemptedBy: {
    //               userId: ctx.user._id,
    //               email: ctx.user.email,
    //               name: ctx.user.name,
    //             },
    //           },
    //         });
    //       } catch (logError) {
    //         console.error("Failed to create error log:", logError);
    //       }
    //     }

    //     throw error;
    //   }
    // }),

    createPayment: compose(
      validateAuth({
        requireSignIn: false,
      }),
    )(async (_: any, args: { input: IPaymentInput }, ctx: IContext) => {
      try {
        const entryNumbers = args.input.entryList.flatMap((e) => e.entry);
        const userId = ctx.user?._id;

        const existingEntries = await Entry.find({
          entryNumber: { $in: entryNumbers },
        }).populate([
          {
            path: "event",
            populate: { path: "tournament" },
          },
        ]);

        const existingEntryNumbers = existingEntries.map((e) => e.entryNumber);
        const missingEntryNumbers = entryNumbers.filter(
          (num) => !existingEntryNumbers.includes(num),
        );

        if (missingEntryNumbers.length > 0) {
          throw new GraphQLError(
            `Entries not found: ${missingEntryNumbers.join(", ")}`,
            {
              extensions: { code: "NOT_FOUND" },
            },
          );
        }

        const latestEntryStatuses = existingEntries.map(
          (entry) => entry.statuses[entry.statuses.length - 1]?.status,
        );

        if (
          latestEntryStatuses.some(
            (status) =>
              ![
                EntryStatus.PAYMENT_PENDING,
                EntryStatus.PAYMENT_PARTIALLY_PAID,
                EntryStatus.PAYMENT_VERIFIED,
              ].includes(status as EntryStatus),
          )
        ) {
          throw new GraphQLError(
            `The following entries cannot be paid due to their current entry status: [${existingEntries
              .filter(
                (_, i) =>
                  latestEntryStatuses[i] !== EntryStatus.PAYMENT_PENDING &&
                  latestEntryStatuses[i] !==
                    EntryStatus.PAYMENT_PARTIALLY_PAID &&
                  latestEntryStatuses[i] !== EntryStatus.PAYMENT_VERIFIED,
              )
              .map((e) => e.entryNumber)
              .join(", ")}]`,
            {
              extensions: { code: "INVALID_OPERATION" },
            },
          );
        }

        type PaymentDistributionItem = {
          entryId: Types.ObjectId;
          entry: IEntry;
          amountPaid: number;
          isFullyPaid: boolean;
          newPendingAmount: number;
        };

        const entriesWithPending = existingEntries.map((entry) => {
          const lastTransaction =
            entry.transactions?.[entry.transactions?.length - 1];
          const pendingAmount = lastTransaction?.pendingAmount || 0;

          return {
            entry,
            pendingAmount,
          };
        });

        const totalPendingAmount = entriesWithPending.reduce(
          (sum, item) => sum + item.pendingAmount,
          0,
        );
        const totalPaymentAmount = args.input.amount;

        // Sort entries by pending amount (highest first)
        const sortedEntries = [...entriesWithPending].sort(
          (a, b) => b.pendingAmount - a.pendingAmount,
        );
        const paymentDistribution: PaymentDistributionItem[] = [];
        let remainingPayment = totalPaymentAmount;

        // Distribute payment to entries
        for (const entryItem of args.input.entryList) {
          const entryWithPending = entriesWithPending.find((item) =>
            entryItem.entry.includes(item.entry.entryNumber),
          );

          if (!entryWithPending) continue;
          if (remainingPayment <= 0) break;

          // Calculate amount for this entry - either full pending amount or remaining payment
          const amountForThisEntry = Math.min(
            remainingPayment,
            entryWithPending.pendingAmount,
          );
          const isFullyPaid =
            amountForThisEntry >= entryWithPending.pendingAmount;

          // Calculate new pending amount (can be negative if overpaid)
          const newPendingAmount =
            entryWithPending.pendingAmount - amountForThisEntry;

          paymentDistribution.push({
            entryId: entryWithPending.entry._id,
            entry: entryWithPending.entry,
            amountPaid: amountForThisEntry,
            isFullyPaid,
            newPendingAmount: newPendingAmount,
          });

          remainingPayment -= amountForThisEntry;
        }

        const lastEntry = paymentDistribution[paymentDistribution.length - 1];
        if (lastEntry) {
          lastEntry.newPendingAmount -= remainingPayment;
          lastEntry.amountPaid += remainingPayment;
        }

        const totalOverpayment = remainingPayment > 0 ? remainingPayment : 0;

        // Create payment(s) - either single bulk or split
        const createdPayments: any[] = [];

        // Option 1: Create bulk payment (original behavior)
        // const payment = await Payment.create({
        //   ...args.input,
        //   entryList: paymentDistribution.map((item) => ({
        //     entry: [item.entryId],
        //     isFullyPaid: item.isFullyPaid,
        //   })),
        //   statuses: [
        //     {
        //       status: PaymentStatus.SENT,
        //       date: new Date(),
        //       by: ctx.user?._id,
        //     },
        //   ],
        // });
        // createdPayments.push(payment);

        // Option 2: Split into separate payments (one per entry)
        for (const distribution of paymentDistribution) {
          const splitReferenceNumber = args.input.referenceNumber
            ? `${args.input.referenceNumber}-${distribution.entry.entryNumber}`
            : `PAY-${Date.now()}-${distribution.entry.entryNumber}`;

          const splitPayment = await Payment.create({
            payerName: args.input.payerName,
            referenceNumber: splitReferenceNumber,
            amount: distribution.amountPaid,
            method: args.input.method,
            proofOfPaymentURL: args.input.proofOfPaymentURL,
            paymentDate: args.input.paymentDate,
            entryList: [
              {
                entry: distribution.entryId,
                isFullyPaid: distribution.isFullyPaid,
              },
            ],
            statuses: [
              {
                status: PaymentStatus.SENT,
                date: new Date(),
                by: ctx.user?._id,
              },
            ],
            remarks: args.input.remarks || [],
          });
          createdPayments.push(splitPayment);
        }

        // Log the payment creation(s)
        if (userId) {
          try {
            const Log = logsModel;
            const entryNumbersList = existingEntries
              .map((e) => e.entryNumber)
              .join(", ");
            const payerName = args.input.payerName || "Anonymous";
            const paymentMethod = args.input.method || "Unknown";

            for (const payment of createdPayments) {
              await Log.create({
                user: userId,
                action: `Created payment ${payment.referenceNumber} for entries: ${entryNumbersList}`,
                metadata: {
                  paymentId: payment._id,
                  referenceNumber: payment.referenceNumber,
                  amount: payment.amount,
                  method: paymentMethod,
                  payerName: payerName,
                  paymentDate: payment.paymentDate,
                  entries: entryNumbersList,
                  entryCount: existingEntries.length,
                  createdBy: {
                    userId: userId,
                    email: ctx.user?.email,
                    name: ctx.user?.name,
                  },
                  distribution: paymentDistribution.map((dist) => ({
                    entryNumber: dist.entry.entryNumber,
                    amountPaid: dist.amountPaid,
                    isFullyPaid: dist.isFullyPaid,
                    newPendingAmount: dist.newPendingAmount,
                  })),
                  totalPendingAmount: totalPendingAmount,
                  totalPaymentAmount: totalPaymentAmount,
                  overpayment: totalOverpayment,
                },
              });
            }
          } catch (logError) {
            console.error("Failed to create payment log:", logError);
          }
        } else {
          console.error(`Payment created anonymously`);
        }

        // Update entries with payment transactions (preserving original logic)
        await Promise.all(
          paymentDistribution.map(async (dist, index) => {
            const thisEntry = dist.entry;
            const payment = createdPayments[index];

            // Determine new status based on pending amount (ORIGINAL LOGIC)
            let newStatus: EntryStatus;
            if (dist.newPendingAmount < 0) {
              // Overpayment case - still considered paid but with excess
              newStatus = EntryStatus.PAYMENT_PAID;
            } else if (dist.newPendingAmount === 0) {
              newStatus = EntryStatus.PAYMENT_PAID;
            } else {
              newStatus = EntryStatus.PAYMENT_PARTIALLY_PAID;
            }

            const newTransaction = {
              transactionId: payment._id.toString(),
              transactionType: TransactionType.BALANCE_PAYMENT,
              pendingAmount: dist.newPendingAmount,
              amountChanged: dist.amountPaid,
              transactionDate: new Date(),
            };

            const updatedEntry = await Entry.findByIdAndUpdate(
              thisEntry._id,
              {
                $push: {
                  statuses: {
                    status: newStatus,
                    date: new Date(),
                    by: ctx.user?._id || null,
                    reason: `Payment of ₱${dist.amountPaid.toFixed(2)} - Payment Ref: ${payment.referenceNumber}${dist.newPendingAmount < 0 ? ` (Excess: ₱${Math.abs(dist.newPendingAmount).toFixed(2)})` : ""}`,
                  },
                  transactions: newTransaction,
                },
              },
              {
                new: true,
                populate: {
                  path: "event",
                  populate: { path: "tournament" },
                },
              },
            );

            if (!updatedEntry) return;

            // Calculate all the fields needed for the frontend (ORIGINAL LOGIC)
            const lastTransaction =
              updatedEntry.transactions?.[updatedEntry.transactions.length - 1];
            const pendingAmount = lastTransaction?.pendingAmount ?? 0;
            const hasOverpayment = pendingAmount < 0;
            const totalExcess = hasOverpayment ? Math.abs(pendingAmount) : 0;

            // Calculate total paid from all BALANCE_PAYMENT transactions
            const totalPaid =
              updatedEntry.transactions
                ?.filter(
                  (t) =>
                    t.transactionType === TransactionType.BALANCE_PAYMENT &&
                    t.amountChanged > 0,
                )
                .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0;

            // Calculate total refund amount
            const totalRefundAmount =
              updatedEntry.transactions
                ?.filter(
                  (t) => t.transactionType === TransactionType.REFUND_PAYMENT,
                )
                .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

            const hasRefunds = totalRefundAmount > 0;

            // For individual entry logs - only create if user is authenticated
            if (userId) {
              try {
                const Log = logsModel;
                const player1Name = `${thisEntry.player1Entry.firstName} ${thisEntry.player1Entry.lastName}`;
                const player2Name = thisEntry.player2Entry
                  ? `${thisEntry.player2Entry.firstName} ${thisEntry.player2Entry.lastName}`
                  : null;

                await Log.create({
                  user: userId,
                  action: `Updated entry ${thisEntry.entryNumber} with payment ${payment.referenceNumber}`,
                  metadata: {
                    entryNumber: thisEntry.entryNumber,
                    paymentReference: payment.referenceNumber,
                    amountPaid: dist.amountPaid,
                    newPendingAmount: dist.newPendingAmount,
                    isFullyPaid: dist.isFullyPaid,
                    hasExcess: dist.newPendingAmount < 0,
                    excessAmount:
                      dist.newPendingAmount < 0
                        ? Math.abs(dist.newPendingAmount)
                        : 0,
                    newStatus: newStatus,
                    player1: player1Name,
                    player2: player2Name,
                    eventName: (thisEntry.event as any)?.name,
                    tournamentName: (thisEntry.event as any)?.tournament?.name,
                    updatedBy: {
                      userId: userId,
                      email: ctx.user?.email,
                      name: ctx.user?.name,
                    },
                  },
                });
              } catch (entryLogError) {
                console.error(
                  `Failed to create log for entry ${thisEntry.entryNumber}:`,
                  entryLogError,
                );
              }
            }

            const hasOverPayment = dist.newPendingAmount < 0;
            const totalExcessAmount = hasOverPayment
              ? Math.abs(dist.newPendingAmount)
              : 0;

            // Publish with all the fields needed for the frontend (ORIGINAL LOGIC)
            pubsub.publish("ENTRY_CHANGED", {
              entryChanged: {
                type: dist.isFullyPaid ? "PAID" : "PARTIALLY_PAID",
                entry: {
                  _id: updatedEntry._id,
                  dateUpdated: new Date(),
                  entryNumber: updatedEntry.entryNumber,
                  entryKey: updatedEntry.entryKey,
                  playerList: {
                    player1Name:
                      updatedEntry.player1Entry.firstName +
                      " " +
                      updatedEntry.player1Entry.lastName,
                    player2Name: updatedEntry.player2Entry
                      ? updatedEntry.player2Entry.firstName +
                        " " +
                        updatedEntry.player2Entry.lastName
                      : null,
                  },
                  eventName: (updatedEntry.event as any).name,
                  tournamentName: (updatedEntry.event as any).tournament?.name,
                  club: updatedEntry.club,
                  isInSoftware: updatedEntry.isInSoftware,
                  isEarlyBird: updatedEntry.isEarlyBird,
                  currentStatus: newStatus,
                  hasOverpayment: hasOverPayment,
                  totalExcess: totalExcessAmount,
                  pendingAmount: dist.newPendingAmount,
                  latestPaymentAmount: dist.amountPaid,
                  totalRefundAmount: totalRefundAmount,
                  hasRefunds: hasRefunds,
                  totalPaid: totalPaid,
                  transactions: updatedEntry.transactions,
                },
              },
            });
          }),
        );

        // Enrich payment data for subscription and publish
        for (const payment of createdPayments) {
          const enrichedPayment = await enrichPaymentForSubscription(
            payment,
            existingEntries,
          );

          pubsub.publish(SUB_TRIGGER, {
            paymentChanged: {
              type: "CREATE",
              payment: enrichedPayment,
            },
          });
        }

        // Send email notification
        const tournament = existingEntries[0]?.event?.tournament;
        const allPlayersEmails = existingEntries
          .flatMap((entry) => [
            entry.player1Entry.email,
            entry.player2Entry?.email,
          ])
          .filter(
            (email, index, self) => email && self.indexOf(email) === index,
          );

        const splitPaymentsInfo = createdPayments.map((p) => {
          const entryId = p.entryList[0]?.entry;
          const entry = existingEntries.find(
            (e) => e._id.toString() === entryId?.toString(),
          );
          return {
            referenceNumber: p.referenceNumber || "N/A",
            amount: p.amount,
            entryNumber: entry?.entryNumber || "Unknown",
          };
        });

        await transporter.sendMail({
          from: `"${tournament?.name}" <${process.env.SMTP_USER}>`,
          to: allPlayersEmails.filter(Boolean).join(", "),
          replyTo: [process.env.REPLY_TO, "badmintonchallenge@c-one.ph"].filter(Boolean).join(", "),
          cc: process.env.CC,
          subject:
            createdPayments.length > 1
              ? `${tournament?.name} | ${createdPayments.length} Payments Created`
              : `${tournament?.name} | Payment Sent Under Review`,
          html: await render(
            createElement(PaymentSentEmail, {
              payment: {
                referenceNumber: args.input.referenceNumber || "NO-REF",
                amount: totalPaymentAmount,
                payerName: args.input.payerName,
                method: args.input.method,
                paymentDate: args.input.paymentDate,
              },
              entries: existingEntries,
              tournament: tournament as ITournament,
              isSplitPayment: createdPayments.length > 1,
              splitCount: createdPayments.length,
              splitPayments: splitPaymentsInfo,
            }),
          ),
        });

        return {
          ok: true,
          message:
            createdPayments.length > 1
              ? `Payment successfully split into ${createdPayments.length} separate payments for ${paymentDistribution.length} entr${paymentDistribution.length === 1 ? "y" : "ies"}.`
              : "Payment successfully saved",
        };
      } catch (error) {
        if (ctx.user?._id) {
          try {
            const Log = logsModel;
            await Log.create({
              user: ctx.user._id,
              action: `Failed to create payment`,
              metadata: {
                error: (error as any).message,
                entryNumbers: args.input.entryList
                  .flatMap((e) => e.entry)
                  .join(", "),
                amount: args.input.amount,
                attemptedBy: {
                  userId: ctx.user._id,
                  email: ctx.user.email,
                  name: ctx.user.name,
                },
              },
            });
          } catch (logError) {
            console.error("Failed to create error log:", logError);
          }
        }

        throw error;
      }
    }),

    // Split na bulk payment
    // createPaymentByAdmin: compose(
    //   validateAuth({
    //     allowedRoles: [
    //       Role.ADMIN,
    //       Role.ORGANIZER,
    //       Role.SUPPORT,
    //       Role.ACCOUNTING,
    //     ],
    //   }),
    //   validateInput(CreatePaymentSchema),
    // )(async (_: any, args: { input: IPaymentInput }, ctx: IContext) => {
    //   try {
    //     const entryNumbers = args.input.entryList.flatMap((e) => e.entry);
    //     const userId = ctx.user?._id;

    //     const existingEntries = await Entry.find({
    //       entryNumber: { $in: entryNumbers },
    //     }).populate([
    //       {
    //         path: "event",
    //         populate: { path: "tournament" },
    //       },
    //     ]);

    //     const existingEntryNumbers = existingEntries.map((e) => e.entryNumber);
    //     const missingEntryNumbers = entryNumbers.filter(
    //       (num) => !existingEntryNumbers.includes(num),
    //     );

    //     if (missingEntryNumbers.length > 0) {
    //       throw new GraphQLError(
    //         `Entries not found: ${missingEntryNumbers.join(", ")}`,
    //         {
    //           extensions: { code: "NOT_FOUND" },
    //         },
    //       );
    //     }

    //     const latestEntryStatuses = existingEntries.map(
    //       (entry) => entry.statuses[entry.statuses.length - 1]?.status,
    //     );

    //     if (
    //       latestEntryStatuses.some(
    //         (status) =>
    //           ![
    //             EntryStatus.PAYMENT_PENDING,
    //             EntryStatus.PAYMENT_PARTIALLY_PAID,
    //             EntryStatus.PAYMENT_VERIFIED,
    //           ].includes(status as EntryStatus),
    //       )
    //     ) {
    //       throw new GraphQLError(
    //         `The following entries cannot be paid due to their current entry status: [${existingEntries
    //           .filter(
    //             (_, i) =>
    //               latestEntryStatuses[i] !== EntryStatus.PAYMENT_PENDING &&
    //               latestEntryStatuses[i] !==
    //                 EntryStatus.PAYMENT_PARTIALLY_PAID &&
    //               latestEntryStatuses[i] !== EntryStatus.PAYMENT_VERIFIED,
    //           )
    //           .map((e) => e.entryNumber)
    //           .join(", ")}]`,
    //         {
    //           extensions: { code: "INVALID_OPERATION" },
    //         },
    //       );
    //     }

    //     type PaymentDistributionItem = {
    //       entryId: Types.ObjectId;
    //       entry: IEntry;
    //       amountPaid: number;
    //       isFullyPaid: boolean;
    //       newPendingAmount: number;
    //     };

    //     const entriesWithPending = existingEntries.map((entry) => {
    //       const lastTransaction =
    //         entry.transactions?.[entry.transactions?.length - 1];
    //       const pendingAmount = lastTransaction?.pendingAmount || 0;

    //       return {
    //         entry,
    //         pendingAmount,
    //       };
    //     });

    //     const totalPendingAmount = entriesWithPending.reduce(
    //       (sum, item) => sum + item.pendingAmount,
    //       0,
    //     );
    //     const totalPaymentAmount = args.input.amount;

    //     // Calculate distribution per entry
    //     const sortedEntries = [...entriesWithPending].sort(
    //       (a, b) => b.pendingAmount - a.pendingAmount,
    //     );
    //     const paymentDistribution: PaymentDistributionItem[] = [];
    //     let remainingPayment = totalPaymentAmount;

    //     for (const entryItem of args.input.entryList) {
    //       const entryWithPending = entriesWithPending.find((item) =>
    //         entryItem.entry.includes(item.entry.entryNumber),
    //       );

    //       if (!entryWithPending) continue;
    //       if (remainingPayment <= 0) break;

    //       const amountForThisEntry = Math.min(
    //         remainingPayment,
    //         entryWithPending.pendingAmount,
    //       );
    //       const isFullyPaid =
    //         amountForThisEntry >= entryWithPending.pendingAmount;
    //       const newPendingAmount =
    //         entryWithPending.pendingAmount - amountForThisEntry;

    //       paymentDistribution.push({
    //         entryId: entryWithPending.entry._id,
    //         entry: entryWithPending.entry,
    //         amountPaid: amountForThisEntry,
    //         isFullyPaid,
    //         newPendingAmount: newPendingAmount,
    //       });

    //       remainingPayment -= amountForThisEntry;
    //     }

    //     const lastEntry = paymentDistribution[paymentDistribution.length - 1];
    //     if (lastEntry) {
    //       lastEntry.newPendingAmount -= remainingPayment;
    //       lastEntry.amountPaid += remainingPayment;
    //     }

    //     const totalOverpayment = remainingPayment > 0 ? remainingPayment : 0;

    //     // ============= SPLIT INTO SEPARATE PAYMENTS =============
    //     const createdPayments: any[] = [];

    //     for (const distribution of paymentDistribution) {
    //       // Generate a unique reference number for each split payment
    //       const splitReferenceNumber = args.input.referenceNumber
    //         ? `${args.input.referenceNumber}-${distribution.entry.entryNumber}`
    //         : `SPLIT-${Date.now()}-${distribution.entry.entryNumber}`;

    //       // Calculate the amount for this specific entry payment
    //       const entryAmount = distribution.amountPaid;

    //       // Create a separate payment for this entry
    //       const splitPayment = await Payment.create({
    //         payerName: args.input.payerName,
    //         referenceNumber: splitReferenceNumber,
    //         amount: entryAmount,
    //         method: args.input.method,
    //         proofOfPaymentURL: args.input.proofOfPaymentURL,
    //         paymentDate: args.input.paymentDate,
    //         entryList: [
    //           {
    //             entry: distribution.entryId,
    //             isFullyPaid: distribution.isFullyPaid,
    //           },
    //         ],
    //         statuses: [
    //           {
    //             status: PaymentStatus.SENT,
    //             date: new Date(),
    //             by: ctx.user?._id,
    //           },
    //         ],
    //         remarks: args.input.remarks || [],
    //       });

    //       createdPayments.push(splitPayment);

    //       // Update the entry with the payment transaction
    //       const thisEntry = distribution.entry;
    //       const entryFee =
    //         thisEntry.transactions?.find(
    //           (t: any) => t.transactionType === TransactionType.INITIAL_FEE,
    //         )?.pendingAmount || 0;

    //       // Calculate total paid after this payment
    //       const allPaymentsForEntry = await Payment.find({
    //         "entryList.entry": thisEntry._id,
    //         _id: { $ne: splitPayment._id },
    //       });

    //       let totalPaidForEntry = 0;
    //       for (const p of allPaymentsForEntry) {
    //         const latestStatus = p.statuses[p.statuses.length - 1]?.status;
    //         if (
    //           latestStatus !== PaymentStatus.REJECTED &&
    //           latestStatus !== PaymentStatus.CANCELLED
    //         ) {
    //           totalPaidForEntry += p.amount;
    //         }
    //       }
    //       totalPaidForEntry += entryAmount;

    //       const newPendingAmount = Math.max(0, entryFee - totalPaidForEntry);
    //       const isEntryNowFullyPaid = totalPaidForEntry >= entryFee;

    //       let newStatus: EntryStatus;
    //       if (newPendingAmount < 0) {
    //         newStatus = EntryStatus.PAYMENT_PAID;
    //       } else if (newPendingAmount === 0) {
    //         newStatus = EntryStatus.PAYMENT_PAID;
    //       } else if (totalPaidForEntry > 0) {
    //         newStatus = EntryStatus.PAYMENT_PARTIALLY_PAID;
    //       } else {
    //         newStatus = EntryStatus.PAYMENT_PENDING;
    //       }

    //       const newTransaction = {
    //         transactionId: splitPayment._id.toString(),
    //         transactionType: TransactionType.BALANCE_PAYMENT,
    //         pendingAmount: newPendingAmount,
    //         amountChanged: entryAmount,
    //         transactionDate: new Date(),
    //       };

    //       await Entry.findByIdAndUpdate(
    //         thisEntry._id,
    //         {
    //           $push: {
    //             statuses: {
    //               status: newStatus,
    //               date: new Date(),
    //               by: ctx.user?._id || null,
    //               reason: `Payment of ₱${entryAmount.toFixed(2)} - Payment Ref: ${splitReferenceNumber}${newPendingAmount < 0 ? ` (Excess: ₱${Math.abs(newPendingAmount).toFixed(2)})` : ""}`,
    //             },
    //             transactions: newTransaction,
    //           },
    //         },
    //         {
    //           new: true,
    //           populate: {
    //             path: "event",
    //             populate: { path: "tournament" },
    //           },
    //         },
    //       );

    //       // Log individual payment creation
    //       if (userId) {
    //         try {
    //           const Log = logsModel;
    //           await Log.create({
    //             user: userId,
    //             action: `Created split payment ${splitReferenceNumber} for entry ${thisEntry.entryNumber}`,
    //             metadata: {
    //               paymentId: splitPayment._id,
    //               referenceNumber: splitReferenceNumber,
    //               amount: entryAmount,
    //               entryNumber: thisEntry.entryNumber,
    //               originalPaymentReference: args.input.referenceNumber,
    //               originalAmount: totalPaymentAmount,
    //               createdBy: {
    //                 userId: userId,
    //                 email: ctx.user?.email,
    //                 name: ctx.user?.name,
    //               },
    //             },
    //           });
    //         } catch (logError) {
    //           console.error("Failed to create split payment log:", logError);
    //         }
    //       }

    //       // Publish entry changed event
    //       const updatedEntry = await Entry.findById(thisEntry._id)
    //         .populate({ path: "event", populate: { path: "tournament" } })
    //         .populate("player1Entry")
    //         .populate("player2Entry");

    //       if (updatedEntry) {
    //         pubsub.publish("ENTRY_CHANGED", {
    //           entryChanged: {
    //             type: distribution.isFullyPaid ? "PAID" : "PARTIALLY_PAID",
    //             entry: {
    //               _id: updatedEntry._id,
    //               dateUpdated: new Date(),
    //               entryNumber: updatedEntry.entryNumber,
    //               entryKey: updatedEntry.entryKey,
    //               playerList: {
    //                 player1Name:
    //                   updatedEntry.player1Entry.firstName +
    //                   " " +
    //                   updatedEntry.player1Entry.lastName,
    //                 player2Name: updatedEntry.player2Entry
    //                   ? updatedEntry.player2Entry.firstName +
    //                     " " +
    //                     updatedEntry.player2Entry.lastName
    //                   : null,
    //               },
    //               eventName: (updatedEntry.event as any)?.name,
    //               tournamentName: (updatedEntry.event as any)?.tournament?.name,
    //               club: updatedEntry.club,
    //               isInSoftware: updatedEntry.isInSoftware,
    //               isEarlyBird: updatedEntry.isEarlyBird,
    //               currentStatus: newStatus,
    //               pendingAmount: newPendingAmount,
    //               latestPaymentAmount: entryAmount,
    //               totalPaid: totalPaidForEntry,
    //               transactions: updatedEntry.transactions,
    //             },
    //           },
    //         });
    //       }

    //       // Publish payment changed event for each split payment
    //       const enrichedSplitPayment = await enrichPaymentForSubscription(
    //         splitPayment,
    //         [thisEntry],
    //       );

    //       pubsub.publish(SUB_TRIGGER, {
    //         paymentChanged: {
    //           type: "CREATE",
    //           payment: enrichedSplitPayment,
    //         },
    //       });
    //     }

    //     // Send email notification (only once for the original bulk payment)
    //     const tournament = existingEntries[0]?.event?.tournament;
    //     const allPlayersEmails = existingEntries
    //       .flatMap((entry) => [
    //         entry.player1Entry.email,
    //         entry.player2Entry?.email,
    //       ])
    //       .filter(
    //         (email, index, self) => email && self.indexOf(email) === index,
    //       );

    //     const splitPaymentsInfo = createdPayments.map((p) => {
    //       // Get the entry number from the payment's entryList
    //       const entryId = p.entryList[0]?.entry;
    //       const entry = existingEntries.find(
    //         (e) => e._id.toString() === entryId?.toString(),
    //       );
    //       return {
    //         referenceNumber: p.referenceNumber || "N/A",
    //         amount: p.amount,
    //         entryNumber: entry?.entryNumber || "Unknown",
    //       };
    //     });

    //     // Send email asynchronously
    //     Promise.resolve()
    //       .then(async () => {
    //         try {
    //           if (!tournament) {
    //             console.error("Tournament not found for email notification");
    //             return;
    //           }

    //           if (allPlayersEmails.length === 0) {
    //             console.error(
    //               "No valid email addresses found for payment notification",
    //             );
    //             return;
    //           }

    //           // Ensure referenceNumber has a value
    //           const referenceNumber =
    //             args.input.referenceNumber || "NO-REF-NUMBER";

    //           await transporter.sendMail({
    //             from: `"${tournament?.name}" <${process.env.SMTP_USER}>`,
    //             to: allPlayersEmails.join(", "),
    //             replyTo: process.env.REPLY_TO,
    //             cc: process.env.CC,
    //             subject: `${tournament?.name} | Payment Confirmation - ${createdPayments.length} Payment${createdPayments.length > 1 ? "s" : ""} Created`,
    //             html: await render(
    //               createElement(PaymentSentEmail, {
    //                 payment: {
    //                   referenceNumber: referenceNumber,
    //                   amount: totalPaymentAmount,
    //                   payerName: args.input.payerName,
    //                   method: args.input.method,
    //                   paymentDate: args.input.paymentDate,
    //                 },
    //                 entries: existingEntries,
    //                 tournament: tournament as ITournament,
    //                 isSplitPayment: createdPayments.length > 1,
    //                 splitCount: createdPayments.length,
    //                 splitPayments: splitPaymentsInfo,
    //               }),
    //             ),
    //           });

    //           console.log(
    //             `✓ Email sent for split payment (${createdPayments.length} payments)`,
    //           );
    //         } catch (emailError) {
    //           console.error(
    //             "Failed to send payment confirmation email:",
    //             emailError,
    //           );
    //         }
    //       })
    //       .catch((error) => {
    //         console.error("Unhandled error in email sending promise:", error);
    //       });

    //     return {
    //       ok: true,
    //       message: `Payment successfully split into ${createdPayments.length} separate payments for ${paymentDistribution.length} entr${paymentDistribution.length === 1 ? "y" : "ies"}. Each entry now has its own payment record that can be managed independently.`,
    //     };
    //   } catch (error) {
    //     if (ctx.user?._id) {
    //       try {
    //         const Log = logsModel;
    //         await Log.create({
    //           user: ctx.user._id,
    //           action: `Failed to create split payment`,
    //           metadata: {
    //             error: (error as any).message,
    //             entryNumbers: args.input.entryList
    //               .flatMap((e) => e.entry)
    //               .join(", "),
    //             amount: args.input.amount,
    //             attemptedBy: {
    //               userId: ctx.user._id,
    //               email: ctx.user.email,
    //               name: ctx.user.name,
    //             },
    //           },
    //         });
    //       } catch (logError) {
    //         console.error("Failed to create error log:", logError);
    //       }
    //     }

    //     throw error;
    //   }
    // }),

    createPaymentByAdmin: compose(
      validateAuth({
        allowedRoles: [
          Role.ADMIN,
          Role.ORGANIZER,
          Role.SUPPORT,
          Role.ACCOUNTING,
        ],
      }),
      validateInput(CreatePaymentSchema),
    )(async (_: any, args: { input: IPaymentInput }, ctx: IContext) => {
      try {
        const entryNumbers = args.input.entryList.flatMap((e) => e.entry);
        const userId = ctx.user?._id;

        const existingEntries = await Entry.find({
          entryNumber: { $in: entryNumbers },
        }).populate([
          {
            path: "event",
            populate: { path: "tournament" },
          },
        ]);

        const existingEntryNumbers = existingEntries.map((e) => e.entryNumber);
        const missingEntryNumbers = entryNumbers.filter(
          (num) => !existingEntryNumbers.includes(num),
        );

        if (missingEntryNumbers.length > 0) {
          throw new GraphQLError(
            `Entries not found: ${missingEntryNumbers.join(", ")}`,
            {
              extensions: { code: "NOT_FOUND" },
            },
          );
        }

        const latestEntryStatuses = existingEntries.map(
          (entry) => entry.statuses[entry.statuses.length - 1]?.status,
        );

        if (
          latestEntryStatuses.some(
            (status) =>
              ![
                EntryStatus.PAYMENT_PENDING,
                EntryStatus.PAYMENT_PARTIALLY_PAID,
                EntryStatus.PAYMENT_VERIFIED,
              ].includes(status as EntryStatus),
          )
        ) {
          throw new GraphQLError(
            `The following entries cannot be paid due to their current entry status: [${existingEntries
              .filter(
                (_, i) =>
                  latestEntryStatuses[i] !== EntryStatus.PAYMENT_PENDING &&
                  latestEntryStatuses[i] !==
                    EntryStatus.PAYMENT_PARTIALLY_PAID &&
                  latestEntryStatuses[i] !== EntryStatus.PAYMENT_VERIFIED,
              )
              .map((e) => e.entryNumber)
              .join(", ")}]`,
            {
              extensions: { code: "INVALID_OPERATION" },
            },
          );
        }

        type PaymentDistributionItem = {
          entryId: Types.ObjectId;
          entry: IEntry;
          amountPaid: number;
          isFullyPaid: boolean;
          newPendingAmount: number;
        };

        const entriesWithPending = existingEntries.map((entry) => {
          const lastTransaction =
            entry.transactions?.[entry.transactions?.length - 1];
          const pendingAmount = lastTransaction?.pendingAmount || 0;

          return {
            entry,
            pendingAmount,
          };
        });

        const totalPendingAmount = entriesWithPending.reduce(
          (sum, item) => sum + item.pendingAmount,
          0,
        );
        const totalPaymentAmount = args.input.amount;

        // Sort entries by pending amount (highest first)
        const sortedEntries = [...entriesWithPending].sort(
          (a, b) => b.pendingAmount - a.pendingAmount,
        );
        const paymentDistribution: PaymentDistributionItem[] = [];
        let remainingPayment = totalPaymentAmount;

        // Distribute payment to entries
        for (const entryItem of args.input.entryList) {
          const entryWithPending = entriesWithPending.find((item) =>
            entryItem.entry.includes(item.entry.entryNumber),
          );

          if (!entryWithPending) continue;
          if (remainingPayment <= 0) break;

          // Calculate amount for this entry - either full pending amount or remaining payment
          const amountForThisEntry = Math.min(
            remainingPayment,
            entryWithPending.pendingAmount,
          );
          const isFullyPaid =
            amountForThisEntry >= entryWithPending.pendingAmount;

          // Calculate new pending amount (can be negative if overpaid)
          const newPendingAmount =
            entryWithPending.pendingAmount - amountForThisEntry;

          paymentDistribution.push({
            entryId: entryWithPending.entry._id,
            entry: entryWithPending.entry,
            amountPaid: amountForThisEntry,
            isFullyPaid,
            newPendingAmount: newPendingAmount,
          });

          remainingPayment -= amountForThisEntry;
        }

        const lastEntry = paymentDistribution[paymentDistribution.length - 1];
        if (lastEntry) {
          lastEntry.newPendingAmount -= remainingPayment;
          lastEntry.amountPaid += remainingPayment;
        }

        const totalOverpayment = remainingPayment > 0 ? remainingPayment : 0;

        // ============= SPLIT INTO SEPARATE PAYMENTS =============
        const createdPayments: any[] = [];

        for (const distribution of paymentDistribution) {
          // Generate a unique reference number for each split payment
          const splitReferenceNumber = args.input.referenceNumber
            ? `${args.input.referenceNumber}`
            : `ADMIN-${Date.now()}-${distribution.entry.entryNumber}`;

          // Calculate total refunds so far (for this entry)
          const totalRefundsSoFar =
            distribution.entry.transactions
              ?.filter(
                (t: any) =>
                  t.transactionType === TransactionType.REFUND_PAYMENT,
              )
              .reduce(
                (sum: number, t: any) => sum + Math.abs(t.amountChanged),
                0,
              ) || 0;

          // Calculate total paid so far (including this payment)
          const totalPaidSoFar =
            (distribution.entry.transactions
              ?.filter(
                (t: any) =>
                  t.transactionType === TransactionType.BALANCE_PAYMENT &&
                  t.amountChanged > 0,
              )
              .reduce(
                (sum: number, t: any) => sum + (t.amountChanged || 0),
                0,
              ) || 0) + distribution.amountPaid;

          // Calculate net paid after this payment and all refunds
          const netPaidAfterThisPayment = totalPaidSoFar - totalRefundsSoFar;

          // Calculate entry fee
          const eventPrice =
            distribution.entry.event.type === "DOUBLES"
              ? distribution.entry.isEarlyBird
                ? (distribution.entry.event.earlyBirdPricePerPlayer || 0) * 2
                : (distribution.entry.event.pricePerPlayer || 0) * 2
              : distribution.entry.isEarlyBird
                ? distribution.entry.event.earlyBirdPricePerPlayer || 0
                : distribution.entry.event.pricePerPlayer || 0;

          const isFullyPaidAfterThisPayment =
            netPaidAfterThisPayment >= eventPrice;

          // Create a separate payment for this entry
          const splitPayment = await Payment.create({
            payerName: args.input.payerName,
            referenceNumber: splitReferenceNumber,
            amount: distribution.amountPaid,
            method: args.input.method,
            proofOfPaymentURL: args.input.proofOfPaymentURL,
            paymentDate: args.input.paymentDate,
            entryList: [
              {
                entry: distribution.entryId,
                isFullyPaid:
                  distribution.isFullyPaid || isFullyPaidAfterThisPayment,
              },
            ],
            statuses: [
              {
                status: PaymentStatus.SENT,
                date: new Date(),
                by: ctx.user?._id,
              },
            ],
            remarks: args.input.remarks || [],
          });

          createdPayments.push(splitPayment);
        }

        if (userId) {
          try {
            const Log = logsModel;
            const entryNumbersList = existingEntries
              .map((e) => e.entryNumber)
              .join(", ");
            const payerName = args.input.payerName || "Anonymous";
            const paymentMethod = args.input.method || "Unknown";

            for (const payment of createdPayments) {
              await Log.create({
                user: userId,
                action: `Created payment ${payment.referenceNumber} for entries: ${entryNumbersList}`,
                metadata: {
                  paymentId: payment._id,
                  referenceNumber: payment.referenceNumber,
                  amount: payment.amount,
                  method: paymentMethod,
                  payerName: payerName,
                  paymentDate: payment.paymentDate,
                  entries: entryNumbersList,
                  entryCount: existingEntries.length,
                  createdBy: {
                    userId: userId,
                    email: ctx.user?.email,
                    name: ctx.user?.name,
                  },
                  distribution: paymentDistribution.map((dist) => ({
                    entryNumber: dist.entry.entryNumber,
                    amountPaid: dist.amountPaid,
                    isFullyPaid: dist.isFullyPaid,
                    newPendingAmount: dist.newPendingAmount,
                  })),
                  totalPendingAmount: totalPendingAmount,
                  totalPaymentAmount: totalPaymentAmount,
                  overpayment: totalOverpayment,
                },
              });
            }
          } catch (logError) {
            console.error("Failed to create payment log:", logError);
          }
        } else {
          console.error(`Payment created anonymously`);
        }

        // Update entries with payment transactions (preserving original logic)
        await Promise.all(
          paymentDistribution.map(async (dist, index) => {
            const thisEntry = dist.entry;
            const payment = createdPayments[index];

            // Calculate total refunds so far (for entry status determination)
            const totalRefundsSoFar =
              thisEntry.transactions
                ?.filter(
                  (t: any) =>
                    t.transactionType === TransactionType.REFUND_PAYMENT,
                )
                .reduce(
                  (sum: number, t: any) => sum + Math.abs(t.amountChanged),
                  0,
                ) || 0;

            // Calculate total paid so far (including this payment)
            const totalPaidSoFar =
              (thisEntry.transactions
                ?.filter(
                  (t: any) =>
                    t.transactionType === TransactionType.BALANCE_PAYMENT &&
                    t.amountChanged > 0,
                )
                .reduce(
                  (sum: number, t: any) => sum + (t.amountChanged || 0),
                  0,
                ) || 0) + dist.amountPaid;

            // Calculate net paid after this payment and all refunds
            const netPaidAfterThisPayment = totalPaidSoFar - totalRefundsSoFar;

            // Calculate entry fee
            const eventPrice =
              thisEntry.event.type === "DOUBLES"
                ? thisEntry.isEarlyBird
                  ? (thisEntry.event.earlyBirdPricePerPlayer || 0) * 2
                  : (thisEntry.event.pricePerPlayer || 0) * 2
                : thisEntry.isEarlyBird
                  ? thisEntry.event.earlyBirdPricePerPlayer || 0
                  : thisEntry.event.pricePerPlayer || 0;

            const isFullyPaidAfterThisPayment =
              netPaidAfterThisPayment >= eventPrice;

            // Determine new status based on pending amount and payment status (ORIGINAL LOGIC)
            let newStatus: EntryStatus;
            if (dist.newPendingAmount < 0) {
              // Overpayment case - still considered paid but with excess
              newStatus = EntryStatus.PAYMENT_PAID;
            } else if (isFullyPaidAfterThisPayment) {
              newStatus = EntryStatus.PAYMENT_PAID;
            } else if (dist.newPendingAmount === 0) {
              newStatus = EntryStatus.PAYMENT_PAID;
            } else {
              newStatus = EntryStatus.PAYMENT_PARTIALLY_PAID;
            }

            const newTransaction = {
              transactionId: payment._id.toString(),
              transactionType: TransactionType.BALANCE_PAYMENT,
              pendingAmount: dist.newPendingAmount,
              amountChanged: dist.amountPaid,
              transactionDate: new Date(),
            };

            const updatedEntry = await Entry.findByIdAndUpdate(
              thisEntry._id,
              {
                $push: {
                  statuses: {
                    status: newStatus,
                    date: new Date(),
                    by: ctx.user?._id || null,
                    reason: `Payment of ₱${dist.amountPaid.toFixed(2)} - Payment Ref: ${payment.referenceNumber}${dist.newPendingAmount < 0 ? ` (Excess: ₱${Math.abs(dist.newPendingAmount).toFixed(2)})` : ""}`,
                  },
                  transactions: newTransaction,
                },
              },
              {
                new: true,
                populate: {
                  path: "event",
                  populate: { path: "tournament" },
                },
              },
            );

            if (!updatedEntry) return;

            // Calculate all the fields needed for the frontend (ORIGINAL LOGIC)
            const lastTransaction =
              updatedEntry.transactions?.[updatedEntry.transactions.length - 1];
            const pendingAmount = lastTransaction?.pendingAmount ?? 0;
            const hasOverpayment = pendingAmount < 0;
            const totalExcess = hasOverpayment ? Math.abs(pendingAmount) : 0;

            // Calculate total paid from all BALANCE_PAYMENT transactions
            const totalPaid =
              updatedEntry.transactions
                ?.filter(
                  (t) =>
                    t.transactionType === TransactionType.BALANCE_PAYMENT &&
                    t.amountChanged > 0,
                )
                .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0;

            // Calculate total refund amount
            const totalRefundAmount =
              updatedEntry.transactions
                ?.filter(
                  (t) => t.transactionType === TransactionType.REFUND_PAYMENT,
                )
                .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

            const hasRefunds = totalRefundAmount > 0;

            // For individual entry logs - only create if user is authenticated
            if (userId) {
              try {
                const Log = logsModel;
                const player1Name = `${thisEntry.player1Entry.firstName} ${thisEntry.player1Entry.lastName}`;
                const player2Name = thisEntry.player2Entry
                  ? `${thisEntry.player2Entry.firstName} ${thisEntry.player2Entry.lastName}`
                  : null;

                await Log.create({
                  user: userId,
                  action: `Updated entry ${thisEntry.entryNumber} with payment ${payment.referenceNumber}`,
                  metadata: {
                    entryNumber: thisEntry.entryNumber,
                    paymentReference: payment.referenceNumber,
                    amountPaid: dist.amountPaid,
                    newPendingAmount: dist.newPendingAmount,
                    isFullyPaid: dist.isFullyPaid,
                    hasExcess: dist.newPendingAmount < 0,
                    excessAmount:
                      dist.newPendingAmount < 0
                        ? Math.abs(dist.newPendingAmount)
                        : 0,
                    newStatus: newStatus,
                    player1: player1Name,
                    player2: player2Name,
                    eventName: (thisEntry.event as any)?.name,
                    tournamentName: (thisEntry.event as any)?.tournament?.name,
                    updatedBy: {
                      userId: userId,
                      email: ctx.user?.email,
                      name: ctx.user?.name,
                    },
                  },
                });
              } catch (entryLogError) {
                console.error(
                  `Failed to create log for entry ${thisEntry.entryNumber}:`,
                  entryLogError,
                );
              }
            }

            const hasOverPayment = dist.newPendingAmount < 0;
            const totalExcessAmount = hasOverPayment
              ? Math.abs(dist.newPendingAmount)
              : 0;

            // Publish with all the fields needed for the frontend (ORIGINAL LOGIC)
            pubsub.publish("ENTRY_CHANGED", {
              entryChanged: {
                type: dist.isFullyPaid ? "PAID" : "PARTIALLY_PAID",
                entry: {
                  _id: updatedEntry._id,
                  dateUpdated: new Date(),
                  entryNumber: updatedEntry.entryNumber,
                  entryKey: updatedEntry.entryKey,
                  playerList: {
                    player1Name:
                      updatedEntry.player1Entry.firstName +
                      " " +
                      updatedEntry.player1Entry.lastName,
                    player2Name: updatedEntry.player2Entry
                      ? updatedEntry.player2Entry.firstName +
                        " " +
                        updatedEntry.player2Entry.lastName
                      : null,
                  },
                  eventName: (updatedEntry.event as any).name,
                  tournamentName: (updatedEntry.event as any).tournament?.name,
                  club: updatedEntry.club,
                  isInSoftware: updatedEntry.isInSoftware,
                  isEarlyBird: updatedEntry.isEarlyBird,
                  currentStatus: newStatus,
                  hasOverpayment: hasOverPayment,
                  totalExcess: totalExcessAmount,
                  pendingAmount: dist.newPendingAmount,
                  latestPaymentAmount: dist.amountPaid,
                  totalRefundAmount: totalRefundAmount,
                  hasRefunds: hasRefunds,
                  totalPaid: totalPaid,
                  transactions: updatedEntry.transactions,
                },
              },
            });
          }),
        );

        // Enrich payment data for subscription and publish
        for (const payment of createdPayments) {
          const enrichedPayment = await enrichPaymentForSubscription(
            payment,
            existingEntries,
          );

          pubsub.publish(SUB_TRIGGER, {
            paymentChanged: {
              type: "CREATE",
              payment: enrichedPayment,
            },
          });
        }

        // Send email notification
        const tournament = existingEntries[0]?.event?.tournament;
        const allPlayersEmails = existingEntries
          .flatMap((entry) => [
            entry.player1Entry.email,
            entry.player2Entry?.email,
          ])
          .filter(
            (email, index, self) => email && self.indexOf(email) === index,
          );

        const splitPaymentsInfo = createdPayments.map((p) => {
          const entryId = p.entryList[0]?.entry;
          const entry = existingEntries.find(
            (e) => e._id.toString() === entryId?.toString(),
          );
          return {
            referenceNumber: p.referenceNumber || "N/A",
            amount: p.amount,
            entryNumber: entry?.entryNumber || "Unknown",
          };
        });

        // Send email asynchronously
        Promise.resolve()
          .then(async () => {
            try {
              if (!tournament) {
                console.error("Tournament not found for email notification");
                return;
              }

              if (allPlayersEmails.length === 0) {
                console.error(
                  "No valid email addresses found for payment notification",
                );
                return;
              }

              const referenceNumber =
                args.input.referenceNumber || "NO-REF-NUMBER";

              await transporter.sendMail({
                from: `"${tournament?.name}" <${process.env.SMTP_USER}>`,
                to: allPlayersEmails.join(", "),
                replyTo: [process.env.REPLY_TO, "badmintonchallenge@c-one.ph"].filter(Boolean).join(", "),
                cc: process.env.CC,
                subject:
                  createdPayments.length > 1
                    ? `${tournament?.name} | ${createdPayments.length} Payments Created`
                    : `${tournament?.name} | Payment Sent Under Review`,
                html: await render(
                  createElement(PaymentSentEmail, {
                    payment: {
                      referenceNumber: referenceNumber,
                      amount: totalPaymentAmount,
                      payerName: args.input.payerName,
                      method: args.input.method,
                      paymentDate: args.input.paymentDate,
                    },
                    entries: existingEntries,
                    tournament: tournament as ITournament,
                    isSplitPayment: createdPayments.length > 1,
                    splitCount: createdPayments.length,
                    splitPayments: splitPaymentsInfo,
                  }),
                ),
              });

              console.log(
                `✓ Email sent for ${createdPayments.length} payment(s)`,
              );
            } catch (emailError) {
              console.error(
                "Failed to send payment confirmation email:",
                emailError,
              );
            }
          })
          .catch((error) => {
            console.error("Unhandled error in email sending promise:", error);
          });

        return {
          ok: true,
          message:
            createdPayments.length > 1
              ? `Payment successfully split into ${createdPayments.length} separate payments for ${paymentDistribution.length} entr${paymentDistribution.length === 1 ? "y" : "ies"}. Each entry now has its own payment record that can be managed independently.`
              : "Payment successfully saved",
        };
      } catch (error) {
        if (ctx.user?._id) {
          try {
            const Log = logsModel;
            await Log.create({
              user: ctx.user._id,
              action: `Failed to create payment`,
              metadata: {
                error: (error as any).message,
                entryNumbers: args.input.entryList
                  .flatMap((e) => e.entry)
                  .join(", "),
                amount: args.input.amount,
                attemptedBy: {
                  userId: ctx.user._id,
                  email: ctx.user.email,
                  name: ctx.user.name,
                },
              },
            });
          } catch (logError) {
            console.error("Failed to create error log:", logError);
          }
        }

        throw error;
      }
    }),

    updatePayment: compose(
      validateAuth({
        allowedRoles: [Role.ACCOUNTING, Role.ADMIN, Role.ACCOUNTING],
      }),
    )(async (_: any, args: { input: IPaymentInput }) => {
      try {
        const entryNumbers = args.input.entryList.flatMap((e) => e.entry);
        const existingEntries = await Entry.find({
          entryNumber: { $in: entryNumbers },
        });

        const existingEntryNumbers = existingEntries.map((e) => e.entryNumber);
        const missingEntryNumbers = entryNumbers.filter(
          (num) => !existingEntryNumbers.includes(num),
        );

        if (missingEntryNumbers.length > 0) {
          throw new GraphQLError(
            `Entries not found: ${missingEntryNumbers.join(", ")}`,
            {
              extensions: { code: "NOT_FOUND" },
            },
          );
        }

        const paymentData = {
          ...args.input,
          entryList: args.input.entryList.map((item) => ({
            entry: existingEntries
              .filter((entry) => item.entry.includes(entry.entryNumber))
              .map((entry) => entry._id),
            isFullyPaid: item.isFullyPaid,
          })),
        };

        const payment = await Payment.findByIdAndUpdate(
          args.input._id,
          paymentData,
          {
            new: true,
          },
        ).populate("entryList.entry");

        if (!payment)
          throw new GraphQLError("Payment not found", {
            extensions: { code: "NOT_FOUND" },
          });

        const enrichedPayment = await enrichPaymentForSubscription(
          payment,
          existingEntries,
        );

        pubsub.publish(SUB_TRIGGER, {
          paymentChanged: {
            type: "UPDATE",
            payment: enrichedPayment,
          },
        });

        return {
          ok: true,
          message: "Payment updated successfully",
        };
      } catch (error) {
        throw error;
      }
    }),

    verifyPayment: compose(
      validateAuth({
        allowedRoles: [Role.ACCOUNTING, Role.ADMIN, Role.ACCOUNTING],
      }),
    )(async (_: any, args: { _id: string }, ctx: IContext) => {
      try {
        if (!ctx.user)
          throw new GraphQLError("Unauthorized", {
            extensions: { code: "UNAUTHORIZED" },
          });

        const payment = (await Payment.findById(args._id).populate(
          "entryList.entry",
        )) as IEnrichedPayment;

        if (!payment)
          throw new GraphQLError("Payment not found", {
            extensions: { code: "NOT_FOUND" },
          });

        const currentStatus =
          payment.statuses[payment.statuses.length - 1]?.status;
        if (currentStatus === PaymentStatus.VERIFIED) {
          throw new GraphQLError("Payment is already verified", {
            extensions: { code: "INVALID_OPERATION" },
          });
        }

        // Store previous status for logging
        const previousStatus = currentStatus || "PENDING";

        payment.statuses.push({
          status: PaymentStatus.VERIFIED,
          date: new Date(),
          by: ctx.user,
        });

        await payment.save();

        // Log payment verification
        try {
          const Log = logsModel;
          const entryNumbers = payment.entryList
            .map((e) => e.entry.entryNumber)
            .join(", ");

          await Log.create({
            user: ctx.user._id,
            action: `Verified payment ${payment.referenceNumber} for entries: ${entryNumbers}`,
            metadata: {
              paymentId: payment._id,
              paymentReferenceNumber: payment.referenceNumber,
              payerName: payment.payerName,
              amount: payment.amount,
              paymentMethod: payment.method,
              paymentDate: payment.paymentDate,
              previousStatus: previousStatus,
              newStatus: PaymentStatus.VERIFIED,
              verifiedBy: {
                userId: ctx.user._id,
                email: ctx.user.email,
                name: ctx.user.name,
              },
              verifiedEntries: payment.entryList.map((e) => ({
                entryNumber: e.entry.entryNumber,
                isFullyPaid: e.isFullyPaid,
              })),
            },
          });
        } catch (logError) {
          console.error(
            "Failed to create log entry for payment verification:",
            logError,
          );
        }

        const entryIds = payment.entryList.map((e) => e.entry._id);
        const existingEntries = await Entry.find({
          _id: { $in: entryIds },
        }).populate([
          {
            path: "event",
            populate: { path: "tournament" },
          },
        ]);

        const fullyPaidEntryIds = payment.entryList
          .filter((e) => e.isFullyPaid)
          .map((e) => e.entry._id.toString());

        const entriesWithPaymentAmount = await Promise.all(
          existingEntries.map(async (entry) => {
            const paymentTransaction = entry.transactions?.find(
              (t) =>
                t.transactionId === payment._id.toString() &&
                t.transactionType === TransactionType.BALANCE_PAYMENT,
            );

            return {
              entry,
              amountPaid: paymentTransaction?.amountChanged || 0,
              isFullyPaid: fullyPaidEntryIds.includes(entry._id.toString()),
              currentPendingAmount: paymentTransaction?.pendingAmount || 0,
            };
          }),
        );

        await Promise.all(
          entriesWithPaymentAmount.map(
            async ({
              entry,
              amountPaid,
              isFullyPaid,
              currentPendingAmount,
            }) => {
              // Get the payment transaction
              const paymentTransaction = entry.transactions?.find(
                (t) =>
                  t.transactionId === payment._id.toString() &&
                  t.transactionType === TransactionType.BALANCE_PAYMENT,
              );

              const pendingAmount = paymentTransaction?.pendingAmount ?? 0;
              const hasOverpayment = pendingAmount < 0;
              const overpaymentAmount = hasOverpayment
                ? Math.abs(pendingAmount)
                : 0;

              const allPaymentsForEntry = await Payment.find({
                "entryList.entry": entry._id,
              });

              let verifiedPaymentCount = 0;
              let unverifiedPaymentCount = 0;
              let rejectedPaymentCount = 0;
              let verifiedPayments: any[] = [];
              let totalVerifiedAmount = 0;

              for (const p of allPaymentsForEntry) {
                const latestPaymentStatus =
                  p.statuses[p.statuses.length - 1]?.status;

                // Skip rejected payments - they don't count toward verification
                if (latestPaymentStatus === PaymentStatus.REJECTED) {
                  rejectedPaymentCount++;
                  continue;
                }

                const isThisPaymentVerified =
                  latestPaymentStatus === PaymentStatus.VERIFIED;

                if (isThisPaymentVerified) {
                  verifiedPaymentCount++;
                  verifiedPayments.push(p);
                  totalVerifiedAmount += p.amount;
                } else {
                  unverifiedPaymentCount++;
                }
              }

              // Add the current payment to verified amount if it's being verified now
              if (
                !verifiedPayments.some(
                  (p) => p._id.toString() === payment._id.toString(),
                )
              ) {
                totalVerifiedAmount += amountPaid;
                verifiedPaymentCount++;
              }

              // Filter out REJECTED payments for verification check
              const relevantPayments = allPaymentsForEntry.filter((p) => {
                const latestStatus = p.statuses[p.statuses.length - 1]?.status;
                return latestStatus !== PaymentStatus.REJECTED;
              });

              const allRelevantPaymentsVerified =
                relevantPayments.length > 0 &&
                relevantPayments.every(
                  (p) =>
                    p.statuses[p.statuses.length - 1]?.status ===
                    PaymentStatus.VERIFIED,
                ) &&
                unverifiedPaymentCount === 0;

              const isThisPaymentVerified = payment.statuses.some(
                (s) => s.status === PaymentStatus.VERIFIED,
              );

              const initialFeeTransaction = entry.transactions?.find(
                (t) => t.transactionType === TransactionType.INITIAL_FEE,
              );
              const entryFee = initialFeeTransaction?.pendingAmount || 0;

              // Check if total verified payments cover the entry fee
              const isEntryFullyPaid = totalVerifiedAmount >= entryFee;

              const remainingBalance = Math.max(
                0,
                entryFee - totalVerifiedAmount,
              );

              // Get last transaction for later use
              const lastTransaction =
                entry.transactions?.[entry.transactions.length - 1];

              let finalEntryStatus: EntryStatus;

              // CORRECT LOGIC: Only set to VERIFIED if entry is fully paid
              if (allRelevantPaymentsVerified) {
                if (isEntryFullyPaid) {
                  finalEntryStatus = EntryStatus.VERIFIED;
                } else {
                  finalEntryStatus = EntryStatus.PAYMENT_VERIFIED;
                }
              } else {
                finalEntryStatus = EntryStatus.PAYMENT_VERIFIED;
              }

              const hasPaymentVerifiedForThisPayment = payment.referenceNumber
                ? entry.statuses.some(
                    (s) =>
                      s.status === EntryStatus.PAYMENT_VERIFIED &&
                      s.reason?.includes(payment.referenceNumber as string),
                  )
                : entry.statuses.some(
                    (s) =>
                      s.status === EntryStatus.PAYMENT_VERIFIED &&
                      s.reason?.includes(payment._id.toString()),
                  );

              let reasonMessage = "";

              if (finalEntryStatus === EntryStatus.VERIFIED) {
                if (verifiedPaymentCount > 1) {
                  reasonMessage =
                    `Entry fully paid after ${verifiedPaymentCount} verified payments. ` +
                    `This payment of ₱${amountPaid.toFixed(2)} (Ref: ${payment.referenceNumber}) ` +
                    `completed the payment. Total paid: ₱${totalVerifiedAmount.toFixed(2)}.`;
                } else {
                  reasonMessage =
                    `Payment verified and entry fully paid. ` +
                    `Amount: ₱${amountPaid.toFixed(2)} (Ref: ${payment.referenceNumber})`;
                }
              } else {
                if (verifiedPaymentCount > 1) {
                  reasonMessage =
                    `Payment of ₱${amountPaid.toFixed(2)} (Ref: ${payment.referenceNumber}) verified. ` +
                    `Entry still has remaining balance of ₱${remainingBalance.toFixed(2)}. ` +
                    `Total paid so far: ₱${totalVerifiedAmount.toFixed(2)} out of ₱${entryFee.toFixed(2)}.`;
                } else {
                  reasonMessage =
                    `Payment of ₱${amountPaid.toFixed(2)} (Ref: ${payment.referenceNumber}) verified. ` +
                    `Entry still has remaining balance of ₱${remainingBalance.toFixed(2)}.`;
                }
              }

              if (isThisPaymentVerified && !hasPaymentVerifiedForThisPayment) {
                entry.statuses.push({
                  status: EntryStatus.PAYMENT_VERIFIED,
                  date: new Date(),
                  by: ctx.user,
                  reason: reasonMessage,
                });
              }

              if (allRelevantPaymentsVerified && isEntryFullyPaid) {
                const hasVerified = entry.statuses.some(
                  (s) => s.status === EntryStatus.VERIFIED,
                );

                if (!hasVerified) {
                  entry.statuses = entry.statuses.filter(
                    (s) => s.status !== EntryStatus.VERIFIED,
                  );

                  entry.statuses.push({
                    status: EntryStatus.VERIFIED,
                    date: new Date(),
                    by: ctx.user,
                    reason: reasonMessage,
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
                      .populate("player");

                    for (const jersey of jerseys) {
                      jersey.statuses.push({
                        status: JerseyStatus.PAID,
                        dateUpdated: new Date(),
                      });
                      await jersey.save();

                      try {
                        const Log = logsModel;
                        await Log.create({
                          user: ctx.user._id,
                          action: `Updated jersey status to PAID for player ${jersey.player?.firstName || ""} ${jersey.player?.lastName || ""} in entry ${entry.entryNumber}`,
                          metadata: {
                            entryNumber: entry.entryNumber,
                            jerseyId: jersey._id,
                            playerId: jersey.player?._id,
                            playerName:
                              `${jersey.player?.firstName || ""} ${jersey.player?.lastName || ""}`.trim(),
                            jerseySize: jersey.size,
                            previousJerseyStatus:
                              jersey.statuses[jersey.statuses.length - 2]
                                ?.status || "PENDING",
                            newJerseyStatus: JerseyStatus.PAID,
                            updatedBy: {
                              userId: ctx.user._id,
                              email: ctx.user.email,
                              name: ctx.user.name,
                            },
                            reason: `All payments verified for entry ${entry.entryNumber}`,
                            paymentReference: payment.referenceNumber,
                            isDoublesEntry: playerIds.length > 1,
                          },
                        });
                      } catch (jerseyLogError) {
                        console.error(
                          "Failed to create jersey status log:",
                          jerseyLogError,
                        );
                      }

                      const populatedJersey = await jerseyModel
                        .findById(jersey._id)
                        .populate("player")
                        .populate("tournament")
                        .populate("statuses");

                      if (populatedJersey) {
                        pubsub.publish("JERSEY_CHANGED", {
                          jerseyChanged: {
                            type: "UPDATE",
                            jersey: populatedJersey,
                          },
                        });
                      }
                    }
                  }
                }
              } else {
                if (!allRelevantPaymentsVerified) {
                  console.error(
                    `Not all payments are verified (${unverifiedPaymentCount} unverified, ${rejectedPaymentCount} rejected)`,
                  );
                }
                if (!isEntryFullyPaid) {
                  console.error(
                    `Payment verified but entry still has balance of ₱${remainingBalance}`,
                  );
                }
              }

              // ============= FIX: Update isFullyPaid for ALL payments for this entry =============
              // After determining that the entry is fully paid, update ALL payments for this entry
              if (isEntryFullyPaid) {
                // Find all payments for this entry
                const allPaymentsForThisEntry = await Payment.find({
                  "entryList.entry": entry._id,
                }).populate("entryList.entry");

                // For each payment, update the specific entry in its entryList
                for (const p of allPaymentsForThisEntry) {
                  // Cast p as IEnrichedPayment to access computed fields
                  const enrichedPayment = p as IEnrichedPayment;

                  const entryIndex = enrichedPayment.entryList.findIndex(
                    (item: any) => {
                      const itemEntryId =
                        item.entry?._id?.toString() || item.entry?.toString();
                      return itemEntryId === entry._id.toString();
                    },
                  );

                  if (entryIndex !== -1) {
                    const entryListItem = enrichedPayment.entryList[entryIndex];
                    if (entryListItem && !entryListItem.isFullyPaid) {
                      // Update the isFullyPaid flag for this entry in this payment
                      entryListItem.isFullyPaid = true;
                      await enrichedPayment.save();

                      // Get fresh entry data for this payment to ensure we have all data
                      const freshPayment = await Payment.findById(
                        p._id,
                      ).populate("entryList.entry");

                      if (freshPayment) {
                        // Enrich this payment for subscription
                        const enrichedPaymentData =
                          await enrichPaymentForSubscription(
                            freshPayment,
                            existingEntries,
                          );

                        // Publish update for this payment
                        pubsub.publish(SUB_TRIGGER, {
                          paymentChanged: {
                            type: "UPDATE",
                            payment: enrichedPaymentData,
                          },
                        });
                      }
                    }
                  }
                }
              }

              try {
                const Log = logsModel;

                const player1Name = `${entry.player1Entry.firstName} ${entry.player1Entry.lastName}`;
                const player2Name = entry.player2Entry
                  ? `${entry.player2Entry.firstName} ${entry.player2Entry.lastName}`
                  : null;

                const eventTypeDisplay =
                  entry.event.type === "SINGLES" ? "Singles" : "Doubles";
                const entryPreviousStatus =
                  entry.statuses[entry.statuses.length - 2]?.status ||
                  "PENDING";

                await Log.create({
                  user: ctx.user._id,
                  action: `Updated ${eventTypeDisplay} entry ${entry.entryNumber} status to ${finalEntryStatus} via payment verification`,
                  metadata: {
                    entryNumber: entry.entryNumber,
                    tournamentName: entry.event.tournament.name,
                    eventName: entry.event.name,
                    eventType: entry.event.type,
                    player1: player1Name,
                    player2: player2Name,
                    previousStatus: entryPreviousStatus,
                    newStatus: finalEntryStatus,
                    paymentReference: payment.referenceNumber,
                    paymentAmount: amountPaid,
                    isFullyPaid: isFullyPaid,
                    allPaymentsVerified: allRelevantPaymentsVerified,
                    isEntryFullyPaid: isEntryFullyPaid,
                    hasOverpayment: hasOverpayment,
                    overpaymentAmount: overpaymentAmount,
                    remainingBalance: remainingBalance,
                    totalVerifiedAmount: totalVerifiedAmount,
                    entryTotalFee: entryFee,
                    verifiedPaymentCount: verifiedPaymentCount,
                    unverifiedPaymentCount: unverifiedPaymentCount,
                    rejectedPaymentCount: rejectedPaymentCount,
                    totalPayments: allPaymentsForEntry.length,
                    updatedBy: {
                      userId: ctx.user._id,
                      email: ctx.user.email,
                      name: ctx.user.name,
                    },
                    notes: reasonMessage,
                  },
                });
              } catch (entryLogError) {
                console.error(
                  `Failed to create log entry for entry ${entry.entryNumber}:`,
                  entryLogError,
                );
              }

              await entry.save();

              await transporter.sendMail({
                from: `"${entry?.event?.tournament?.name}" <${process.env.SMTP_USER}>`,
                to: [entry.player1Entry.email, entry.player2Entry?.email]
                  .filter(Boolean)
                  .join(", "),
                replyTo: [process.env.REPLY_TO, "badmintonchallenge@c-one.ph"].filter(Boolean).join(", "),
                cc: process.env.CC,
                subject: isEntryFullyPaid
                  ? `Entry Verified 🥳 | ${entry?.event?.tournament?.name}`
                  : `Payment Verified (Balance: ₱${remainingBalance.toFixed(2)}) | ${entry?.event?.tournament?.name}`,
                html: await render(
                  createElement(VerifiedEmail, {
                    entry: entry,
                    event: entry.event,
                    tournament: entry.event.tournament,
                    entryEventAmountDetails:
                      await entryResolvers.Query.entryEventAmountDetails(
                        _,
                        {
                          referenceNumber: `${entry.entryNumber}_${entry.entryKey}`,
                        },
                        ctx,
                      ),
                  }),
                ),
              });

              const finalPendingAmount = lastTransaction?.pendingAmount ?? 0;
              const hasOverpaymentFinal = finalPendingAmount < 0;
              const totalExcessFinal = hasOverpaymentFinal
                ? Math.abs(finalPendingAmount)
                : 0;

              const totalPaid =
                entry.transactions
                  ?.filter(
                    (t) =>
                      t.transactionType === TransactionType.BALANCE_PAYMENT &&
                      t.amountChanged > 0,
                  )
                  .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0;

              const totalRefundAmount =
                entry.transactions
                  ?.filter(
                    (t) => t.transactionType === TransactionType.REFUND_PAYMENT,
                  )
                  .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

              const hasRefunds = totalRefundAmount > 0;

              pubsub.publish("ENTRY_CHANGED", {
                entryChanged: {
                  type:
                    finalEntryStatus === EntryStatus.VERIFIED
                      ? "VERIFIED"
                      : "PARTIALLY_PAID",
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
                    eventName: entry.event.name,
                    tournamentName: entry.event.tournament.name,
                    club: entry.club,
                    isInSoftware: entry.isInSoftware,
                    isEarlyBird: entry.isEarlyBird,
                    currentStatus: finalEntryStatus,
                    hasOverpayment: hasOverpaymentFinal,
                    totalExcess: totalExcessFinal,
                    pendingAmount: finalPendingAmount,
                    latestPaymentAmount: amountPaid,
                    totalRefundAmount: totalRefundAmount,
                    hasRefunds: hasRefunds,
                    totalPaid: totalPaid,
                    transactions: entry.transactions,
                    paymentDetails: {
                      hasMultiplePayments: verifiedPaymentCount > 1,
                      verifiedPaymentCount: verifiedPaymentCount,
                      remainingBalance: remainingBalance,
                      isCompletingPayment: isEntryFullyPaid,
                    },
                  },
                },
              });
            },
          ),
        );

        const freshPayment = await Payment.findById(payment._id).populate(
          "entryList.entry",
        );
        if (freshPayment) {
          const enrichedPaymentData = await enrichPaymentForSubscription(
            freshPayment,
            existingEntries,
          );

          pubsub.publish(SUB_TRIGGER, {
            paymentChanged: {
              type: "UPDATE",
              payment: enrichedPaymentData,
            },
          });
        }

        return {
          ok: true,
          message: "Payment verified successfully",
        };
      } catch (error) {
        try {
          const Log = logsModel;
          await Log.create({
            user: ctx.user?._id || null,
            action: `Payment verification failed for payment ID: ${args._id}`,
            metadata: {
              paymentId: args._id,
              error: error instanceof Error ? error.message : String(error),
              timestamp: new Date(),
            },
          });
        } catch (logError) {
          console.error("Failed to create error log entry:", logError);
        }
        throw error;
      }
    }),

    revertPayment: compose(
      validateAuth({
        allowedRoles: [
          Role.ADMIN,
          Role.ORGANIZER,
          Role.SUPPORT,
          Role.ACCOUNTING,
        ],
      }),
    )(async (_: any, args: { _id: string }, ctx: IContext) => {
      try {
        if (!ctx.user) {
          throw new GraphQLError("Unauthorized", {
            extensions: { code: "UNAUTHORIZED" },
          });
        }

        // Find the payment with populated entries
        const payment = await Payment.findById(args._id).populate(
          "entryList.entry",
        );

        if (!payment) {
          throw new GraphQLError("Payment not found", {
            extensions: { code: "NOT_FOUND" },
          });
        }

        // Get the current status
        const currentStatus =
          payment.statuses[payment.statuses.length - 1]?.status;

        // Find the previous status (before it was verified or rejected)
        let previousStatus: PaymentStatus = PaymentStatus.SENT;

        if (payment.statuses && payment.statuses.length > 0) {
          for (let i = payment.statuses.length - 2; i >= 0; i--) {
            const statusEntry = payment.statuses[i];
            if (statusEntry && statusEntry.status) {
              const status = statusEntry.status;
              if (
                status !== PaymentStatus.VERIFIED &&
                status !== PaymentStatus.REJECTED &&
                status !== PaymentStatus.DUPLICATE &&
                status !== PaymentStatus.CANCELLED
              ) {
                previousStatus = status;
                break;
              }
            }
          }
        }

        if (currentStatus === PaymentStatus.REFUNDED) {
          throw new GraphQLError(
            "Payment has already been refunded. Use refund function instead.",
            {
              extensions: { code: "INVALID_OPERATION" },
            },
          );
        }

        const userId = ctx.user._id;
        const entryNumbers = payment.entryList
          .map((e: any) => e.entry?.entryNumber)
          .filter(Boolean)
          .join(", ");

        // Check if this is a rejected payment (has REFUND_PAYMENT transaction)
        const isRejectedPayment =
          currentStatus === PaymentStatus.REJECTED ||
          currentStatus === PaymentStatus.DUPLICATE;

        // Process each entry
        await Promise.all(
          payment.entryList.map(async (entryItem: any) => {
            const entry = entryItem.entry;
            if (!entry) return;

            // Get the entry's total fee
            const initialFeeTransaction = entry.transactions?.find(
              (t: any) => t.transactionType === TransactionType.INITIAL_FEE,
            );
            const entryFee = initialFeeTransaction?.pendingAmount || 0;

            if (isRejectedPayment) {
              // ============= HANDLE REVERTING A REJECTED PAYMENT =============
              // Find the REFUND_PAYMENT transaction
              const refundTransactionIndex = entry.transactions?.findIndex(
                (t: any) =>
                  t.transactionId === payment._id.toString() &&
                  t.transactionType === TransactionType.REFUND_PAYMENT,
              );

              // Remove the REFUND_PAYMENT transaction
              if (
                refundTransactionIndex !== undefined &&
                refundTransactionIndex !== -1
              ) {
                entry.transactions.splice(refundTransactionIndex, 1);
                entry.markModified("transactions");
              }

              // Add back the BALANCE_PAYMENT transaction
              const amountPaid = payment.amount; // Use the full payment amount

              // Calculate how much of this payment was applied to this entry
              let appliedAmount = 0;
              const paymentEntry = payment.entryList.find(
                (item: any) =>
                  item.entry._id.toString() === entry._id.toString(),
              );

              if (paymentEntry && paymentEntry.isFullyPaid) {
                appliedAmount = entryFee; // Full amount
              } else {
                // Calculate based on distribution
                const totalEntries = payment.entryList.length;
                appliedAmount = amountPaid / totalEntries;
              }

              // Calculate new pending amount after restoring this payment
              // Find other valid payments
              const otherPayments = await Payment.find({
                "entryList.entry": entry._id,
                _id: { $ne: payment._id },
              });

              let otherPaymentsAmount = 0;
              for (const otherPayment of otherPayments) {
                const otherStatus =
                  otherPayment.statuses[otherPayment.statuses.length - 1]
                    ?.status;
                if (
                  otherStatus !== PaymentStatus.REJECTED &&
                  otherStatus !== PaymentStatus.CANCELLED
                ) {
                  const otherTransaction = entry.transactions?.find(
                    (t: any) =>
                      t.transactionId === otherPayment._id.toString() &&
                      t.transactionType === TransactionType.BALANCE_PAYMENT,
                  );
                  if (otherTransaction) {
                    otherPaymentsAmount += otherTransaction.amountChanged || 0;
                  }
                }
              }

              const totalPaymentsAfterRestore =
                otherPaymentsAmount + appliedAmount;
              const newPendingAmount = Math.max(
                0,
                entryFee - totalPaymentsAfterRestore,
              );

              // Add the BALANCE_PAYMENT transaction back
              entry.transactions.push({
                transactionId: payment._id.toString(),
                transactionType: TransactionType.BALANCE_PAYMENT,
                pendingAmount: newPendingAmount,
                amountChanged: appliedAmount,
                transactionDate: new Date(),
              });

              // Determine the new entry status
              let newEntryStatus: EntryStatus;
              if (totalPaymentsAfterRestore >= entryFee) {
                newEntryStatus = EntryStatus.PAYMENT_PAID;
              } else if (totalPaymentsAfterRestore > 0) {
                newEntryStatus = EntryStatus.PAYMENT_PARTIALLY_PAID;
              } else {
                newEntryStatus = EntryStatus.PAYMENT_PENDING;
              }

              // Remove the REJECTED status and add the restored status
              // Find and remove statuses related to rejection
              const rejectionDate =
                payment.statuses.find(
                  (s) => s.status === PaymentStatus.REJECTED,
                )?.date || payment.paymentDate;
              const statusesToRemove: number[] = [];

              if (entry.statuses && entry.statuses.length > 0) {
                for (let i = 0; i < entry.statuses.length; i++) {
                  const statusEntry = entry.statuses[i];
                  if (statusEntry && statusEntry.date >= rejectionDate) {
                    if (statusEntry.status === EntryStatus.PAYMENT_REJECTED) {
                      statusesToRemove.push(i);
                    }
                  }
                }
              }

              for (let i = statusesToRemove.length - 1; i >= 0; i--) {
                entry.statuses.splice(statusesToRemove[i], 1);
              }

              // Add the restored status
              entry.statuses.push({
                status: newEntryStatus,
                date: new Date(),
                by: ctx.user,
                reason: `Payment restored from rejected state - ₱${appliedAmount.toFixed(2)} (Ref: ${payment.referenceNumber}). Entry status: ${newEntryStatus}.`,
              });

              await entry.save();

              // Fetch the updated entry with populated event and tournament data
              const updatedEntry = await Entry.findById(entry._id)
                .populate({
                  path: "event",
                  populate: { path: "tournament" },
                })
                .lean();

              if (!updatedEntry) return;

              // Publish entry changed event with populated data
              pubsub.publish("ENTRY_CHANGED", {
                entryChanged: {
                  type: "UPDATE",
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
                    eventName: updatedEntry.event?.name || "",
                    tournamentName: updatedEntry.event?.tournament?.name || "",
                    club: updatedEntry.club,
                    isInSoftware: updatedEntry.isInSoftware,
                    isEarlyBird: updatedEntry.isEarlyBird,
                    currentStatus: newEntryStatus,
                    pendingAmount: newPendingAmount,
                    transactions: updatedEntry.transactions,
                    totalPaid: totalPaymentsAfterRestore,
                    totalRefundAmount:
                      updatedEntry.transactions
                        ?.filter(
                          (t: any) =>
                            t.transactionType ===
                            TransactionType.REFUND_PAYMENT,
                        )
                        .reduce(
                          (sum: number, t: any) =>
                            sum + Math.abs(t.amountChanged),
                          0,
                        ) || 0,
                    hasRefunds:
                      updatedEntry.transactions?.some(
                        (t: any) =>
                          t.transactionType === TransactionType.REFUND_PAYMENT,
                      ) || false,
                    hasOverpayment: totalPaymentsAfterRestore > entryFee,
                    totalExcess:
                      totalPaymentsAfterRestore > entryFee
                        ? totalPaymentsAfterRestore - entryFee
                        : 0,
                    latestPaymentAmount: appliedAmount,
                  },
                },
              });
            } else {
              // ============= HANDLE REVERTING A VERIFIED PAYMENT (existing logic) =============
              // Find the payment transaction
              const paymentTransactionIndex = entry.transactions?.findIndex(
                (t: any) =>
                  t.transactionId === payment._id.toString() &&
                  t.transactionType === TransactionType.BALANCE_PAYMENT,
              );

              if (
                paymentTransactionIndex === undefined ||
                paymentTransactionIndex === -1
              ) {
                console.log(
                  `No payment transaction found for entry ${entry.entryNumber}`,
                );
                return;
              }

              const paymentTransaction =
                entry.transactions?.[paymentTransactionIndex];
              if (!paymentTransaction) return;

              const amountPaid = paymentTransaction
                ? paymentTransaction.amountChanged || 0
                : 0;

              // Calculate total from ALL OTHER payments (excluding this one)
              const allOtherPayments = await Payment.find({
                "entryList.entry": entry._id,
                _id: { $ne: payment._id },
              });

              let totalOtherPaymentsAmount = 0;
              for (const otherPayment of allOtherPayments) {
                const latestStatus =
                  otherPayment.statuses[otherPayment.statuses.length - 1]
                    ?.status;
                if (
                  latestStatus !== PaymentStatus.REJECTED &&
                  latestStatus !== PaymentStatus.CANCELLED
                ) {
                  const otherPaymentTransaction = entry.transactions?.find(
                    (t: any) =>
                      t.transactionId === otherPayment._id.toString() &&
                      t.transactionType === TransactionType.BALANCE_PAYMENT,
                  );
                  if (otherPaymentTransaction) {
                    totalOtherPaymentsAmount +=
                      otherPaymentTransaction.amountChanged || 0;
                  }
                }
              }

              // Calculate total including this payment
              const totalAllPayments = totalOtherPaymentsAmount + amountPaid;

              // Determine the correct status based on ALL payments
              let newEntryStatus: EntryStatus;

              if (totalAllPayments >= entryFee) {
                newEntryStatus = EntryStatus.PAYMENT_PAID;
              } else if (totalAllPayments > 0) {
                newEntryStatus = EntryStatus.PAYMENT_PARTIALLY_PAID;
              } else {
                newEntryStatus = EntryStatus.PAYMENT_PENDING;
              }

              // Remove ONLY the VERIFIED and PAYMENT_VERIFIED statuses
              const verificationDate =
                payment.statuses.find(
                  (s) => s.status === PaymentStatus.VERIFIED,
                )?.date || payment.paymentDate;
              const statusesToRemove: number[] = [];

              if (entry.statuses && entry.statuses.length > 0) {
                for (let i = 0; i < entry.statuses.length; i++) {
                  const statusEntry = entry.statuses[i];
                  if (statusEntry && statusEntry.date >= verificationDate) {
                    if (
                      statusEntry.status === EntryStatus.VERIFIED ||
                      statusEntry.status === EntryStatus.PAYMENT_VERIFIED
                    ) {
                      statusesToRemove.push(i);
                    }
                  }
                }
              }

              for (let i = statusesToRemove.length - 1; i >= 0; i--) {
                entry.statuses.splice(statusesToRemove[i], 1);
              }

              const lastStatus =
                entry.statuses[entry.statuses.length - 1]?.status;
              if (lastStatus !== newEntryStatus) {
                entry.statuses.push({
                  status: newEntryStatus,
                  date: new Date(),
                  by: ctx.user,
                  reason: `Payment verification reverted - ₱${amountPaid.toFixed(2)} (Ref: ${payment.referenceNumber}). Entry status: ${newEntryStatus}.`,
                });
              }

              await entry.save();

              const updatedEntry = await Entry.findById(entry._id)
                .populate({
                  path: "event",
                  populate: { path: "tournament" },
                })
                .lean();

              if (!updatedEntry) return;

              pubsub.publish("ENTRY_CHANGED", {
                entryChanged: {
                  type: "UPDATE",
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
                    eventName: updatedEntry.event?.name || "",
                    tournamentName: updatedEntry.event?.tournament?.name || "",
                    club: updatedEntry.club,
                    isInSoftware: updatedEntry.isInSoftware,
                    isEarlyBird: updatedEntry.isEarlyBird,
                    currentStatus: newEntryStatus,
                    pendingAmount: Math.max(0, entryFee - totalAllPayments),
                    transactions: updatedEntry.transactions,
                    totalPaid: totalAllPayments,
                    totalRefundAmount:
                      updatedEntry.transactions
                        ?.filter(
                          (t: any) =>
                            t.transactionType ===
                            TransactionType.REFUND_PAYMENT,
                        )
                        .reduce(
                          (sum: number, t: any) =>
                            sum + Math.abs(t.amountChanged),
                          0,
                        ) || 0,
                    hasRefunds:
                      updatedEntry.transactions?.some(
                        (t: any) =>
                          t.transactionType === TransactionType.REFUND_PAYMENT,
                      ) || false,
                    hasOverpayment: totalAllPayments > entryFee,
                    totalExcess:
                      totalAllPayments > entryFee
                        ? totalAllPayments - entryFee
                        : 0,
                    latestPaymentAmount: amountPaid,
                  },
                },
              });
            }

            try {
              const Log = logsModel;
              await Log.create({
                user: userId,
                action: isRejectedPayment
                  ? `Restored rejected payment of ₱${payment.amount} from entry ${entry.entryNumber}`
                  : `Reverted payment verification of ₱${payment.amount} from entry ${entry.entryNumber}`,
                metadata: {
                  entryNumber: entry.entryNumber,
                  paymentReference: payment.referenceNumber,
                  amount: payment.amount,
                  isRejectedPayment: isRejectedPayment,
                  revertedBy: {
                    userId: userId,
                    email: ctx.user.email,
                    name: ctx.user.name,
                  },
                },
              });
            } catch (logError) {
              console.error(
                `Failed to create log for entry ${entry.entryNumber}:`,
                logError,
              );
            }
          }),
        );

        // Update payment status
        if (payment.statuses && payment.statuses.length > 0) {
          payment.statuses.pop();
        }

        payment.statuses.push({
          status: previousStatus,
          date: new Date(),
          by: ctx.user,
          reason: isRejectedPayment
            ? `Payment restored from ${currentStatus} by ${ctx.user.name}. Payment restored to ${previousStatus} status.`
            : `Payment verification reverted by ${ctx.user.name}. Payment restored to ${previousStatus} status.`,
        });

        await payment.save();

        // Log payment revert
        try {
          const Log = logsModel;
          await Log.create({
            user: userId,
            action: isRejectedPayment
              ? `Restored rejected payment ${payment.referenceNumber} (restored to ${previousStatus}) for entries: ${entryNumbers}`
              : `Reverted payment verification for ${payment.referenceNumber} (restored to ${previousStatus}) for entries: ${entryNumbers}`,
            metadata: {
              paymentId: payment._id,
              paymentReferenceNumber: payment.referenceNumber,
              payerName: payment.payerName,
              amount: payment.amount,
              paymentMethod: payment.method,
              paymentDate: payment.paymentDate,
              previousStatus: currentStatus,
              newStatus: previousStatus,
              isRejectedPayment: isRejectedPayment,
              revertedBy: {
                userId: userId,
                email: ctx.user.email,
                name: ctx.user.name,
              },
              affectedEntries: payment.entryList.map((e: any) => ({
                entryNumber: e.entry?.entryNumber,
              })),
            },
          });
        } catch (logError) {
          console.error("Failed to create payment revert log:", logError);
        }

        // Get fresh payment data for subscription
        const freshPayment = await Payment.findById(payment._id).populate(
          "entryList.entry",
        );

        const enrichedPayment = await enrichPaymentForSubscription(
          freshPayment,
          [],
        );

        pubsub.publish("PAYMENT_CHANGED", {
          paymentChanged: {
            type: "UPDATE",
            payment: {
              ...enrichedPayment,
              currentStatus: previousStatus,
            },
          },
        });

        return {
          ok: true,
          message: isRejectedPayment
            ? `Payment of ₱${payment.amount.toLocaleString()} has been successfully restored from rejected state. Payment status restored to ${previousStatus}.`
            : `Payment verification for ₱${payment.amount.toLocaleString()} has been successfully reverted. Payment status restored to ${previousStatus}.`,
        };
      } catch (error) {
        try {
          const Log = logsModel;
          await Log.create({
            user: ctx.user?._id || null,
            action: `Payment revert failed for payment ID: ${args._id}`,
            metadata: {
              paymentId: args._id,
              error: error instanceof Error ? error.message : String(error),
              timestamp: new Date(),
            },
          });
        } catch (logError) {
          console.error("Failed to create error log:", logError);
        }
        throw error;
      }
    }),

    transferPaymentToOtherEntry: compose(
      validateAuth({
        allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
      }),
    )(async (_: any, args: { input: ITransferPaymentInput }, ctx: IContext) => {
      let originalEntriesDisplay = "";
      let newEntryNumbers: string[] = [];
      let newEntriesDisplay = "";
      let originalEntriesInfo: Array<{
        entryNumber: string;
        entryKey: string;
        fullReference: string;
        player1Name: string;
        player2Name: string | null;
        eventName: string;
        tournamentName: string;
      }> = [];

      try {
        const payment = await Payment.findById(args.input._id).populate(
          "entryList.entry",
        );

        if (!payment) {
          throw new GraphQLError("Payment not found", {
            extensions: { code: "NOT_FOUND" },
          });
        }

        // const currentStatus = payment.statuses[payment.statuses.length - 1]?.status
        // if (currentStatus !== PaymentStatus.SENT) {
        //   throw new GraphQLError("Only payments with SENT status can be transferred", {
        //     extensions: { code: "INVALID_OPERATION" },
        //   })
        // }

        newEntryNumbers = args.input.entryList.flatMap((e) => e.entry);

        const newEntries = await Entry.find({
          entryNumber: { $in: newEntryNumbers },
        }).populate([
          {
            path: "event",
            populate: { path: "tournament" },
          },
        ]);

        const existingEntryNumbers = newEntries.map((e) => e.entryNumber);
        const missingEntryNumbers = newEntryNumbers.filter(
          (num) => !existingEntryNumbers.includes(num),
        );

        if (missingEntryNumbers.length > 0) {
          throw new GraphQLError(
            `Entries not found: ${missingEntryNumbers.join(", ")}`,
            {
              extensions: { code: "NOT_FOUND" },
            },
          );
        }

        const latestEntryStatuses = newEntries.map(
          (entry) => entry.statuses[entry.statuses.length - 1]?.status,
        );

        const invalidEntries = newEntries.filter(
          (_, i) =>
            ![
              EntryStatus.PAYMENT_PENDING,
              EntryStatus.PAYMENT_PARTIALLY_PAID,
              EntryStatus.PAYMENT_VERIFIED,
            ].includes(latestEntryStatuses[i] as EntryStatus),
        );

        if (invalidEntries.length > 0) {
          throw new GraphQLError(
            `The following entries cannot receive payment due to their current status: [${invalidEntries
              .map((e) => e.entryNumber)
              .join(", ")}]`,
            {
              extensions: { code: "INVALID_OPERATION" },
            },
          );
        }

        const oldEntries = await Entry.find({
          _id: { $in: payment.entryList.map((e) => e.entry._id) },
        }).populate([
          {
            path: "event",
            populate: { path: "tournament" },
          },
        ]);

        originalEntriesInfo = oldEntries.map((entry) => ({
          entryNumber: entry.entryNumber,
          entryKey: entry.entryKey,
          fullReference: `${entry.entryNumber}_${entry.entryKey}`,
          player1Name: `${entry.player1Entry.firstName} ${entry.player1Entry.lastName}`,
          player2Name: entry.player2Entry
            ? `${entry.player2Entry.firstName} ${entry.player2Entry.lastName}`
            : null,
          eventName: entry.event.name,
          tournamentName: entry.event.tournament.name,
        }));

        originalEntriesDisplay = originalEntriesInfo
          .map((e) => e.entryNumber)
          .join(", ");

        newEntriesDisplay = newEntryNumbers.join(", ");

        try {
          const Log = logsModel;

          await Log.create({
            user: ctx.user._id,
            action: `Initiating payment transfer from entries: ${originalEntriesDisplay} to entries: ${newEntriesDisplay}`,
            metadata: {
              paymentId: payment._id,
              paymentReferenceNumber: payment.referenceNumber,
              payerName: payment.payerName,
              amount: payment.amount,
              fromEntries: originalEntriesInfo,
              toEntries: newEntryNumbers,
              transferInitiatedBy: {
                userId: ctx.user._id,
                email: ctx.user.email,
                name: ctx.user.name,
              },
              timestamp: new Date(),
              notes: `Payment transfer initiated: ${originalEntriesDisplay} → ${newEntriesDisplay}`,
            },
          });
        } catch (logError) {
          console.error(
            "Failed to create log entry for payment transfer initiation:",
            logError,
          );
        }

        const getEntryStatusFromTransferStatus = (
          transferStatus: TransferEntryStatus,
        ): EntryStatus => {
          switch (transferStatus) {
            case TransferEntryStatus.PAYMENT_PENDING:
              return EntryStatus.PAYMENT_PENDING;
            case TransferEntryStatus.PAYMENT_PARTIALLY_PAID:
              return EntryStatus.PAYMENT_PARTIALLY_PAID;
            case TransferEntryStatus.VERIFIED:
              return EntryStatus.VERIFIED;
            case TransferEntryStatus.REJECTED:
              return EntryStatus.REJECTED;
            case TransferEntryStatus.CANCELLED:
              return EntryStatus.CANCELLED;
            default:
              return EntryStatus.PAYMENT_PENDING;
          }
        };

        const oldEntriesNewStatus = args.input.oldEntriesStatus
          ? getEntryStatusFromTransferStatus(args.input.oldEntriesStatus)
          : EntryStatus.PAYMENT_PENDING;

        const allowedOldEntryStatuses = [
          TransferEntryStatus.PAYMENT_PENDING,
          TransferEntryStatus.PAYMENT_PARTIALLY_PAID,
          TransferEntryStatus.REJECTED,
          TransferEntryStatus.CANCELLED,
          TransferEntryStatus.VERIFIED,
        ];

        if (
          args.input.oldEntriesStatus &&
          !allowedOldEntryStatuses.includes(args.input.oldEntriesStatus)
        ) {
          throw new GraphQLError(
            `Invalid status for old entries. Allowed statuses: ${allowedOldEntryStatuses.join(", ")}`,
            {
              extensions: { code: "INVALID_OPERATION" },
            },
          );
        }

        const removedAmountsByEntry: Record<string, number> = {};

        const transferRemarksText =
          args.input.remarks && args.input.remarks.length > 0
            ? ` Remarks: ${args.input.remarks.map((r) => r.remark).join("; ")}`
            : "";

        await Promise.all(
          oldEntries.map(async (entry) => {
            const originalTransactionIndex = entry.transactions?.findIndex(
              (t) =>
                t.transactionId === payment._id.toString() &&
                t.transactionType === TransactionType.BALANCE_PAYMENT,
            );

            if (
              originalTransactionIndex !== undefined &&
              originalTransactionIndex !== -1
            ) {
              const originalTransaction =
                entry.transactions?.[originalTransactionIndex];

              if (!originalTransaction) return;

              const restoredPendingAmount =
                (originalTransaction?.pendingAmount ?? 0) +
                (originalTransaction?.amountChanged ?? 0);

              removedAmountsByEntry[entry.entryNumber] =
                originalTransaction.amountChanged || 0;

              if (entry.transactions) {
                entry.transactions.splice(originalTransactionIndex, 1);
              }

              if (entry.transactions && entry.transactions.length > 0) {
                const lastTransaction =
                  entry.transactions[entry.transactions.length - 1];
                if (lastTransaction) {
                  lastTransaction.pendingAmount = Math.max(
                    restoredPendingAmount,
                    0,
                  );
                }
              }

              const previousStatus =
                entry.statuses[entry.statuses.length - 1]?.status;

              entry.statuses.push({
                status: oldEntriesNewStatus,
                date: new Date(),
                by: ctx.user,
                reason: `Payment transferred to ${newEntriesDisplay} - The ₱${originalTransaction.amountChanged?.toFixed(2) || "0.00"} is removed. Entry status set to ${oldEntriesNewStatus}.`,
              });

              entry.statuses.push({
                status: oldEntriesNewStatus,
                date: new Date(Date.now() + 1),
                by: ctx.user,
                reason: `PAYMENT TRANSFERRED: ₱${originalTransaction.amountChanged?.toFixed(2) || "0.00"} was transferred from this entry to ${newEntriesDisplay}.${transferRemarksText}`,
              });

              await entry.save();

              try {
                const Log = logsModel;

                await Log.create({
                  user: ctx.user._id,
                  action: `Removed ₱${originalTransaction.amountChanged?.toFixed(2) || "0.00"} from entry ${entry.entryNumber} for transfer to ${newEntriesDisplay}`,
                  metadata: {
                    entryNumber: entry.entryNumber,
                    paymentReference: payment.referenceNumber,
                    paymentAmountRemoved: originalTransaction.amountChanged,
                    previousEntryStatus: previousStatus,
                    newEntryStatus: oldEntriesNewStatus,
                    restoredPendingAmount: restoredPendingAmount,
                    player1Name: `${entry.player1Entry.firstName} ${entry.player1Entry.lastName}`,
                    player2Name: entry.player2Entry
                      ? `${entry.player2Entry.firstName} ${entry.player2Entry.lastName}`
                      : null,
                    eventName: entry.event.name,
                    tournamentName: entry.event.tournament.name,
                    transferredToEntries: newEntryNumbers,
                    transferredBy: {
                      userId: ctx.user._id,
                      email: ctx.user.email,
                      name: ctx.user.name,
                    },
                    transferRemarks:
                      args.input.remarks?.map((r) => r.remark) || [],
                    notes: `Payment ₱${originalTransaction.amountChanged?.toFixed(2) || "0.00"} removed from ${entry.entryNumber} and transferred to: ${newEntriesDisplay}`,
                  },
                });
              } catch (logError) {
                console.error(
                  `Failed to create log entry for entry ${entry.entryNumber}:`,
                  logError,
                );
              }

              pubsub.publish("ENTRY_CHANGED", {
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
                    tournamentName: (entry.event as any).tournament?.name,
                    club: entry.club,
                    isInSoftware: entry.isInSoftware,
                    isEarlyBird: entry.isEarlyBird,
                    currentStatus: oldEntriesNewStatus,

                    hasOverpayment: false,
                    totalExcess: 0,

                    pendingAmount: restoredPendingAmount,

                    totalRefundAmount:
                      entry.transactions
                        ?.filter(
                          (t) =>
                            t.transactionType ===
                            TransactionType.REFUND_PAYMENT,
                        )
                        .reduce(
                          (sum, t) => sum + Math.abs(t.amountChanged),
                          0,
                        ) || 0,

                    hasRefunds:
                      entry.transactions?.some(
                        (t) =>
                          t.transactionType === TransactionType.REFUND_PAYMENT,
                      ) || false,

                    totalPaid:
                      entry.transactions
                        ?.filter(
                          (t) =>
                            t.transactionType ===
                              TransactionType.BALANCE_PAYMENT &&
                            t.amountChanged > 0,
                        )
                        .reduce((sum, t) => sum + (t.amountChanged || 0), 0) ||
                      0,

                    latestPaymentAmount: 0,
                  },
                },
              });
            }
          }),
        );

        // const entriesWithPending = newEntries.map((entry) => {
        //   const lastTransaction = entry.transactions?.[entry.transactions?.length - 1]
        //   const pendingAmount = lastTransaction?.pendingAmount ?? 0

        //   return {
        //     entry,
        //     pendingAmount,
        //     entryNumber: entry.entryNumber,
        //     entryKey: entry.entryKey,
        //   }
        // })

        // const totalPendingAmount = entriesWithPending.reduce(
        //   (sum, item) => sum + item.pendingAmount,
        //   0
        // )

        // const totalPaymentAmount = payment.amount
        // let remainingPayment = totalPaymentAmount

        // const sortedEntries = [...entriesWithPending].sort(
        //   (a, b) => b.pendingAmount - a.pendingAmount
        // )

        // const paymentDistribution: {
        //   entryId: Types.ObjectId
        //   entry: IEntry
        //   entryNumber: string
        //   entryKey: string
        //   amountPaid: number
        //   isFullyPaid: boolean
        //   newPendingAmount: number
        // }[] = []

        // for (const item of sortedEntries) {
        //   if (remainingPayment <= 0) break

        //   const amountForThisEntry = Math.min(remainingPayment, item.pendingAmount)
        //   const isFullyPaid = amountForThisEntry >= item.pendingAmount

        //   paymentDistribution.push({
        //     entryId: item.entry._id,
        //     entry: item.entry,
        //     entryNumber: item.entryNumber,
        //     entryKey: item.entryKey,
        //     amountPaid: amountForThisEntry,
        //     isFullyPaid,
        //     newPendingAmount: item.pendingAmount - amountForThisEntry,
        //   })

        //   remainingPayment -= amountForThisEntry
        // }

        // After getting entriesWithPending, update the payment distribution to handle overpayments
        const entriesWithPending = newEntries.map((entry) => {
          const lastTransaction =
            entry.transactions?.[entry.transactions?.length - 1];
          const pendingAmount = lastTransaction?.pendingAmount ?? 0;

          return {
            entry,
            pendingAmount,
            entryNumber: entry.entryNumber,
            entryKey: entry.entryKey,
          };
        });

        const totalPendingAmount = entriesWithPending.reduce(
          (sum, item) => sum + item.pendingAmount,
          0,
        );

        const totalPaymentAmount = payment.amount;
        let remainingPayment = totalPaymentAmount;

        const sortedEntries = [...entriesWithPending].sort(
          (a, b) => b.pendingAmount - a.pendingAmount,
        );

        const paymentDistribution: {
          entryId: Types.ObjectId;
          entry: IEntry;
          entryNumber: string;
          entryKey: string;
          amountPaid: number;
          isFullyPaid: boolean;
          newPendingAmount: number;
        }[] = [];

        for (const item of sortedEntries) {
          if (remainingPayment <= 0) break;

          const amountForThisEntry = Math.min(
            remainingPayment,
            item.pendingAmount,
          );
          const isFullyPaid = amountForThisEntry >= item.pendingAmount;

          const newPendingAmount = item.pendingAmount - amountForThisEntry;

          paymentDistribution.push({
            entryId: item.entry._id,
            entry: item.entry,
            entryNumber: item.entryNumber,
            entryKey: item.entryKey,
            amountPaid: amountForThisEntry,
            isFullyPaid,
            newPendingAmount: newPendingAmount,
          });

          remainingPayment -= amountForThisEntry;
        }

        const lastEntry = paymentDistribution[paymentDistribution.length - 1];
        if (lastEntry) {
          lastEntry.newPendingAmount -= remainingPayment;
          lastEntry.amountPaid += remainingPayment;
        }

        await Promise.all(
          paymentDistribution.map(async (dist) => {
            const thisEntry = dist.entry;

            const newStatus =
              dist.newPendingAmount <= 0
                ? EntryStatus.PAYMENT_PAID
                : EntryStatus.PAYMENT_PARTIALLY_PAID;

            const newTransaction = {
              transactionId: payment._id.toString(),
              transactionType: TransactionType.BALANCE_PAYMENT,
              pendingAmount: dist.newPendingAmount,
              amountChanged: dist.amountPaid,
              transactionDate: new Date(),
            };

            const previousStatus =
              thisEntry.statuses[thisEntry.statuses.length - 1]?.status;

            const updatedEntry = await Entry.findByIdAndUpdate(
              thisEntry._id,
              {
                $push: {
                  statuses: {
                    status: newStatus,
                    date: new Date(),
                    by: ctx.user,
                    reason: `Payment transferred - ₱${dist.amountPaid.toFixed(2)} originally from Entry ${originalEntriesDisplay}`,
                  },
                  transactions: newTransaction,
                },
              },
              {
                new: true,
                populate: {
                  path: "event",
                  populate: { path: "tournament" },
                },
              },
            );

            if (!updatedEntry) return;

            try {
              const Log = logsModel;

              let fromEntriesText = "";
              if (originalEntriesInfo.length === 1) {
                fromEntriesText = originalEntriesInfo[0]?.entryNumber || "";
              } else {
                const totalRemoved = Object.values(
                  removedAmountsByEntry,
                ).reduce((a, b) => a + b, 0);
                const percentage =
                  totalRemoved > 0 ? (dist.amountPaid / totalRemoved) * 100 : 0;
                fromEntriesText = `${originalEntriesDisplay} (${percentage.toFixed(1)}% of total)`;
              }

              await Log.create({
                user: ctx.user._id,
                action: `Transferred ₱${dist.amountPaid.toFixed(2)} from ${fromEntriesText} to entry ${updatedEntry.entryNumber}`,
                metadata: {
                  entryNumber: updatedEntry.entryNumber,
                  paymentReference: payment.referenceNumber,
                  paymentAmount: dist.amountPaid,
                  isFullyPaid: dist.isFullyPaid,
                  previousEntryStatus: previousStatus,
                  newEntryStatus: newStatus,
                  newPendingAmount: dist.newPendingAmount,
                  player1Name: `${updatedEntry.player1Entry.firstName} ${updatedEntry.player1Entry.lastName}`,
                  player2Name: updatedEntry.player2Entry
                    ? `${updatedEntry.player2Entry.firstName} ${updatedEntry.player2Entry.lastName}`
                    : null,
                  eventName: updatedEntry.event.name,
                  tournamentName: updatedEntry.event.tournament.name,
                  transferredFrom: {
                    entries: originalEntriesInfo.map((e) => e.entryNumber),
                    amounts: removedAmountsByEntry,
                    totalTransferred: payment.amount,
                  },
                  transferredTo: {
                    entryNumber: updatedEntry.entryNumber,
                    player1Name: `${updatedEntry.player1Entry.firstName} ${updatedEntry.player1Entry.lastName}`,
                    fullReference: `${updatedEntry.entryNumber}_${updatedEntry.entryKey}`,
                    amountReceived: dist.amountPaid,
                  },
                  transferredBy: {
                    userId: ctx.user._id,
                    email: ctx.user.email,
                    name: ctx.user.name,
                  },
                  notes: `₱${dist.amountPaid.toFixed(2)} transferred from ${fromEntriesText} to ${updatedEntry.entryNumber}`,
                },
              });
            } catch (logError) {
              console.error(
                `Failed to create log entry for new entry ${updatedEntry.entryNumber}:`,
                logError,
              );
            }

            const hasOverpayment = dist.newPendingAmount < 0;
            const totalExcess = hasOverpayment
              ? Math.abs(dist.newPendingAmount)
              : 0;

            pubsub.publish("ENTRY_CHANGED", {
              entryChanged: {
                type: "UPDATE",
                entry: {
                  _id: updatedEntry._id,
                  dateUpdated: new Date(),
                  entryNumber: updatedEntry.entryNumber,
                  entryKey: updatedEntry.entryKey,
                  playerList: {
                    player1Name:
                      updatedEntry.player1Entry.firstName +
                      " " +
                      updatedEntry.player1Entry.lastName,
                    player2Name: updatedEntry.player2Entry
                      ? updatedEntry.player2Entry.firstName +
                        " " +
                        updatedEntry.player2Entry.lastName
                      : null,
                  },
                  eventName: (updatedEntry.event as any).name,
                  tournamentName: (updatedEntry.event as any).tournament?.name,
                  club: updatedEntry.club,
                  isInSoftware: updatedEntry.isInSoftware,
                  isEarlyBird: updatedEntry.isEarlyBird,
                  currentStatus: newStatus,
                  hasOverpayment: hasOverpayment,
                  totalExcess: totalExcess,
                },
              },
            });
          }),
        );

        const updatedEntryList = args.input.entryList.map((entryListInput) => {
          const entryIdsInGroup = newEntries
            .filter((entry) => entryListInput.entry.includes(entry.entryNumber))
            .map((entry) => entry._id);

          const isGroupFullyPaid = paymentDistribution
            .filter((dist) => entryListInput.entry.includes(dist.entryNumber))
            .every((dist) => dist.isFullyPaid);

          return {
            entry: entryIdsInGroup,
            isFullyPaid: isGroupFullyPaid,
          };
        });

        const updatedPayment = await Payment.findByIdAndUpdate(
          payment._id,
          {
            entryList: updatedEntryList,
            $push: {
              statuses: {
                status: PaymentStatus.SENT,
                date: new Date(),
                by: ctx.user,
                reason: `Payment transferred from ${originalEntriesDisplay} to ${newEntriesDisplay}. Old entries set to ${oldEntriesNewStatus}.`,
              },
              ...(args.input.remarks &&
                args.input.remarks.length > 0 && {
                  remarks: args.input.remarks.map((remark) => ({
                    ...remark,
                    by: ctx.user,
                  })),
                }),
            },
          },
          { new: true },
        ).populate("entryList.entry");

        // const transferRemark = {
        //   remark: `🔄 TRANSFERRED: Payment of ₱${payment.amount.toFixed(2)} moved from ${originalEntriesDisplay} to ${newEntriesDisplay}. Original entries status set to ${oldEntriesNewStatus}.${args.input.remarks && args.input.remarks.length > 0 ? ` User remarks: ${args.input.remarks.map(r => r.remark).join('; ')}` : ''}`,
        //   date: new Date(),
        //   by: ctx.user._id
        // };

        // await Payment.findByIdAndUpdate(
        //   payment._id,
        //   {
        //     $push: {
        //       remarks: transferRemark
        //     }
        //   }
        // )

        if (!updatedPayment) {
          throw new GraphQLError("Failed to update payment", {
            extensions: { code: "INTERNAL_ERROR" },
          });
        }

        try {
          const Log = logsModel;

          const newEntriesInfo = newEntries.map((entry) => ({
            entryNumber: entry.entryNumber,
            player1Name: `${entry.player1Entry.firstName} ${entry.player1Entry.lastName}`,
            player2Name: entry.player2Entry
              ? `${entry.player2Entry.firstName} ${entry.player2Entry.lastName}`
              : null,
            eventName: entry.event.name,
            tournamentName: entry.event.tournament.name,
          }));

          const transferSummary = paymentDistribution.map((dist) => {
            const newEntry = newEntriesInfo.find(
              (e) => e.entryNumber === dist.entryNumber,
            );
            return {
              fromEntries: originalEntriesDisplay,
              toEntry: dist.entryNumber,
              amount: dist.amountPaid,
              isFullyPaid: dist.isFullyPaid,
              playerTransferredTo: newEntry?.player1Name || "Unknown",
            };
          });

          await Log.create({
            user: ctx.user._id,
            action: `Transferred payment ${payment.referenceNumber} (₱${payment.amount.toFixed(2)}) from ${originalEntriesDisplay} to ${newEntriesDisplay}`,
            metadata: {
              paymentId: payment._id,
              paymentReferenceNumber: payment.referenceNumber,
              payerName: payment.payerName,
              amount: payment.amount,
              fromEntries: originalEntriesInfo,
              toEntries: newEntriesInfo,
              transferSummary: transferSummary,
              oldEntriesNewStatus: oldEntriesNewStatus,
              paymentDistribution: paymentDistribution.map((dist) => ({
                entryNumber: dist.entryNumber,
                amountPaid: dist.amountPaid,
                isFullyPaid: dist.isFullyPaid,
                newPendingAmount: dist.newPendingAmount,
                percentageOfPayment:
                  ((dist.amountPaid / payment.amount) * 100).toFixed(1) + "%",
              })),
              transferredBy: {
                userId: ctx.user._id,
                email: ctx.user.email,
                name: ctx.user.name,
              },
              timestamp: new Date(),
              notes: `₱${payment.amount.toFixed(2)} transferred: ${originalEntriesDisplay} → ${newEntriesDisplay}`,
            },
          });
        } catch (logError) {
          console.error(
            "Failed to create log entry for successful payment transfer:",
            logError,
          );
        }

        pubsub.publish(SUB_TRIGGER, {
          paymentChanged: {
            type: "TRANSFER",
            payments: [
              {
                _id: updatedPayment._id,
                payerName: updatedPayment.payerName,
                referenceNumber: updatedPayment.referenceNumber,
                amount: updatedPayment.amount,
                method: updatedPayment.method,
                paymentDate: updatedPayment.paymentDate,
                currentStatus: PaymentStatus.SENT,
                entries: newEntries
                  .map((entry) => entry.entryNumber)
                  .join(", "),
              },
            ],
          },
        });

        return {
          ok: true,
          message: `₱${payment.amount.toFixed(2)} successfully transferred from ${originalEntriesDisplay} to ${newEntriesDisplay}. Original entries set to ${oldEntriesNewStatus}.`,
        };
      } catch (error) {
        try {
          const Log = logsModel;

          await Log.create({
            user: ctx.user?._id || null,
            action: `Payment transfer failed: ${originalEntriesDisplay || args.input._id} → ${newEntryNumbers?.join(", ") || "unknown entries"}`,
            metadata: {
              paymentId: args.input._id,
              error: error instanceof Error ? error.message : String(error),
              errorStack: error instanceof Error ? error.stack : undefined,
              timestamp: new Date(),
              attemptedTransfer: {
                from: originalEntriesDisplay || args.input._id,
                to: newEntryNumbers?.join(", ") || "unknown entries",
              },
              transferredBy: ctx.user
                ? {
                    userId: ctx.user._id,
                    email: ctx.user.email,
                    name: ctx.user.name,
                  }
                : null,
              notes: "Payment transfer process failed",
            },
          });
        } catch (logError) {
          console.error(
            "Failed to create error log entry for payment transfer:",
            logError,
          );
        }

        throw error;
      }
    }),

    // rejectPayment: compose(
    //   validateAuth({
    //     allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
    //   })
    // )(async (_: any, args: { _id: string; reason?: string }, ctx: IContext) => {
    //   try {
    //     const payment = await Payment.findById(args._id).populate(
    //       "entryList.entry"
    //     )
    //     if (!payment)
    //       throw new GraphQLError("Payment not found", {
    //         extensions: { code: "NOT_FOUND" },
    //       })

    //     const previousStatus = payment.statuses[payment.statuses.length - 1]?.status;
    //     const newStatus = args.reason == "DUPLICATE" ? PaymentStatus.DUPLICATE : PaymentStatus.REJECTED;

    //     // Log payment rejection
    //     try {
    //       const Log = logsModel;

    //       const entryNumbers = payment.entryList.map(e => e.entry.entryNumber).join(", ");
    //       const entryDetails = payment.entryList.map(e => ({
    //         entryNumber: e.entry.entryNumber,
    //         player1Name: `${e.entry.player1Entry.firstName} ${e.entry.player1Entry.lastName}`,
    //         player2Name: e.entry.player2Entry ? `${e.entry.player2Entry.firstName} ${e.entry.player2Entry.lastName}` : null
    //       }));

    //       await Log.create({
    //         user: ctx.user._id,
    //         action: `${args.reason == "DUPLICATE" ? "Marked as duplicate" : "Rejected"} payment ${payment.referenceNumber} for entries: ${entryNumbers}`,
    //         metadata: {
    //           paymentId: payment._id,
    //           paymentReferenceNumber: payment.referenceNumber,
    //           payerName: payment.payerName,
    //           amount: payment.amount,
    //           paymentMethod: payment.method,
    //           paymentDate: payment.paymentDate,
    //           previousStatus: previousStatus,
    //           newStatus: newStatus,
    //           rejectionReason: args.reason || "Payment details did not meet requirements",
    //           rejectedBy: {
    //             userId: ctx.user._id,
    //             email: ctx.user.email,
    //             name: ctx.user.name,
    //           },
    //           entries: entryDetails,
    //           totalEntries: payment.entryList.length,
    //           timestamp: new Date(),
    //           notes: `Payment ${args.reason == "DUPLICATE" ? "marked as duplicate" : "rejected"} by accounting/admin`
    //         }
    //       });

    //       console.log(`✓ Log created for payment ${args.reason == "DUPLICATE" ? "duplicate marking" : "rejection"} ${payment.referenceNumber} by ${ctx.user.email}`);
    //     } catch (logError) {
    //       console.error("Failed to create log entry for payment rejection:", logError);
    //     }

    //     payment.statuses.push({
    //       status: newStatus,
    //       date: new Date(),
    //       by: ctx.user,
    //       reason:
    //         args.reason ||
    //         `Payment details did not meet the requirements. | Payment Reference No.: ${payment.referenceNumber}`,
    //     })
    //     await payment.save()

    //     const entryIds = payment.entryList.map((e) => e.entry._id)
    //     const existingEntries = await Entry.find({
    //       _id: { $in: entryIds },
    //     }).populate([
    //       {
    //         path: "event",
    //         populate: { path: "tournament" },
    //       },
    //     ])

    //     pubsub.publish(SUB_TRIGGER, {
    //       paymentChanged: {
    //         type: "UPDATE",
    //         payment: {
    //           _id: payment._id,
    //           payerName: payment.payerName,
    //           referenceNumber: payment.referenceNumber,
    //           amount: payment.amount,
    //           method: payment.method,
    //           paymentDate: payment.paymentDate,
    //           currentStatus: newStatus,
    //           entries: existingEntries
    //             .map((entry) => entry.entryNumber)
    //             .join(", "),
    //         },
    //       },
    //     })

    //     const tournament = existingEntries[0]?.event?.tournament
    //     const allPlayersEmails = existingEntries
    //       .flatMap((entry) => [
    //         entry.player1Entry.email,
    //         entry.player2Entry?.email,
    //       ])
    //       .filter(
    //         (email, index, self) => email && self.indexOf(email) === index
    //       )

    //     await transporter.sendMail({
    //       from: `"${tournament?.name}" <${process.env.SMTP_USER}>`,
    //       to: allPlayersEmails.filter(Boolean).join(", "),
    //       replyTo: [process.env.REPLY_TO, "badmintonchallenge@c-one.ph"].filter(Boolean).join(", "), cc: process.env.CC,
    //       subject: `${tournament?.name} | Payment Rejected`,
    //       html: await render(
    //         createElement(PaymentRejectedEmail, {
    //           payment,
    //           entries: existingEntries,
    //           tournament: tournament as ITournament,
    //         })
    //       ),
    //     })

    //     await Promise.all(
    //       payment.entryList.map(async (e) => {
    //         const entry = await Entry.findById(e.entry._id).populate({
    //           path: "event",
    //           populate: { path: "tournament" },
    //         })
    //         if (!entry) return

    //         // Find the payment transaction
    //         const paymentTransactionIndex = entry.transactions?.findIndex(
    //           t => t.transactionId === payment._id.toString() &&
    //             t.transactionType === TransactionType.BALANCE_PAYMENT
    //         )

    //         if (paymentTransactionIndex === undefined || paymentTransactionIndex === -1) return;

    //         const paymentTransaction = entry.transactions?.[paymentTransactionIndex];
    //         if (!paymentTransaction) return;

    //         const amountPaid = paymentTransaction.amountChanged || 0;
    //         const currentPendingAmount = paymentTransaction.pendingAmount || 0;

    //         // Find the status before PAYMENT_PAID to revert to
    //         const paidStatusIndex = entry.statuses.findIndex(
    //           s => s.status === "PAYMENT_PAID"
    //         )

    //         // Get the status before PAYMENT_PAID
    //         const statusBeforePaid = paidStatusIndex > 0
    //           ? entry.statuses[paidStatusIndex - 1]?.status
    //           : EntryStatus.PAYMENT_PENDING

    //         // Calculate the restored pending amount (what the pending amount was before this payment)
    //         const restoredPendingAmount = currentPendingAmount + amountPaid;

    //         // Create timestamps with slight delay to ensure order
    //         const rejectTimestamp = new Date();
    //         const balanceTimestamp = new Date(rejectTimestamp.getTime() + 1000); // Add 1 second later

    //         // Update the existing BALANCE_PAYMENT transaction to show it was rejected
    //         // We'll set its pendingAmount to the restored value and amountChanged to 0
    //         if (entry.transactions && entry.transactions[paymentTransactionIndex]) {
    //           entry.transactions[paymentTransactionIndex].pendingAmount = restoredPendingAmount;
    //           entry.transactions[paymentTransactionIndex].amountChanged = 0;
    //           entry.markModified('transactions');
    //         }

    //         // Add REFUND_PAYMENT transaction to track that money needs to be returned
    //         await Entry.findByIdAndUpdate(
    //           entry._id,
    //           {
    //             $push: {
    //               transactions: {
    //                 transactionId: payment._id.toString(),
    //                 transactionType: TransactionType.REFUND_PAYMENT,
    //                 pendingAmount: restoredPendingAmount,
    //                 amountChanged: -amountPaid, // Negative because it's money going out
    //                 transactionDate: rejectTimestamp,
    //               }
    //             }
    //           }
    //         );

    //         // Add statuses
    //         const statusUpdates = [
    //           {
    //             status: EntryStatus.PAYMENT_REJECTED,
    //             date: rejectTimestamp,
    //             by: ctx.user,
    //             reason: `Payment of ₱${amountPaid.toFixed(2)} rejected - Ref: ${payment.referenceNumber}`,
    //           },
    //           {
    //             status: statusBeforePaid || EntryStatus.PAYMENT_PENDING,
    //             date: balanceTimestamp,
    //             by: ctx.user,
    //             reason: `Payment rejected - reverted to ${statusBeforePaid || 'PAYMENT_PENDING'}. Payment Ref: ${payment.referenceNumber}`,
    //           }
    //         ];

    //         // If there was an overpayment (negative pending amount), we need to handle it
    //         if (currentPendingAmount < 0) {
    //           // This means the payment created an overpayment/excess
    //           // We need to add a BALANCE_PAYMENT transaction to zero it out
    //           await Entry.findByIdAndUpdate(
    //             entry._id,
    //             {
    //               $push: {
    //                 transactions: {
    //                   transactionId: payment._id.toString(),
    //                   transactionType: TransactionType.BALANCE_PAYMENT,
    //                   pendingAmount: 0,
    //                   amountChanged: Math.abs(currentPendingAmount), // Remove the excess
    //                   transactionDate: balanceTimestamp,
    //                 }
    //               }
    //             }
    //           );

    //           statusUpdates.push({
    //             status: statusBeforePaid || EntryStatus.PAYMENT_PENDING,
    //             date: new Date(balanceTimestamp.getTime() + 1000),
    //             by: ctx.user,
    //             reason: `Overpayment of ₱${Math.abs(currentPendingAmount).toFixed(2)} removed due to payment rejection.`,
    //           });
    //         }

    //         // Add all statuses
    //         await Entry.findByIdAndUpdate(
    //           entry._id,
    //           {
    //             $push: {
    //               statuses: { $each: statusUpdates }
    //             }
    //           }
    //         );

    //         // Fetch the updated entry for publishing
    //         const updatedEntry = await Entry.findById(entry._id).populate({
    //           path: "event",
    //           populate: { path: "tournament" },
    //         });

    //         if (!updatedEntry) return;

    //         // Log entry status change
    //         try {
    //           const Log = logsModel;
    //           const player1Name = `${entry.player1Entry.firstName} ${entry.player1Entry.lastName}`;
    //           const player2Name = entry.player2Entry
    //             ? `${entry.player2Entry.firstName} ${entry.player2Entry.lastName}`
    //             : null;

    //           await Log.create({
    //             user: ctx.user._id,
    //             action: `Updated entry ${entry.entryNumber} status due to payment rejection - refund of ₱${amountPaid.toFixed(2)} required`,
    //             metadata: {
    //               entryNumber: entry.entryNumber,
    //               paymentReference: payment.referenceNumber,
    //               paymentAmount: amountPaid,
    //               paymentStatus: newStatus,
    //               entryPreviousStatus: statusBeforePaid,
    //               entryNewStatus: EntryStatus.PAYMENT_REJECTED,
    //               entryRevertedStatus: statusBeforePaid || EntryStatus.PAYMENT_PENDING,
    //               refundAmount: amountPaid,
    //               player1Name: player1Name,
    //               player2Name: player2Name,
    //               eventName: entry.event.name,
    //               tournamentName: entry.event.tournament.name,
    //               isFullyPaidEntry: e.isFullyPaid,
    //               rejectedBy: {
    //                 userId: ctx.user._id,
    //                 email: ctx.user.email,
    //                 name: ctx.user.name,
    //               },
    //               notes: `Payment rejected - refund of ₱${amountPaid.toFixed(2)} required. Reverted to ${statusBeforePaid || 'PAYMENT_PENDING'}`
    //             }
    //           });
    //         } catch (logError) {
    //           console.error(`Failed to create log entry for entry ${entry.entryNumber}:`, logError);
    //         }

    //         // Calculate financial fields for publishing
    //         const lastTransaction = updatedEntry.transactions?.[updatedEntry.transactions.length - 1];
    //         const finalPendingAmount = lastTransaction?.pendingAmount ?? 0;
    //         const hasOverpayment = finalPendingAmount < 0;
    //         const totalExcess = hasOverpayment ? Math.abs(finalPendingAmount) : 0;

    //         const totalPaid = updatedEntry.transactions
    //           ?.filter(t => t.transactionType === TransactionType.BALANCE_PAYMENT && t.amountChanged > 0)
    //           .reduce((sum, t) => sum + (t.amountChanged || 0), 0) || 0;

    //         const totalRefundAmount = updatedEntry.transactions
    //           ?.filter(t => t.transactionType === TransactionType.REFUND_PAYMENT)
    //           .reduce((sum, t) => sum + Math.abs(t.amountChanged), 0) || 0;

    //         const hasRefunds = totalRefundAmount > 0;

    //         // Determine current status
    //         const currentStatus = updatedEntry.statuses[updatedEntry.statuses.length - 1]?.status || "PENDING";

    //         pubsub.publish("ENTRY_CHANGED", {
    //           entryChanged: {
    //             type: "REJECT",
    //             entry: {
    //               _id: updatedEntry._id,
    //               dateUpdated: new Date(),
    //               entryNumber: updatedEntry.entryNumber,
    //               entryKey: updatedEntry.entryKey,
    //               playerList: {
    //                 player1Name:
    //                   updatedEntry.player1Entry.firstName +
    //                   " " +
    //                   updatedEntry.player1Entry.lastName,
    //                 player2Name: updatedEntry.player2Entry
    //                   ? updatedEntry.player2Entry.firstName +
    //                   " " +
    //                   updatedEntry.player2Entry.lastName
    //                   : null,
    //               },
    //               eventName: updatedEntry.event.name,
    //               tournamentName: updatedEntry.event.tournament.name,
    //               club: updatedEntry.club,
    //               isInSoftware: updatedEntry.isInSoftware,
    //               isEarlyBird: updatedEntry.isEarlyBird,
    //               currentStatus: currentStatus,
    //               hasOverpayment: hasOverpayment,
    //               totalExcess: totalExcess,
    //               pendingAmount: finalPendingAmount,
    //               latestPaymentAmount: amountPaid,
    //               totalRefundAmount: totalRefundAmount,
    //               hasRefunds: hasRefunds,
    //               totalPaid: totalPaid,
    //             },
    //           },
    //         });
    //       })
    //     );

    //     return {
    //       ok: true,
    //       message: `Payment ${args.reason == "DUPLICATE" ? "marked as duplicate" : "rejected"} successfully. ${args.reason !== "DUPLICATE" ? "Refund transaction created." : ""}`,
    //     };
    //   } catch (error) {
    //     // Log rejection error
    //     try {
    //       const Log = logsModel;

    //       await Log.create({
    //         user: ctx.user?._id || null,
    //         action: `Payment ${args.reason == "DUPLICATE" ? "duplicate marking" : "rejection"} failed for payment ID: ${args._id}`,
    //         metadata: {
    //           paymentId: args._id,
    //           error: error instanceof Error ? error.message : String(error),
    //           errorStack: error instanceof Error ? error.stack : undefined,
    //           timestamp: new Date(),
    //           rejectedBy: ctx.user ? {
    //             userId: ctx.user._id,
    //             email: ctx.user.email,
    //             name: ctx.user.name,
    //           } : null,
    //           notes: `Payment ${args.reason == "DUPLICATE" ? "duplicate marking" : "rejection"} process failed`
    //         }
    //       });
    //     } catch (logError) {
    //       console.error("Failed to create error log entry for payment rejection:", logError);
    //     }

    //     throw error;
    //   }
    // }),

    rejectPayment: compose(
      validateAuth({
        allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
      }),
    )(
      async (
        _: any,
        args: {
          _id: string;
          reason?: string;
          refundAmount?: number;
        },
        ctx: IContext,
      ) => {
        try {
          const payment = await Payment.findById(args._id).populate(
            "entryList.entry",
          );
          if (!payment)
            throw new GraphQLError("Payment not found", {
              extensions: { code: "NOT_FOUND" },
            });

          const previousStatus =
            payment.statuses[payment.statuses.length - 1]?.status;
          const newStatus =
            args.reason == "DUPLICATE"
              ? PaymentStatus.DUPLICATE
              : PaymentStatus.REJECTED;

          // Determine if this is a partial refund
          const isPartialRefund =
            args.refundAmount && args.refundAmount < payment.amount;
          const refundAmount = args.refundAmount || payment.amount;
          const keptAmount = isPartialRefund
            ? payment.amount - refundAmount
            : 0;

          // Log payment rejection
          try {
            const Log = logsModel;
            const entryNumbers = payment.entryList
              .map((e) => e.entry.entryNumber)
              .join(", ");

            await Log.create({
              user: ctx.user._id,
              action: isPartialRefund
                ? `Partial refund of ₱${refundAmount.toFixed(2)} processed for payment ${payment.referenceNumber} (kept ₱${keptAmount.toFixed(2)})`
                : `${args.reason == "DUPLICATE" ? "Marked as duplicate" : "Rejected"} payment ${payment.referenceNumber}`,
              metadata: {
                paymentId: payment._id,
                paymentReferenceNumber: payment.referenceNumber,
                payerName: payment.payerName,
                originalAmount: payment.amount,
                refundAmount: refundAmount,
                keptAmount: keptAmount,
                isPartialRefund: isPartialRefund,
              },
            });
          } catch (logError) {
            console.error("Failed to create log entry:", logError);
          }

          payment.statuses.push({
            status: newStatus,
            date: new Date(),
            by: ctx.user,
            reason: isPartialRefund
              ? `Partial refund of ₱${refundAmount.toFixed(2)} processed. ₱${keptAmount.toFixed(2)} kept as valid payment. | Payment Ref: ${payment.referenceNumber}`
              : args.reason ||
                `Payment rejected. | Payment Ref: ${payment.referenceNumber}`,
          });
          await payment.save();

          const entryIds = payment.entryList.map((e) => e.entry._id);
          const existingEntries = await Entry.find({
            _id: { $in: entryIds },
          }).populate([
            {
              path: "event",
              populate: { path: "tournament" },
            },
          ]);

          pubsub.publish(SUB_TRIGGER, {
            paymentChanged: {
              type: "UPDATE",
              payment: {
                _id: payment._id,
                payerName: payment.payerName,
                referenceNumber: payment.referenceNumber,
                amount: payment.amount,
                method: payment.method,
                paymentDate: payment.paymentDate,
                currentStatus: newStatus,
                entries: existingEntries
                  .map((entry) => entry.entryNumber)
                  .join(", "),
              },
            },
          });

          await Promise.all(
            payment.entryList.map(async (e) => {
              const entry = await Entry.findById(e.entry._id).populate({
                path: "event",
                populate: { path: "tournament" },
              });
              if (!entry) return;

              // Find the payment transaction
              const paymentTransactionIndex = entry.transactions?.findIndex(
                (t) =>
                  t.transactionId === payment._id.toString() &&
                  t.transactionType === TransactionType.BALANCE_PAYMENT,
              );

              if (
                paymentTransactionIndex === undefined ||
                paymentTransactionIndex === -1
              )
                return;

              const paymentTransaction =
                entry.transactions?.[paymentTransactionIndex];
              if (!paymentTransaction) return;

              const originalAmountPaid = paymentTransaction.amountChanged || 0;
              const currentPendingAmount =
                paymentTransaction.pendingAmount || 0;

              // Calculate proportional amounts based on total payment distribution
              const refundRatio = refundAmount / payment.amount;
              const entryRefundAmount = originalAmountPaid * refundRatio;
              const entryKeptAmount = originalAmountPaid - entryRefundAmount;

              // ============= FIXED: Calculate correct pending amount =============
              // Get the entry fee (initial pending amount from the first transaction)
              const initialFeeTransaction = entry.transactions?.find(
                (t) => t.transactionType === TransactionType.INITIAL_FEE,
              );
              const entryFee = initialFeeTransaction?.pendingAmount || 0;

              // Calculate total verified payments (excluding this rejected one)
              const allPayments = await Payment.find({
                "entryList.entry": entry._id,
                _id: { $ne: payment._id }, // Exclude current payment
              });

              // Calculate total from all non-rejected payments (SENT, VERIFIED, etc.)
              const totalValidPayments = allPayments
                .filter((p) => {
                  const latestStatus =
                    p.statuses[p.statuses.length - 1]?.status;
                  // Include all payments that are not REJECTED
                  return latestStatus !== PaymentStatus.REJECTED;
                })
                .reduce((sum, p) => sum + p.amount, 0);

              // New pending amount = Entry fee - total valid payments
              const newPendingAmount = Math.max(
                0,
                entryFee - totalValidPayments,
              );
              // ================================================================

              // Find the status before PAYMENT_PAID to revert to
              const paidStatusIndex = entry.statuses.findIndex(
                (s) => s.status === "PAYMENT_PAID",
              );

              // Get the status before PAYMENT_PAID
              const statusBeforePaid =
                paidStatusIndex > 0
                  ? entry.statuses[paidStatusIndex - 1]?.status
                  : EntryStatus.PAYMENT_PENDING;

              // Create timestamps with slight delay to ensure order
              const rejectTimestamp = new Date();
              const balanceTimestamp = new Date(
                rejectTimestamp.getTime() + 1000,
              );

              // ============= FIXED: Update the existing transaction =============
              // Remove the BALANCE_PAYMENT transaction entirely since it's rejected
              if (
                entry.transactions &&
                entry.transactions[paymentTransactionIndex]
              ) {
                // Remove the transaction from the array
                entry.transactions.splice(paymentTransactionIndex, 1);
                entry.markModified("transactions");
              }
              // ================================================================

              // Add REFUND_PAYMENT transaction for the refunded portion
              await Entry.findByIdAndUpdate(entry._id, {
                $push: {
                  transactions: {
                    transactionId: payment._id.toString(),
                    transactionType: TransactionType.REFUND_PAYMENT,
                    pendingAmount: newPendingAmount,
                    amountChanged: -entryRefundAmount, // Negative for refund
                    transactionDate: rejectTimestamp,
                  },
                },
              });

              // Determine the new status based on the updated pending amount
              let newEntryStatus: EntryStatus;
              // april 8, 2026
              // if (newPendingAmount <= 0) {
              //   newEntryStatus = EntryStatus.PAYMENT_PAID;
              // } else {
              //   newEntryStatus = EntryStatus.PAYMENT_PARTIALLY_PAID;
              // }
              if (newPendingAmount <= 0) {
                // Fully paid
                newEntryStatus = EntryStatus.PAYMENT_PAID;
              } else if (totalValidPayments > 0) {
                // Has some payments but not fully paid
                newEntryStatus = EntryStatus.PAYMENT_PARTIALLY_PAID;
              } else {
                // No valid payments at all
                newEntryStatus = EntryStatus.PAYMENT_PENDING;
              }

              const statusUpdates = [
                {
                  status: EntryStatus.PAYMENT_REJECTED,
                  date: rejectTimestamp,
                  by: ctx.user,
                  reason: isPartialRefund
                    ? `Partial refund of ₱${entryRefundAmount.toFixed(2)} processed. ₱${entryKeptAmount.toFixed(2)} kept as valid payment. Ref: ${payment.referenceNumber}`
                    : `Payment of ₱${originalAmountPaid.toFixed(2)} rejected - Ref: ${payment.referenceNumber}`,
                },
                {
                  status: newEntryStatus,
                  date: balanceTimestamp,
                  by: ctx.user,
                  reason: isPartialRefund
                    ? `Partial refund processed - new pending amount: ₱${newPendingAmount.toFixed(2)} (based on verified payments)`
                    : `Payment rejected - new pending amount: ₱${newPendingAmount.toFixed(2)} (based on verified payments)`,
                },
              ];

              // Add all statuses
              await Entry.findByIdAndUpdate(entry._id, {
                $push: {
                  statuses: { $each: statusUpdates },
                },
              });

              // Fetch the updated entry for publishing
              const updatedEntry = await Entry.findById(entry._id).populate({
                path: "event",
                populate: { path: "tournament" },
              });

              if (!updatedEntry) return;

              // Calculate financial fields for publishing
              const lastTransaction =
                updatedEntry.transactions?.[
                  updatedEntry.transactions.length - 1
                ];
              const finalPendingAmount = lastTransaction?.pendingAmount ?? 0;
              const hasOverpayment = finalPendingAmount < 0;
              const totalExcess = hasOverpayment
                ? Math.abs(finalPendingAmount)
                : 0;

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
              const currentStatus =
                updatedEntry.statuses[updatedEntry.statuses.length - 1]
                  ?.status || "PENDING";

              pubsub.publish("ENTRY_CHANGED", {
                entryChanged: {
                  type:
                    newEntryStatus === EntryStatus.PAYMENT_PAID
                      ? "PAID"
                      : "PARTIALLY_PAID",
                  entry: {
                    _id: updatedEntry._id,
                    dateUpdated: new Date(),
                    entryNumber: updatedEntry.entryNumber,
                    entryKey: updatedEntry.entryKey,
                    playerList: {
                      player1Name:
                        updatedEntry.player1Entry.firstName +
                        " " +
                        updatedEntry.player1Entry.lastName,
                      player2Name: updatedEntry.player2Entry
                        ? updatedEntry.player2Entry.firstName +
                          " " +
                          updatedEntry.player2Entry.lastName
                        : null,
                    },
                    eventName: updatedEntry.event.name,
                    tournamentName: updatedEntry.event.tournament.name,
                    club: updatedEntry.club,
                    isInSoftware: updatedEntry.isInSoftware,
                    isEarlyBird: updatedEntry.isEarlyBird,
                    currentStatus: currentStatus,
                    hasOverpayment: hasOverpayment,
                    totalExcess: totalExcess,
                    pendingAmount: finalPendingAmount,
                    latestPaymentAmount: entryKeptAmount,
                    totalRefundAmount: totalRefundAmount,
                    hasRefunds: hasRefunds,
                    totalPaid: totalPaid,
                  },
                },
              });
            }),
          );

          return {
            ok: true,
            message: isPartialRefund
              ? `Partial refund of ₱${refundAmount.toFixed(2)} processed successfully. ₱${keptAmount.toFixed(2)} kept as valid payment.`
              : `Payment ${args.reason == "DUPLICATE" ? "marked as duplicate" : "rejected"} successfully.`,
          };
        } catch (error) {
          try {
            const Log = logsModel;
            await Log.create({
              user: ctx.user?._id || null,
              action: `Payment ${args.reason == "DUPLICATE" ? "duplicate marking" : "rejection"} failed for payment ID: ${args._id}`,
              metadata: {
                paymentId: args._id,
                error: error instanceof Error ? error.message : String(error),
                timestamp: new Date(),
              },
            });
          } catch (logError) {
            console.error("Failed to create error log entry:", logError);
          }
          throw error;
        }
      },
    ),

    verifyPaymentEntry: compose(
      validateAuth({
        allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
      }),
    )(async (_: any, args: { _id: string; entryId: string }, ctx: IContext) => {
      try {
        if (!ctx.user) {
          throw new GraphQLError("Unauthorized", {
            extensions: { code: "UNAUTHORIZED" },
          });
        }

        // Find the payment with populated entries
        const payment = await Payment.findById(args._id).populate(
          "entryList.entry",
        );
        if (!payment) {
          throw new GraphQLError("Payment not found", {
            extensions: { code: "NOT_FOUND" },
          });
        }

        // Find the specific entry in the payment
        const entryItem = payment.entryList.find(
          (item: any) => item.entry._id.toString() === args.entryId,
        );

        if (!entryItem) {
          throw new GraphQLError("Entry not found in this payment", {
            extensions: { code: "NOT_FOUND" },
          });
        }

        // Get the full entry with populated data
        const entry = await Entry.findById(args.entryId).populate([
          { path: "event", populate: { path: "tournament" } },
          { path: "player1Entry" },
          { path: "player2Entry" },
        ]);

        if (!entry) {
          throw new GraphQLError("Entry not found", {
            extensions: { code: "NOT_FOUND" },
          });
        }

        // Find the payment transaction for this specific entry
        const paymentTransaction = entry.transactions?.find(
          (t: any) =>
            t.transactionId === payment._id.toString() &&
            t.transactionType === TransactionType.BALANCE_PAYMENT,
        );

        if (!paymentTransaction) {
          throw new GraphQLError(
            "No payment transaction found for this entry",
            {
              extensions: { code: "NOT_FOUND" },
            },
          );
        }

        const amountPaid = paymentTransaction
          ? paymentTransaction.amountChanged || 0
          : 0;

        // Calculate total verified payments for this entry
        const allPaymentsForEntry = await Payment.find({
          "entryList.entry": entry._id,
        });

        let totalVerifiedAmount = 0;
        let verifiedPaymentCount = 0;

        for (const p of allPaymentsForEntry) {
          const latestStatus = p.statuses[p.statuses.length - 1]?.status;
          if (latestStatus === PaymentStatus.VERIFIED) {
            const transaction = entry.transactions?.find(
              (t: any) =>
                t.transactionId === p._id.toString() &&
                t.transactionType === TransactionType.BALANCE_PAYMENT,
            );
            if (transaction) {
              totalVerifiedAmount += transaction.amountChanged || 0;
              verifiedPaymentCount++;
            }
          }
        }

        // Add current payment if not already counted
        const isPaymentAlreadyVerified = payment.statuses.some(
          (s: any) => s.status === PaymentStatus.VERIFIED,
        );

        if (!isPaymentAlreadyVerified) {
          totalVerifiedAmount += amountPaid;
          verifiedPaymentCount++;
        }

        // Get entry fee
        const initialFeeTransaction = entry.transactions?.find(
          (t: any) => t.transactionType === TransactionType.INITIAL_FEE,
        );
        const entryFee = initialFeeTransaction?.pendingAmount || 0;
        const isEntryFullyPaid = totalVerifiedAmount >= entryFee;
        const remainingBalance = Math.max(0, entryFee - totalVerifiedAmount);

        // Check if this entry already has a verification status
        const hasVerifiedStatus = entry.statuses.some(
          (s: any) =>
            s.status === EntryStatus.VERIFIED ||
            s.status === EntryStatus.PAYMENT_VERIFIED,
        );

        let reasonMessage = "";
        if (isEntryFullyPaid) {
          if (verifiedPaymentCount > 1) {
            reasonMessage =
              `Entry fully paid after ${verifiedPaymentCount} verified payments. ` +
              `This payment of ₱${amountPaid.toFixed(2)} (Ref: ${payment.referenceNumber}) ` +
              `completed the payment. Total paid: ₱${totalVerifiedAmount.toFixed(2)}.`;
          } else {
            reasonMessage =
              `Payment verified and entry fully paid. ` +
              `Amount: ₱${amountPaid.toFixed(2)} (Ref: ${payment.referenceNumber})`;
          }
        } else {
          if (verifiedPaymentCount > 1) {
            reasonMessage =
              `Payment of ₱${amountPaid.toFixed(2)} (Ref: ${payment.referenceNumber}) verified. ` +
              `Entry still has remaining balance of ₱${remainingBalance.toFixed(2)}. ` +
              `Total paid so far: ₱${totalVerifiedAmount.toFixed(2)} out of ₱${entryFee.toFixed(2)}.`;
          } else {
            reasonMessage =
              `Payment of ₱${amountPaid.toFixed(2)} (Ref: ${payment.referenceNumber}) verified. ` +
              `Entry still has remaining balance of ₱${remainingBalance.toFixed(2)}.`;
          }
        }

        // Add verification status to the entry if not already present
        if (!hasVerifiedStatus) {
          entry.statuses.push({
            status: isEntryFullyPaid
              ? EntryStatus.VERIFIED
              : EntryStatus.PAYMENT_VERIFIED,
            date: new Date(),
            by: ctx.user,
            reason: reasonMessage,
          });
        }

        await entry.save();

        // Update the payment's entryList to mark this entry as fully paid if applicable
        if (isEntryFullyPaid) {
          const paymentEntryIndex = payment.entryList.findIndex(
            (item: any) => item.entry._id.toString() === args.entryId,
          );
          if (
            paymentEntryIndex !== -1 &&
            payment.entryList[paymentEntryIndex] &&
            !payment.entryList[paymentEntryIndex].isFullyPaid
          ) {
            payment.entryList[paymentEntryIndex].isFullyPaid = true;
            await payment.save();
          }
        }

        // Check if ALL entries in this payment are now fully paid
        const allEntriesFullyPaid = payment.entryList.every((item: any) => {
          if (item.entry._id.toString() === args.entryId) {
            return isEntryFullyPaid;
          }
          return item.isFullyPaid;
        });

        // If all entries are fully paid, mark the payment as VERIFIED
        if (allEntriesFullyPaid && !isPaymentAlreadyVerified) {
          payment.statuses.push({
            status: PaymentStatus.VERIFIED,
            date: new Date(),
            by: ctx.user,
            reason: `All entries fully paid and verified - Payment Ref: ${payment.referenceNumber}`,
          });
          await payment.save();
        }

        // Log the verification
        try {
          const Log = logsModel;
          await Log.create({
            user: ctx.user._id,
            action: `Verified entry ${entry.entryNumber} payment of ₱${amountPaid.toFixed(2)} (Payment Ref: ${payment.referenceNumber})`,
            metadata: {
              paymentId: payment._id,
              paymentReference: payment.referenceNumber,
              entryId: entry._id,
              entryNumber: entry.entryNumber,
              amountPaid: amountPaid,
              isEntryFullyPaid: isEntryFullyPaid,
              totalVerifiedAmount: totalVerifiedAmount,
              entryFee: entryFee,
              remainingBalance: remainingBalance,
              verifiedBy: {
                userId: ctx.user._id,
                email: ctx.user.email,
                name: ctx.user.name,
              },
            },
          });
        } catch (logError) {
          console.error(
            "Failed to create log for entry verification:",
            logError,
          );
        }

        // Publish updates
        const enrichedPayment = await enrichPaymentForSubscription(payment, []);
        pubsub.publish(SUB_TRIGGER, {
          paymentChanged: {
            type: "UPDATE",
            payment: enrichedPayment,
          },
        });

        // Get fresh entry data for publishing
        const freshEntry = await Entry.findById(entry._id)
          .populate({ path: "event", populate: { path: "tournament" } })
          .populate("player1Entry")
          .populate("player2Entry");

        if (freshEntry) {
          pubsub.publish("ENTRY_CHANGED", {
            entryChanged: {
              type: isEntryFullyPaid ? "VERIFIED" : "PARTIALLY_PAID",
              entry: {
                _id: freshEntry._id,
                dateUpdated: new Date(),
                entryNumber: freshEntry.entryNumber,
                entryKey: freshEntry.entryKey,
                playerList: {
                  player1Name: `${freshEntry.player1Entry.firstName} ${freshEntry.player1Entry.lastName}`,
                  player2Name: freshEntry.player2Entry
                    ? `${freshEntry.player2Entry.firstName} ${freshEntry.player2Entry.lastName}`
                    : null,
                },
                eventName: freshEntry.event?.name || "",
                tournamentName: freshEntry.event?.tournament?.name || "",
                club: freshEntry.club,
                isInSoftware: freshEntry.isInSoftware,
                isEarlyBird: freshEntry.isEarlyBird,
                currentStatus: isEntryFullyPaid
                  ? EntryStatus.VERIFIED
                  : EntryStatus.PAYMENT_VERIFIED,
                pendingAmount: remainingBalance,
                totalPaid: totalVerifiedAmount,
                totalRefundAmount:
                  entry.transactions
                    ?.filter(
                      (t: any) =>
                        t.transactionType === TransactionType.REFUND_PAYMENT,
                    )
                    .reduce(
                      (sum: number, t: any) => sum + Math.abs(t.amountChanged),
                      0,
                    ) || 0,
                hasRefunds:
                  entry.transactions?.some(
                    (t: any) =>
                      t.transactionType === TransactionType.REFUND_PAYMENT,
                  ) || false,
                hasOverpayment: totalVerifiedAmount > entryFee,
                totalExcess:
                  totalVerifiedAmount > entryFee
                    ? totalVerifiedAmount - entryFee
                    : 0,
                latestPaymentAmount: amountPaid,
              },
            },
          });
        }

        return {
          ok: true,
          message: `Entry ${entry.entryNumber} payment verified successfully.`,
        };
      } catch (error) {
        console.error("Error verifying payment entry:", error);

        // Log error
        try {
          const Log = logsModel;
          await Log.create({
            user: ctx.user?._id || null,
            action: `Failed to verify payment entry`,
            metadata: {
              paymentId: args._id,
              entryId: args.entryId,
              error: error instanceof Error ? error.message : String(error),
            },
          });
        } catch (logError) {
          console.error("Failed to create error log:", logError);
        }

        throw error;
      }
    }),

    rejectPaymentEntry: compose(
      validateAuth({
        allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
      }),
    )(
      async (
        _: any,
        args: { _id: string; entryId: string; reason?: string },
        ctx: IContext,
      ) => {
        try {
          if (!ctx.user) {
            throw new GraphQLError("Unauthorized", {
              extensions: { code: "UNAUTHORIZED" },
            });
          }

          // Find the payment
          const payment = await Payment.findById(args._id).populate(
            "entryList.entry",
          );
          if (!payment) {
            throw new GraphQLError("Payment not found", {
              extensions: { code: "NOT_FOUND" },
            });
          }

          // Verify entry exists in this payment
          const entryItem = payment.entryList.find(
            (item: any) => item.entry._id.toString() === args.entryId,
          );

          if (!entryItem) {
            throw new GraphQLError("Entry not found in this payment", {
              extensions: { code: "NOT_FOUND" },
            });
          }

          // Get the full entry
          const entry = await Entry.findById(args.entryId).populate([
            { path: "event", populate: { path: "tournament" } },
            { path: "player1Entry" },
            { path: "player2Entry" },
          ]);

          if (!entry) {
            throw new GraphQLError("Entry not found", {
              extensions: { code: "NOT_FOUND" },
            });
          }

          // Find the payment transaction for this specific entry
          const paymentTransactionIndex = entry.transactions?.findIndex(
            (t: any) =>
              t.transactionId === payment._id.toString() &&
              t.transactionType === TransactionType.BALANCE_PAYMENT,
          );

          if (
            paymentTransactionIndex === undefined ||
            paymentTransactionIndex === -1
          ) {
            throw new GraphQLError(
              "No payment transaction found for this entry",
              {
                extensions: { code: "NOT_FOUND" },
              },
            );
          }

          const paymentTransaction =
            entry.transactions && entry.transactions[paymentTransactionIndex];
          const amountPaid = paymentTransaction
            ? paymentTransaction.amountChanged || 0
            : 0;

          // Calculate total verified payments for this entry (excluding this one)
          const allPaymentsForEntry = await Payment.find({
            "entryList.entry": entry._id,
            _id: { $ne: payment._id },
          });

          let totalValidPayments = 0;
          for (const p of allPaymentsForEntry) {
            const latestStatus = p.statuses[p.statuses.length - 1]?.status;
            if (
              latestStatus !== PaymentStatus.REJECTED &&
              latestStatus !== PaymentStatus.CANCELLED
            ) {
              const transaction = entry.transactions?.find(
                (t: any) =>
                  t.transactionId === p._id.toString() &&
                  t.transactionType === TransactionType.BALANCE_PAYMENT,
              );
              if (transaction) {
                totalValidPayments += transaction.amountChanged || 0;
              }
            }
          }

          // Get entry fee
          const initialFeeTransaction = entry.transactions?.find(
            (t: any) => t.transactionType === TransactionType.INITIAL_FEE,
          );
          const entryFee = initialFeeTransaction?.pendingAmount || 0;
          const newPendingAmount = Math.max(0, entryFee - totalValidPayments);

          // Remove the payment transaction
          if (entry.transactions) {
            entry.transactions.splice(paymentTransactionIndex, 1);
          }

          // Add a refund transaction
          if (!entry.transactions) {
            entry.transactions = [];
          }
          entry.transactions.push({
            transactionId: payment._id.toString(),
            transactionType: TransactionType.REFUND_PAYMENT,
            pendingAmount: newPendingAmount,
            amountChanged: -amountPaid,
            transactionDate: new Date(),
          });

          // Determine new entry status after rejection
          let newEntryStatus: EntryStatus;
          if (totalValidPayments >= entryFee) {
            newEntryStatus = EntryStatus.PAYMENT_PAID;
          } else if (totalValidPayments > 0) {
            newEntryStatus = EntryStatus.PAYMENT_PARTIALLY_PAID;
          } else {
            newEntryStatus = EntryStatus.PAYMENT_PENDING;
          }

          // Add rejection status to entry
          entry.statuses.push({
            status: EntryStatus.PAYMENT_REJECTED,
            date: new Date(),
            by: ctx.user,
            reason:
              args.reason ||
              `Payment of ₱${amountPaid.toFixed(2)} rejected for this entry - Ref: ${payment.referenceNumber}`,
          });

          // Add the new status
          entry.statuses.push({
            status: newEntryStatus,
            date: new Date(Date.now() + 1000),
            by: ctx.user,
            reason: `Payment rejected - entry status updated to ${newEntryStatus}. Ref: ${payment.referenceNumber}`,
          });

          await entry.save();

          // Update payment's entryList to mark this entry as not fully paid
          const paymentEntryIndex = payment.entryList.findIndex(
            (item: any) => item.entry._id.toString() === args.entryId,
          );
          if (
            paymentEntryIndex !== -1 &&
            payment.entryList[paymentEntryIndex]
          ) {
            payment.entryList[paymentEntryIndex].isFullyPaid = false;
            await payment.save();
          }

          // Log the rejection
          try {
            const Log = logsModel;
            await Log.create({
              user: ctx.user._id,
              action: `Rejected entry ${entry.entryNumber} payment of ₱${amountPaid.toFixed(2)} (Payment Ref: ${payment.referenceNumber})`,
              metadata: {
                paymentId: payment._id,
                paymentReference: payment.referenceNumber,
                entryId: entry._id,
                entryNumber: entry.entryNumber,
                amountRejected: amountPaid,
                reason: args.reason || "No reason provided",
                rejectedBy: {
                  userId: ctx.user._id,
                  email: ctx.user.email,
                  name: ctx.user.name,
                },
              },
            });
          } catch (logError) {
            console.error(
              "Failed to create log for entry rejection:",
              logError,
            );
          }

          // Publish updates
          const enrichedPayment = await enrichPaymentForSubscription(
            payment,
            [],
          );
          pubsub.publish(SUB_TRIGGER, {
            paymentChanged: {
              type: "UPDATE",
              payment: enrichedPayment,
            },
          });

          // Get fresh entry data for publishing
          const freshEntry = await Entry.findById(entry._id)
            .populate({ path: "event", populate: { path: "tournament" } })
            .populate("player1Entry")
            .populate("player2Entry");

          if (freshEntry) {
            pubsub.publish("ENTRY_CHANGED", {
              entryChanged: {
                type: "REJECTED",
                entry: {
                  _id: freshEntry._id,
                  dateUpdated: new Date(),
                  entryNumber: freshEntry.entryNumber,
                  entryKey: freshEntry.entryKey,
                  playerList: {
                    player1Name: `${freshEntry.player1Entry.firstName} ${freshEntry.player1Entry.lastName}`,
                    player2Name: freshEntry.player2Entry
                      ? `${freshEntry.player2Entry.firstName} ${freshEntry.player2Entry.lastName}`
                      : null,
                  },
                  eventName: freshEntry.event?.name || "",
                  tournamentName: freshEntry.event?.tournament?.name || "",
                  club: freshEntry.club,
                  isInSoftware: freshEntry.isInSoftware,
                  isEarlyBird: freshEntry.isEarlyBird,
                  currentStatus: newEntryStatus,
                  pendingAmount: newPendingAmount,
                  totalPaid: totalValidPayments,
                  totalRefundAmount:
                    entry.transactions
                      ?.filter(
                        (t: any) =>
                          t.transactionType === TransactionType.REFUND_PAYMENT,
                      )
                      .reduce(
                        (sum: number, t: any) =>
                          sum + Math.abs(t.amountChanged),
                        0,
                      ) || 0,
                  hasRefunds: true,
                  hasOverpayment: totalValidPayments > entryFee,
                  totalExcess:
                    totalValidPayments > entryFee
                      ? totalValidPayments - entryFee
                      : 0,
                  latestPaymentAmount: 0,
                },
              },
            });
          }

          return {
            ok: true,
            message: `Entry ${entry.entryNumber} payment rejected successfully. Refund of ₱${amountPaid.toLocaleString()} has been created.`,
          };
        } catch (error) {
          console.error("Error rejecting payment entry:", error);

          // Log error
          try {
            const Log = logsModel;
            await Log.create({
              user: ctx.user?._id || null,
              action: `Failed to reject payment entry`,
              metadata: {
                paymentId: args._id,
                entryId: args.entryId,
                error: error instanceof Error ? error.message : String(error),
              },
            });
          } catch (logError) {
            console.error("Failed to create error log:", logError);
          }

          throw error;
        }
      },
    ),

    revertPaymentEntry: compose(
      validateAuth({
        allowedRoles: [Role.ACCOUNTING, Role.ADMIN],
      }),
    )(async (_: any, args: { _id: string; entryId: string }, ctx: IContext) => {
      try {
        if (!ctx.user) {
          throw new GraphQLError("Unauthorized", {
            extensions: { code: "UNAUTHORIZED" },
          });
        }

        // Find the payment
        const payment = await Payment.findById(args._id).populate(
          "entryList.entry",
        );
        if (!payment) {
          throw new GraphQLError("Payment not found", {
            extensions: { code: "NOT_FOUND" },
          });
        }

        // Verify entry exists in this payment
        const entryItem = payment.entryList.find(
          (item: any) => item.entry._id.toString() === args.entryId,
        );

        if (!entryItem) {
          throw new GraphQLError("Entry not found in this payment", {
            extensions: { code: "NOT_FOUND" },
          });
        }

        // Get the full entry
        const entry = await Entry.findById(args.entryId).populate([
          { path: "event", populate: { path: "tournament" } },
          { path: "player1Entry" },
          { path: "player2Entry" },
        ]);

        if (!entry) {
          throw new GraphQLError("Entry not found", {
            extensions: { code: "NOT_FOUND" },
          });
        }

        // Check if this entry has a refund transaction (was rejected)
        const refundTransactionIndex = entry.transactions?.findIndex(
          (t: any) =>
            t.transactionId === payment._id.toString() &&
            t.transactionType === TransactionType.REFUND_PAYMENT,
        );

        let amountToRestore = 0;
        let wasRejected = false;

        if (
          refundTransactionIndex !== undefined &&
          refundTransactionIndex !== -1 &&
          entry.transactions
        ) {
          // This was a rejected payment - remove refund and restore payment
          const refundTransaction = entry.transactions[refundTransactionIndex];
          if (refundTransaction) {
            amountToRestore = Math.abs(refundTransaction.amountChanged || 0);
            wasRejected = true;

            // Remove the refund transaction
            entry.transactions.splice(refundTransactionIndex, 1);

            // Restore the original payment transaction
            entry.transactions.push({
              transactionId: payment._id.toString(),
              transactionType: TransactionType.BALANCE_PAYMENT,
              pendingAmount: refundTransaction.pendingAmount || 0,
              amountChanged: amountToRestore,
              transactionDate: new Date(),
            });
          }
        }

        // Calculate total valid payments after restoration
        const allPaymentsForEntry = await Payment.find({
          "entryList.entry": entry._id,
        });

        let totalValidPayments = 0;
        for (const p of allPaymentsForEntry) {
          const latestStatus = p.statuses[p.statuses.length - 1]?.status;
          if (
            latestStatus !== PaymentStatus.REJECTED &&
            latestStatus !== PaymentStatus.CANCELLED
          ) {
            const transaction = entry.transactions?.find(
              (t: any) =>
                t.transactionId === p._id.toString() &&
                t.transactionType === TransactionType.BALANCE_PAYMENT,
            );
            if (transaction) {
              totalValidPayments += transaction.amountChanged || 0;
            }
          }
        }

        // Get entry fee
        const initialFeeTransaction = entry.transactions?.find(
          (t: any) => t.transactionType === TransactionType.INITIAL_FEE,
        );
        const entryFee = initialFeeTransaction?.pendingAmount || 0;

        // Determine new entry status
        let newEntryStatus: EntryStatus;
        if (totalValidPayments >= entryFee) {
          newEntryStatus = EntryStatus.PAYMENT_PAID;
        } else if (totalValidPayments > 0) {
          newEntryStatus = EntryStatus.PAYMENT_PARTIALLY_PAID;
        } else {
          newEntryStatus = EntryStatus.PAYMENT_PENDING;
        }

        // Remove verification/rejection statuses related to this payment
        const paymentDate = payment.paymentDate;
        const statusesToRemove: number[] = [];

        entry.statuses.forEach((status: any, index: number) => {
          if (status.date >= paymentDate) {
            if (wasRejected && status.status === EntryStatus.PAYMENT_REJECTED) {
              statusesToRemove.push(index);
            } else if (
              !wasRejected &&
              (status.status === EntryStatus.VERIFIED ||
                status.status === EntryStatus.PAYMENT_VERIFIED)
            ) {
              statusesToRemove.push(index);
            }
          }
        });

        // Remove statuses from highest index to lowest
        for (let i = statusesToRemove.length - 1; i >= 0; i--) {
          const indexToRemove = statusesToRemove[i];
          if (indexToRemove !== undefined) {
            entry.statuses.splice(indexToRemove, 1);
          }
        }

        // Add the restored status if needed
        const lastStatus = entry.statuses[entry.statuses.length - 1]?.status;
        if (lastStatus !== newEntryStatus) {
          entry.statuses.push({
            status: newEntryStatus,
            date: new Date(),
            by: ctx.user,
            reason: wasRejected
              ? `Payment restored from rejected state - ₱${amountToRestore.toFixed(2)} (Ref: ${payment.referenceNumber}). Entry status: ${newEntryStatus}.`
              : `Payment verification reverted - ₱${amountToRestore.toFixed(2)} (Ref: ${payment.referenceNumber}). Entry status: ${newEntryStatus}.`,
          });
        }

        await entry.save();

        // Update payment's entryList
        const paymentEntryIndex = payment.entryList.findIndex(
          (item: any) => item.entry._id.toString() === args.entryId,
        );
        if (paymentEntryIndex !== -1 && payment.entryList[paymentEntryIndex]) {
          const isFullyPaid = totalValidPayments >= entryFee;
          payment.entryList[paymentEntryIndex].isFullyPaid = isFullyPaid;
          await payment.save();
        }

        // If payment was fully verified and we reverted an entry, update payment status
        const allEntriesFullyPaid = payment.entryList.every(
          (item: any) => item.isFullyPaid,
        );
        const paymentVerifiedIndex = payment.statuses.findIndex(
          (s: any) => s.status === PaymentStatus.VERIFIED,
        );

        if (!allEntriesFullyPaid && paymentVerifiedIndex !== -1) {
          // Remove the verified status if not all entries are fully paid
          payment.statuses.splice(paymentVerifiedIndex, 1);
          await payment.save();
        }

        // Log the revert
        try {
          const Log = logsModel;
          await Log.create({
            user: ctx.user._id,
            action: wasRejected
              ? `Restored rejected payment of ₱${amountToRestore.toFixed(2)} for entry ${entry.entryNumber} (Payment Ref: ${payment.referenceNumber})`
              : `Reverted payment verification of ₱${amountToRestore.toFixed(2)} for entry ${entry.entryNumber} (Payment Ref: ${payment.referenceNumber})`,
            metadata: {
              paymentId: payment._id,
              paymentReference: payment.referenceNumber,
              entryId: entry._id,
              entryNumber: entry.entryNumber,
              amountRestored: amountToRestore,
              wasRejected: wasRejected,
              newEntryStatus: newEntryStatus,
              revertedBy: {
                userId: ctx.user._id,
                email: ctx.user.email,
                name: ctx.user.name,
              },
            },
          });
        } catch (logError) {
          console.error("Failed to create log for entry revert:", logError);
        }

        // Publish updates
        const enrichedPayment = await enrichPaymentForSubscription(payment, []);
        pubsub.publish(SUB_TRIGGER, {
          paymentChanged: {
            type: "UPDATE",
            payment: enrichedPayment,
          },
        });

        // Get fresh entry data for publishing
        const freshEntry = await Entry.findById(entry._id)
          .populate({ path: "event", populate: { path: "tournament" } })
          .populate("player1Entry")
          .populate("player2Entry");

        if (freshEntry) {
          pubsub.publish("ENTRY_CHANGED", {
            entryChanged: {
              type: "UPDATE",
              entry: {
                _id: freshEntry._id,
                dateUpdated: new Date(),
                entryNumber: freshEntry.entryNumber,
                entryKey: freshEntry.entryKey,
                playerList: {
                  player1Name: `${freshEntry.player1Entry.firstName} ${freshEntry.player1Entry.lastName}`,
                  player2Name: freshEntry.player2Entry
                    ? `${freshEntry.player2Entry.firstName} ${freshEntry.player2Entry.lastName}`
                    : null,
                },
                eventName: freshEntry.event?.name || "",
                tournamentName: freshEntry.event?.tournament?.name || "",
                club: freshEntry.club,
                isInSoftware: freshEntry.isInSoftware,
                isEarlyBird: freshEntry.isEarlyBird,
                currentStatus: newEntryStatus,
                pendingAmount: Math.max(0, entryFee - totalValidPayments),
                totalPaid: totalValidPayments,
                totalRefundAmount:
                  entry.transactions
                    ?.filter(
                      (t: any) =>
                        t.transactionType === TransactionType.REFUND_PAYMENT,
                    )
                    .reduce(
                      (sum: number, t: any) => sum + Math.abs(t.amountChanged),
                      0,
                    ) || 0,
                hasRefunds:
                  entry.transactions?.some(
                    (t: any) =>
                      t.transactionType === TransactionType.REFUND_PAYMENT,
                  ) || false,
                hasOverpayment: totalValidPayments > entryFee,
                totalExcess:
                  totalValidPayments > entryFee
                    ? totalValidPayments - entryFee
                    : 0,
                latestPaymentAmount: amountToRestore,
              },
            },
          });
        }
        return {
          ok: true,
          message: wasRejected
            ? `Payment of ₱${amountToRestore.toLocaleString()} has been successfully restored for entry ${entry.entryNumber}.`
            : `Payment verification for entry ${entry.entryNumber} has been successfully reverted.`,
        };
      } catch (error) {
        console.error("Error reverting payment entry:", error);

        // Log error
        try {
          const Log = logsModel;
          await Log.create({
            user: ctx.user?._id || null,
            action: `Failed to revert payment entry`,
            metadata: {
              paymentId: args._id,
              entryId: args.entryId,
              error: error instanceof Error ? error.message : String(error),
            },
          });
        } catch (logError) {
          console.error("Failed to create error log:", logError);
        }

        throw error;
      }
    }),
  },
  Subscription: {
    paymentChanged: {
      subscribe: () => pubsub.asyncIterableIterator(SUB_TRIGGER),
    },
  },
};
export default paymentResolvers;
