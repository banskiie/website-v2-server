// jobs/checkEarlyBirdExpiry.ts
import { addMinutes, isAfter, format, differenceInMinutes, differenceInHours, differenceInDays } from "date-fns"
import Entry from "../models/entry.model.js"
import Event from "../models/event.model.js"
import { TransactionType, EntryStatus } from "../types/entry.interface.js"
import logsModel from "../models/logs.model.js"
import { pubsub } from "../conf/pubsub.js"
import { transporter } from "../lib/mailer.js"
import { render } from "@react-email/components"
import { createElement } from "react"
import EarlyBirdReminderEmail from "../../emails/earlybird-reminder.js"
import EarlyBirdExpiredEmail from "../../emails/earlybird-expired.js"

interface EarlyBirdExpiryResult {
    success: boolean;
    updatedCount: number;
    reminderCount?: number;
    error?: any;
}

export const checkEarlyBirdExpiry = async (reminderMode: boolean = false): Promise<EarlyBirdExpiryResult> => {
    try {
        const query: any = {
            isEarlyBird: true,
            earlyBirdExpiryDate: { $ne: null },
            $nor: [
                { "statuses.status": "VERIFIED" },
                { "statuses.status": "PAYMENT_PAID" },
                { "statuses.status": "PAYMENT_VERIFIED" }
            ],
            statuses: {
                $elemMatch: {
                    status: "LEVEL_APPROVED"
                }
            }
        };

        if (reminderMode) {
            query.earlyBirdExpiryDate = { $gt: new Date() };
        }

        const entries = await Entry.find(query)
            .populate({
                path: "event",
                populate: { path: "tournament" }
            })
            .lean();

        let updatedCount = 0;
        let reminderCount = 0;
        const now = new Date();

        for (const entry of entries) {
            const tournament = entry.event.tournament as any;
            const earlyBirdPaymentEnd = tournament?.dates?.earlyBirdPaymentEnd
                ? new Date(tournament.dates.earlyBirdPaymentEnd)
                : null;

            const storedExpiryDate = new Date(entry.earlyBirdExpiryDate!);

            const actualExpiryDate = earlyBirdPaymentEnd && earlyBirdPaymentEnd < storedExpiryDate
                ? earlyBirdPaymentEnd
                : storedExpiryDate;

            const minutesUntilExpiry = differenceInMinutes(actualExpiryDate, now);
            const hoursUntilExpiry = differenceInHours(actualExpiryDate, now);
            const daysUntilExpiry = differenceInDays(actualExpiryDate, now);

            const levelApprovedStatus = entry.statuses.find(
                (s: any) => s.status === "LEVEL_APPROVED"
            );
            const approvedDate = levelApprovedStatus ? new Date(levelApprovedStatus.date) : null;

            // if (earlyBirdPaymentEnd) {
            //     console.log(`Tournament earlyBirdPaymentEnd: ${format(earlyBirdPaymentEnd, 'MMM dd, yyyy h:mm a')}`);
            // }

            if (reminderMode) {
                const reminderHours = [24, 12, 6, 3, 1];

                if (reminderHours.includes(hoursUntilExpiry) && minutesUntilExpiry % 60 === 0) {
                    reminderCount++;

                    try {
                        const allEntriesForTournament = await Entry.find({
                            event: { $in: await Event.find({ tournament: entry.event.tournament._id }).distinct('_id') },
                            isEarlyBird: true,
                            earlyBirdExpiryDate: { $gt: now }
                        }).populate({
                            path: "event",
                            populate: { path: "tournament" }
                        }).lean();

                        const entryForEmail = JSON.parse(JSON.stringify(entry));
                        const tournamentForEmail = JSON.parse(JSON.stringify(entry.event.tournament));
                        const allEntriesForEmail = JSON.parse(JSON.stringify(allEntriesForTournament));

                        const playerEmails = [
                            entry.player1Entry.email,
                            entry.player2Entry?.email
                        ].filter(Boolean);

                        if (playerEmails.length > 0) {
                            let timeUnit = 'hours';
                            let timeLeft = hoursUntilExpiry;

                            if (hoursUntilExpiry >= 24) {
                                timeUnit = 'days';
                                timeLeft = daysUntilExpiry;
                            }

                            const subject = hoursUntilExpiry === 1
                                ? `FINAL HOUR: Early Bird Rate Expires Tonight at 11:59 PM | ${entry.event.tournament.name}`
                                : `${timeLeft} ${timeUnit} Warning: Early Bird Rate Expires Soon | ${entry.event.tournament.name}`;

                            await transporter.sendMail({
                                from: `"${entry.event.tournament.name}" <${process.env.SMTP_USER}>`,
                                to: playerEmails.join(", "),
                                replyTo: [process.env.REPLY_TO, "badmintonchallenge@c-one.ph"].filter(Boolean).join(", "), cc: process.env.CC,
                                subject: subject,
                                html: await render(
                                    createElement(EarlyBirdReminderEmail, {
                                        entry: entryForEmail,
                                        tournament: tournamentForEmail,
                                        minutesLeft: minutesUntilExpiry,
                                        hoursLeft: hoursUntilExpiry,
                                        daysLeft: daysUntilExpiry,
                                        allEntries: allEntriesForEmail,
                                        expiryTime: "11:59 PM",
                                        expiryDate: format(actualExpiryDate, 'MMMM dd, yyyy'),
                                        isFinalHour: hoursUntilExpiry === 1
                                    })
                                ),
                            });

                            // console.log(`Reminder sent for entry ${entry.entryNumber} - ${hoursUntilExpiry} hour(s) until expiry`);
                        } else {
                            // console.error(`No valid email addresses for entry ${entry.entryNumber}`);
                        }
                    } catch (emailError) {
                        // console.error(`Failed to send reminder email for entry ${entry.entryNumber}:`, emailError);
                    }
                } else {
                    // console.log(`No reminder triggered for entry ${entry.entryNumber} (hours until expiry: ${hoursUntilExpiry})`);
                }
                continue;
            }

            const shouldExpire = isAfter(now, storedExpiryDate) &&
                (!earlyBirdPaymentEnd || isAfter(now, earlyBirdPaymentEnd));

            if (shouldExpire) {
                // console.log(`Entry ${entry.entryNumber} has expired. Processing expiry...`);

                const event = await Event.findById(entry.event._id);
                if (!event) {
                    continue;
                }

                const regularPrice = event.type === "DOUBLES"
                    ? (event.pricePerPlayer || 0) * 2
                    : (event.pricePerPlayer || 0);

                const updatedEntry = await Entry.findByIdAndUpdate(
                    entry._id,
                    {
                        $set: {
                            isEarlyBird: false,
                            "transactions.$[elem].pendingAmount": regularPrice,
                            earlyBirdExpiryDate: null
                        },
                        $push: {
                            statuses: {
                                status: EntryStatus.PAYMENT_PENDING,
                                date: new Date(),
                                reason: `Early bird period expired on ${format(actualExpiryDate, 'MMM dd, yyyy')} at 11:59 PM. Amount updated to regular price: ₱${regularPrice}`,
                                by: null
                            }
                        }
                    },
                    {
                        arrayFilters: [{ "elem.transactionType": TransactionType.INITIAL_FEE }],
                        new: true
                    }
                );

                if (updatedEntry) {
                    updatedCount++;

                    try {
                        const playerEmails = [
                            entry.player1Entry.email,
                            entry.player2Entry?.email
                        ].filter(Boolean);

                        const previousAmount = entry.transactions?.find(
                            (t: any) => t.transactionType === TransactionType.INITIAL_FEE
                        )?.pendingAmount || 0;

                        if (playerEmails.length > 0) {
                            await transporter.sendMail({
                                from: `"${entry.event.tournament.name}" <${process.env.SMTP_USER}>`,
                                to: playerEmails.join(", "),
                                replyTo: [process.env.REPLY_TO, "badmintonchallenge@c-one.ph"].filter(Boolean).join(", "), cc: process.env.CC,
                                subject: `Early Bird Rate Expired - Amount Updated to ₱${regularPrice} | ${entry.event.tournament.name}`,
                                html: await render(
                                    createElement(EarlyBirdExpiredEmail, {
                                        entry: updatedEntry,
                                        event: event,
                                        tournament: entry.event.tournament,
                                        previousAmount: previousAmount,
                                        newAmount: regularPrice,
                                        approvedDate: approvedDate || null,
                                        expiryDate: actualExpiryDate,
                                        expiryTime: "11:59 PM"
                                    })
                                ),
                            });
                            // console.log(`Expiry email sent for entry ${entry.entryNumber}`);
                        }
                    } catch (emailError) {
                        console.error(`Failed to send expiry email for entry ${entry.entryNumber}:`, emailError);
                    }

                    try {
                        await logsModel.create({
                            user: null,
                            action: `Early bird expired for entry ${entry.entryNumber}`,
                            metadata: {
                                entryNumber: entry.entryNumber,
                                entryId: entry._id,
                                approvedDate: approvedDate,
                                storedExpiryDate: storedExpiryDate,
                                tournamentEarlyBirdPaymentEnd: earlyBirdPaymentEnd,
                                actualExpiryDate: actualExpiryDate,
                                previousAmount: entry.transactions?.find(
                                    (t: any) => t.transactionType === TransactionType.INITIAL_FEE
                                )?.pendingAmount,
                                newAmount: regularPrice,
                                eventName: event.name,
                                tournamentName: event.tournament?.name,
                                expiredAt: new Date().toISOString(),
                                expiryTime: "11:59 PM",
                                daysGiven: 3
                            }
                        });
                        // console.log(`Log created for expired entry ${entry.entryNumber}`);
                    } catch (logError) {
                        console.error("Failed to create log for early bird expiry:", logError);
                    }

                    try {
                        const populatedEntry = await Entry.findById(updatedEntry._id)
                            .populate({
                                path: "event",
                                populate: { path: "tournament" }
                            });

                        if (populatedEntry) {
                            const latestTransaction = populatedEntry.transactions?.[populatedEntry.transactions.length - 1];
                            const pendingAmount = latestTransaction?.pendingAmount ?? regularPrice;
                            const hasOverpayment = pendingAmount < 0;
                            const totalExcess = hasOverpayment ? Math.abs(pendingAmount) : 0;

                            const totalPaid = populatedEntry.transactions
                                ?.filter((t: any) => t.transactionType === "BALANCE_PAYMENT" && t.amountChanged > 0)
                                .reduce((sum: number, t: any) => sum + (t.amountChanged || 0), 0) || 0;

                            const totalRefundAmount = populatedEntry.transactions
                                ?.filter((t: any) => t.transactionType === "REFUND_PAYMENT")
                                .reduce((sum: number, t: any) => sum + Math.abs(t.amountChanged), 0) || 0;

                            const hasRefunds = totalRefundAmount > 0;

                            pubsub.publish("ENTRY_CHANGED", {
                                entryChanged: {
                                    type: "UPDATE",
                                    entry: {
                                        _id: populatedEntry._id,
                                        dateUpdated: new Date(),
                                        entryNumber: populatedEntry.entryNumber,
                                        entryKey: populatedEntry.entryKey,
                                        isEarlyBird: false,
                                        currentStatus: EntryStatus.PAYMENT_PENDING,
                                        pendingAmount: pendingAmount,
                                        eventName: populatedEntry.event?.name,
                                        tournamentName: populatedEntry.event?.tournament?.name,
                                        playerList: {
                                            player1Name: populatedEntry.player1Entry?.firstName + ' ' + populatedEntry.player1Entry?.lastName,
                                            player2Name: populatedEntry.player2Entry ? populatedEntry.player2Entry.firstName + ' ' + populatedEntry.player2Entry.lastName : null
                                        },
                                        club: populatedEntry.club,
                                        isInSoftware: populatedEntry.isInSoftware,
                                        hasOverpayment: hasOverpayment,
                                        totalExcess: totalExcess,
                                        totalRefundAmount: totalRefundAmount,
                                        hasRefunds: hasRefunds,
                                        totalPaid: totalPaid,
                                        latestPaymentAmount: 0,
                                    }
                                }
                            });
                            // console.log(`Pubsub update published for expired entry ${entry.entryNumber}`);
                        }
                    } catch (pubsubError) {
                        console.error("Failed to publish entry change:", pubsubError);
                    }
                }
            } else if (isAfter(now, storedExpiryDate) && earlyBirdPaymentEnd && !isAfter(now, earlyBirdPaymentEnd)) {
                // console.log(`Entry ${entry.entryNumber} - 3-day expiry passed but tournament early bird end date (${format(earlyBirdPaymentEnd, 'MMM dd, yyyy')}) hasn't. Still valid.`);
            } else {
                const timeRemaining = daysUntilExpiry > 0
                    ? `${daysUntilExpiry} day(s)`
                    : `${hoursUntilExpiry} hour(s)`;
                // console.log(`Entry ${entry.entryNumber} - ${timeRemaining} remaining for early bird rate (expires ${format(actualExpiryDate, 'MMM dd, yyyy')} at 11:59 PM)`);
            }
        }

        if (reminderMode) {
            return {
                success: true,
                updatedCount: 0,
                reminderCount: reminderCount
            };
        } else {
            return {
                success: true,
                updatedCount: updatedCount
            };
        }

    } catch (error) {
        console.error("Error in early bird expiry check:", error);
        return {
            success: false,
            updatedCount: 0,
            error: error
        };
    }
};