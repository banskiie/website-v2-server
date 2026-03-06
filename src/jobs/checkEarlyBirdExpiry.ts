// // jobs/checkEarlyBirdExpiry.ts
// import { addMinutes, isAfter, format, differenceInMinutes } from "date-fns"
// import Entry from "../models/entry.model.js"
// import Event from "../models/event.model.js"
// import { TransactionType, EntryStatus } from "../types/entry.interface.js"
// import logsModel from "../models/logs.model.js"
// import { pubsub } from "../conf/pubsub.js"

// interface EarlyBirdExpiryResult {
//     success: boolean;
//     updatedCount: number;
//     reminderCount?: number;
//     error?: any;
// }

// export const checkEarlyBirdExpiry = async (reminderMode: boolean = false): Promise<EarlyBirdExpiryResult> => {
//     try {
//         console.log(`🔍 Running early bird ${reminderMode ? 'reminder' : 'expiry'} check at:`, new Date().toISOString());

//         // Find all entries that:
//         // 1. Are still marked as early bird
//         // 2. Have LEVEL_APPROVED status
//         // 3. Are in PAYMENT_PENDING status (haven't paid yet)
//         // 4. Have an earlyBirdExpiryDate set (meaning they were approved with early bird rate)
//         const query: any = {
//             isEarlyBird: true,
//             earlyBirdExpiryDate: { $ne: null },
//             // Only entries that are NOT verified
//             $nor: [
//                 { "statuses.status": "VERIFIED" }
//             ],
//             statuses: {
//                 $elemMatch: {
//                     status: "LEVEL_APPROVED"
//                 }
//             }
//         };

//         // Even better, check the latest status is not VERIFIED
//         // const query: any = {
//         //     isEarlyBird: true,
//         //     earlyBirdExpiryDate: { $ne: null },
//         //     $expr: {
//         //         $ne: [
//         //             { $arrayElemAt: ["$statuses.status", -1] },
//         //             "VERIFIED"
//         //         ]
//         //     },
//         //     statuses: {
//         //         $elemMatch: {
//         //             status: "LEVEL_APPROVED"
//         //         }
//         //     }
//         // };


//         // If in reminder mode, only check entries that haven't expired yet
//         if (reminderMode) {
//             query.earlyBirdExpiryDate = { $gt: new Date() };
//         }

//         const entries = await Entry.find(query)
//             .populate({
//                 path: "event",
//                 populate: { path: "tournament" }
//             })
//             .lean();

//         console.log(`📋 Found ${entries.length} entries to check for early bird ${reminderMode ? 'reminders' : 'expiry'}`);

//         let updatedCount = 0;
//         let reminderCount = 0;
//         const now = new Date();

//         for (const entry of entries) {
//             // Use the stored expiry date instead of calculating it
//             const expiryDate = new Date(entry.earlyBirdExpiryDate!);

//             const minutesUntilExpiry = differenceInMinutes(expiryDate, now);

//             const levelApprovedStatus = entry.statuses.find(
//                 (s: any) => s.status === "LEVEL_APPROVED"
//             );
//             const approvedDate = levelApprovedStatus ? new Date(levelApprovedStatus.date) : null;

//             if (reminderMode) {
//                 if (minutesUntilExpiry === 5 || minutesUntilExpiry === 3 || minutesUntilExpiry === 1) {
//                     console.log(`⚠️ REMINDER: Entry ${entry.entryNumber} - Only ${minutesUntilExpiry} minute${minutesUntilExpiry > 1 ? 's' : ''} left for early bird rate!`);
//                     reminderCount++;

//                     // TODO: Send reminder email/SMS here
//                     // You can implement reminder logic here

//                 }
//                 continue
//             }

//             // EXPIRY MODE: Check if expired (after 10 minutes)
//             if (isAfter(now, expiryDate)) {
//                 console.log(`⏰ Entry ${entry.entryNumber} early bird expired!`);
//                 console.log(`   ⏰ TIME'S UP! Expired at: ${expiryDate.toISOString()}`);
//                 if (approvedDate) {
//                     console.log(`   Approved at: ${approvedDate.toISOString()}`);
//                 }

//                 // Get the event to calculate regular price
//                 const event = await Event.findById(entry.event._id);
//                 if (!event) {
//                     console.error(`❌ Event not found for entry ${entry.entryNumber}`);
//                     continue;
//                 }

//                 // Calculate regular price
//                 const regularPrice = event.type === "DOUBLES"
//                     ? (event.pricePerPlayer || 0) * 2
//                     : (event.pricePerPlayer || 0);

//                 console.log(`💰 Entry ${entry.entryNumber} - Regular price: ₱${regularPrice}`);

//                 // Update the entry
//                 const updatedEntry = await Entry.findByIdAndUpdate(
//                     entry._id,
//                     {
//                         $set: {
//                             isEarlyBird: false,
//                             "transactions.$[elem].pendingAmount": regularPrice,
//                             earlyBirdExpiryDate: null // Clear the expiry date
//                         },
//                         $push: {
//                             statuses: {
//                                 status: EntryStatus.PAYMENT_PENDING,
//                                 date: new Date(),
//                                 reason: `⏰ TIME'S UP! Early bird period expired after 10 minutes. Amount updated to regular price: ₱${regularPrice}`,
//                                 by: null // System-generated
//                             }
//                         }
//                     },
//                     {
//                         arrayFilters: [{ "elem.transactionType": TransactionType.INITIAL_FEE }],
//                         new: true
//                     }
//                 );

//                 if (updatedEntry) {
//                     updatedCount++;
//                     console.log(`✅ Entry ${entry.entryNumber} successfully updated to regular price - TIME'S UP!`);

//                     try {
//                         await logsModel.create({
//                             user: null,
//                             action: `⏰ TIME'S UP! Early bird expired for entry ${entry.entryNumber}`,
//                             metadata: {
//                                 entryNumber: entry.entryNumber,
//                                 entryId: entry._id,
//                                 approvedDate: approvedDate,
//                                 expiryDate: expiryDate,
//                                 minutesValid: 10,
//                                 previousAmount: entry.transactions?.find(
//                                     (t: any) => t.transactionType === TransactionType.INITIAL_FEE
//                                 )?.pendingAmount,
//                                 newAmount: regularPrice,
//                                 eventName: event.name,
//                                 tournamentName: event.tournament?.name,
//                                 expiredAt: new Date().toISOString()
//                             }
//                         });
//                     } catch (logError) {
//                         console.error("❌ Failed to create log for early bird expiry:", logError);
//                     }

//                     try {
//                         // Get the fully populated entry for the subscription
//                         const populatedEntry = await Entry.findById(updatedEntry._id)
//                             .populate({
//                                 path: "event",
//                                 populate: { path: "tournament" }
//                             });

//                         if (populatedEntry) {
//                             // Calculate financial fields to match what frontend expects
//                             const latestTransaction = populatedEntry.transactions?.[populatedEntry.transactions.length - 1];
//                             const pendingAmount = latestTransaction?.pendingAmount ?? regularPrice;
//                             const hasOverpayment = pendingAmount < 0;
//                             const totalExcess = hasOverpayment ? Math.abs(pendingAmount) : 0;

//                             // Calculate total paid
//                             const totalPaid = populatedEntry.transactions
//                                 ?.filter((t: any) => t.transactionType === "BALANCE_PAYMENT" && t.amountChanged > 0)
//                                 .reduce((sum: number, t: any) => sum + (t.amountChanged || 0), 0) || 0;

//                             // Calculate total refund amount
//                             const totalRefundAmount = populatedEntry.transactions
//                                 ?.filter((t: any) => t.transactionType === "REFUND_PAYMENT")
//                                 .reduce((sum: number, t: any) => sum + Math.abs(t.amountChanged), 0) || 0;

//                             // Check if there are any refunds
//                             const hasRefunds = totalRefundAmount > 0;

//                             pubsub.publish("ENTRY_CHANGED", {
//                                 entryChanged: {
//                                     type: "UPDATE",
//                                     entry: {
//                                         _id: populatedEntry._id,
//                                         dateUpdated: new Date(),
//                                         entryNumber: populatedEntry.entryNumber,
//                                         entryKey: populatedEntry.entryKey,
//                                         isEarlyBird: false,
//                                         currentStatus: EntryStatus.PAYMENT_PENDING,
//                                         pendingAmount: pendingAmount,
//                                         eventName: populatedEntry.event?.name,
//                                         tournamentName: populatedEntry.event?.tournament?.name,
//                                         playerList: {
//                                             player1Name: populatedEntry.player1Entry?.firstName + ' ' + populatedEntry.player1Entry?.lastName,
//                                             player2Name: populatedEntry.player2Entry ? populatedEntry.player2Entry.firstName + ' ' + populatedEntry.player2Entry.lastName : null
//                                         },
//                                         club: populatedEntry.club,
//                                         isInSoftware: populatedEntry.isInSoftware,
//                                         // Add these fields that the frontend expects
//                                         hasOverpayment: hasOverpayment,
//                                         totalExcess: totalExcess,
//                                         totalRefundAmount: totalRefundAmount,
//                                         hasRefunds: hasRefunds,
//                                         totalPaid: totalPaid,
//                                         latestPaymentAmount: 0,
//                                     }
//                                 }
//                             });
//                             console.log(`📢 Published entry change for ${populatedEntry.entryNumber} with amount ₱${pendingAmount}`);
//                         }
//                     } catch (pubsubError) {
//                         console.error("❌ Failed to publish entry change:", pubsubError);
//                     }
//                 }
//             } else {
//                 console.log(`⏳ Entry ${entry.entryNumber} - ${minutesUntilExpiry} minutes remaining for early bird rate`);
//             }
//         }

//         if (reminderMode) {
//             console.log(`✅ Early bird reminder check completed. Sent ${reminderCount} reminders.`);
//             return {
//                 success: true,
//                 updatedCount: 0,
//                 reminderCount: reminderCount
//             };
//         } else {
//             console.log(`✅ Early bird expiry check completed. Updated ${updatedCount} entries.`);
//             return {
//                 success: true,
//                 updatedCount: updatedCount
//             };
//         }

//     } catch (error) {
//         console.error("❌ Error in early bird expiry check:", error);
//         return {
//             success: false,
//             updatedCount: 0,
//             error: error
//         };
//     }
// };


// jobs/checkEarlyBirdExpiry.ts
// import { addMinutes, isAfter, format, differenceInMinutes } from "date-fns"
// import Entry from "../models/entry.model.js"
// import Event from "../models/event.model.js"
// import { TransactionType, EntryStatus } from "../types/entry.interface.js"
// import logsModel from "../models/logs.model.js"
// import { pubsub } from "../conf/pubsub.js"
// import { transporter } from "../lib/mailer.js"
// import { render } from "@react-email/components"
// import { createElement } from "react"
// import EarlyBirdReminderEmail from "../../emails/earlybird-reminder.js"
// import EarlyBirdExpiredEmail from "../../emails/earlybird-expired.js"

// interface EarlyBirdExpiryResult {
//     success: boolean;
//     updatedCount: number;
//     reminderCount?: number;
//     error?: any;
// }

// export const checkEarlyBirdExpiry = async (reminderMode: boolean = false): Promise<EarlyBirdExpiryResult> => {
//     try {
//         console.log(`🔍 Running early bird ${reminderMode ? 'reminder' : 'expiry'} check at:`, new Date().toISOString());

//         const query: any = {
//             isEarlyBird: true,
//             earlyBirdExpiryDate: { $ne: null },
//             $nor: [
//                 { "statuses.status": "VERIFIED" },
//                 { "statuses.status": "PAYMENT_PAID" },
//                 { "statuses.status": "PAYMENT_VERIFIED" }
//             ],
//             statuses: {
//                 $elemMatch: {
//                     status: "LEVEL_APPROVED"
//                 }
//             }
//         };

//         if (reminderMode) {
//             query.earlyBirdExpiryDate = { $gt: new Date() };
//         }

//         const entries = await Entry.find(query)
//             .populate({
//                 path: "event",
//                 populate: { path: "tournament" }
//             })
//             .lean();

//         console.log(`📋 Found ${entries.length} entries to check for early bird ${reminderMode ? 'reminders' : 'expiry'}`);

//         let updatedCount = 0;
//         let reminderCount = 0;
//         const now = new Date();

//         for (const entry of entries) {
//             const expiryDate = new Date(entry.earlyBirdExpiryDate!);

//             const minutesUntilExpiry = differenceInMinutes(expiryDate, now);

//             const levelApprovedStatus = entry.statuses.find(
//                 (s: any) => s.status === "LEVEL_APPROVED"
//             );
//             const approvedDate = levelApprovedStatus ? new Date(levelApprovedStatus.date) : null;

//             if (reminderMode) {
//                 if (minutesUntilExpiry === 5 || minutesUntilExpiry === 3 || minutesUntilExpiry === 1) {
//                     console.log(`⚠️ REMINDER: Entry ${entry.entryNumber} - Only ${minutesUntilExpiry} minute${minutesUntilExpiry > 1 ? 's' : ''} left for early bird rate!`);
//                     reminderCount++;

//                     try {
//                         const allEntriesForTournament = await Entry.find({
//                             event: { $in: await Event.find({ tournament: entry.event.tournament._id }).distinct('_id') },
//                             isEarlyBird: true,
//                             earlyBirdExpiryDate: { $gt: now }
//                         }).populate({
//                             path: "event",
//                             populate: { path: "tournament" }
//                         }).lean();

//                         const entryForEmail = JSON.parse(JSON.stringify(entry));
//                         const tournamentForEmail = JSON.parse(JSON.stringify(entry.event.tournament));
//                         const allEntriesForEmail = JSON.parse(JSON.stringify(allEntriesForTournament));

//                         const playerEmails = [
//                             entry.player1Entry.email,
//                             entry.player2Entry?.email
//                         ].filter(Boolean);

//                         if (playerEmails.length > 0) {
//                             await transporter.sendMail({
//                                 from: `"${entry.event.tournament.name}" <${process.env.SMTP_USER}>`,
//                                 to: playerEmails.join(", "),
//                                 cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
//                                 subject: `⏰ ${minutesUntilExpiry} Minute Warning: Early Bird Rate Expiring Soon | ${entry.event.tournament.name}`,
//                                 html: await render(
//                                     createElement(EarlyBirdReminderEmail, {
//                                         entry: entryForEmail,
//                                         tournament: tournamentForEmail,
//                                         minutesLeft: minutesUntilExpiry,
//                                         allEntries: allEntriesForEmail
//                                     })
//                                 ),
//                             });
//                             console.log(`📧 Sent ${minutesUntilExpiry} minute reminder email for entry ${entry.entryNumber}`);
//                         }
//                     } catch (emailError) {
//                         console.error(`❌ Failed to send reminder email for entry ${entry.entryNumber}:`, emailError);
//                     }
//                 }
//                 continue
//             }

//             if (isAfter(now, expiryDate)) {
//                 console.log(`Entry ${entry.entryNumber} early bird expired!`);
//                 console.log(`Expired at: ${expiryDate.toISOString()}`);
//                 if (approvedDate) {
//                     console.log(`Approved at: ${approvedDate.toISOString()}`);
//                 }

//                 const event = await Event.findById(entry.event._id);
//                 if (!event) {
//                     console.error(`❌ Event not found for entry ${entry.entryNumber}`);
//                     continue;
//                 }

//                 const regularPrice = event.type === "DOUBLES"
//                     ? (event.pricePerPlayer || 0) * 2
//                     : (event.pricePerPlayer || 0);

//                 console.log(`💰 Entry ${entry.entryNumber} - Regular price: ₱${regularPrice}`);

//                 const updatedEntry = await Entry.findByIdAndUpdate(
//                     entry._id,
//                     {
//                         $set: {
//                             isEarlyBird: false,
//                             "transactions.$[elem].pendingAmount": regularPrice,
//                             earlyBirdExpiryDate: null
//                         },
//                         $push: {
//                             statuses: {
//                                 status: EntryStatus.PAYMENT_PENDING,
//                                 date: new Date(),
//                                 reason: `TIME'S UP! Early bird period expired after 10 minutes. Amount updated to regular price: ₱${regularPrice}`,
//                                 by: null
//                             }
//                         }
//                     },
//                     {
//                         arrayFilters: [{ "elem.transactionType": TransactionType.INITIAL_FEE }],
//                         new: true
//                     }
//                 );

//                 if (updatedEntry) {
//                     updatedCount++;
//                     console.log(`✅ Entry ${entry.entryNumber} successfully updated to regular price - TIME'S UP!`);

//                     try {
//                         const playerEmails = [
//                             entry.player1Entry.email,
//                             entry.player2Entry?.email
//                         ].filter(Boolean);

//                         const previousAmount = entry.transactions?.find(
//                             (t: any) => t.transactionType === TransactionType.INITIAL_FEE
//                         )?.pendingAmount || 0;

//                         if (playerEmails.length > 0) {
//                             await transporter.sendMail({
//                                 from: `"${entry.event.tournament.name}" <${process.env.SMTP_USER}>`,
//                                 to: playerEmails.join(", "),
//                                 cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
//                                 subject: `⏰ Early Bird Rate Expired - Amount Updated | ${entry.event.tournament.name}`,
//                                 html: await render(
//                                     createElement(EarlyBirdExpiredEmail, {
//                                         entry: updatedEntry,
//                                         event: event,
//                                         tournament: entry.event.tournament,
//                                         previousAmount: previousAmount,
//                                         newAmount: regularPrice,
//                                         approvedDate: approvedDate || null,
//                                         expiryDate: expiryDate
//                                     })
//                                 ),
//                             });
//                             console.log(`📧 Sent expiry notification email for entry ${entry.entryNumber}`);
//                         }
//                     } catch (emailError) {
//                         console.error(`❌ Failed to send expiry email for entry ${entry.entryNumber}:`, emailError);
//                     }

//                     try {
//                         await logsModel.create({
//                             user: null,
//                             action: `Early bird expired for entry ${entry.entryNumber}`,
//                             metadata: {
//                                 entryNumber: entry.entryNumber,
//                                 entryId: entry._id,
//                                 approvedDate: approvedDate,
//                                 expiryDate: expiryDate,
//                                 minutesValid: 10,
//                                 previousAmount: entry.transactions?.find(
//                                     (t: any) => t.transactionType === TransactionType.INITIAL_FEE
//                                 )?.pendingAmount,
//                                 newAmount: regularPrice,
//                                 eventName: event.name,
//                                 tournamentName: event.tournament?.name,
//                                 expiredAt: new Date().toISOString()
//                             }
//                         });
//                     } catch (logError) {
//                         console.error("❌ Failed to create log for early bird expiry:", logError);
//                     }

//                     try {
//                         const populatedEntry = await Entry.findById(updatedEntry._id)
//                             .populate({
//                                 path: "event",
//                                 populate: { path: "tournament" }
//                             });

//                         if (populatedEntry) {
//                             const latestTransaction = populatedEntry.transactions?.[populatedEntry.transactions.length - 1];
//                             const pendingAmount = latestTransaction?.pendingAmount ?? regularPrice;
//                             const hasOverpayment = pendingAmount < 0;
//                             const totalExcess = hasOverpayment ? Math.abs(pendingAmount) : 0;

//                             const totalPaid = populatedEntry.transactions
//                                 ?.filter((t: any) => t.transactionType === "BALANCE_PAYMENT" && t.amountChanged > 0)
//                                 .reduce((sum: number, t: any) => sum + (t.amountChanged || 0), 0) || 0;

//                             const totalRefundAmount = populatedEntry.transactions
//                                 ?.filter((t: any) => t.transactionType === "REFUND_PAYMENT")
//                                 .reduce((sum: number, t: any) => sum + Math.abs(t.amountChanged), 0) || 0;

//                             const hasRefunds = totalRefundAmount > 0;

//                             pubsub.publish("ENTRY_CHANGED", {
//                                 entryChanged: {
//                                     type: "UPDATE",
//                                     entry: {
//                                         _id: populatedEntry._id,
//                                         dateUpdated: new Date(),
//                                         entryNumber: populatedEntry.entryNumber,
//                                         entryKey: populatedEntry.entryKey,
//                                         isEarlyBird: false,
//                                         currentStatus: EntryStatus.PAYMENT_PENDING,
//                                         pendingAmount: pendingAmount,
//                                         eventName: populatedEntry.event?.name,
//                                         tournamentName: populatedEntry.event?.tournament?.name,
//                                         playerList: {
//                                             player1Name: populatedEntry.player1Entry?.firstName + ' ' + populatedEntry.player1Entry?.lastName,
//                                             player2Name: populatedEntry.player2Entry ? populatedEntry.player2Entry.firstName + ' ' + populatedEntry.player2Entry.lastName : null
//                                         },
//                                         club: populatedEntry.club,
//                                         isInSoftware: populatedEntry.isInSoftware,
//                                         hasOverpayment: hasOverpayment,
//                                         totalExcess: totalExcess,
//                                         totalRefundAmount: totalRefundAmount,
//                                         hasRefunds: hasRefunds,
//                                         totalPaid: totalPaid,
//                                         latestPaymentAmount: 0,
//                                     }
//                                 }
//                             });
//                             console.log(`📢 Published entry change for ${populatedEntry.entryNumber} with amount ₱${pendingAmount}`);
//                         }
//                     } catch (pubsubError) {
//                         console.error("❌ Failed to publish entry change:", pubsubError);
//                     }
//                 }
//             } else {
//                 console.log(`⏳ Entry ${entry.entryNumber} - ${minutesUntilExpiry} minutes remaining for early bird rate`);
//             }
//         }

//         if (reminderMode) {
//             console.log(`✅ Early bird reminder check completed. Sent ${reminderCount} reminders.`);
//             return {
//                 success: true,
//                 updatedCount: 0,
//                 reminderCount: reminderCount
//             };
//         } else {
//             console.log(`✅ Early bird expiry check completed. Updated ${updatedCount} entries.`);
//             return {
//                 success: true,
//                 updatedCount: updatedCount
//             };
//         }

//     } catch (error) {
//         console.error("❌ Error in early bird expiry check:", error);
//         return {
//             success: false,
//             updatedCount: 0,
//             error: error
//         };
//     }
// };


// jobs/checkEarlyBirdExpiry.ts
import { addMinutes, isAfter, format, differenceInMinutes } from "date-fns"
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
        console.log(`🔍 Running early bird ${reminderMode ? 'reminder' : 'expiry'} check at:`, new Date().toISOString());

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

        console.log(`📋 Found ${entries.length} entries to check for early bird ${reminderMode ? 'reminders' : 'expiry'}`);

        let updatedCount = 0;
        let reminderCount = 0;
        const now = new Date();

        for (const entry of entries) {
            // Get the tournament's early bird payment deadline
            const tournament = entry.event.tournament as any;
            const earlyBirdPaymentEnd = tournament?.dates?.earlyBirdPaymentEnd
                ? new Date(tournament.dates.earlyBirdPaymentEnd)
                : null;

            // Use the stored expiry date (10 minutes from approval)
            const storedExpiryDate = new Date(entry.earlyBirdExpiryDate!);

            // The ACTUAL expiry date is the EARLIER of:
            // 1. The stored 10-minute expiry date
            // 2. The tournament's earlyBirdPaymentEnd date
            const actualExpiryDate = earlyBirdPaymentEnd && earlyBirdPaymentEnd < storedExpiryDate
                ? earlyBirdPaymentEnd
                : storedExpiryDate;

            const minutesUntilExpiry = differenceInMinutes(actualExpiryDate, now);

            const levelApprovedStatus = entry.statuses.find(
                (s: any) => s.status === "LEVEL_APPROVED"
            );
            const approvedDate = levelApprovedStatus ? new Date(levelApprovedStatus.date) : null;

            // Log for debugging
            console.log(`\n📝 Entry ${entry.entryNumber}:`);
            console.log(`   - Stored expiry (10min): ${format(storedExpiryDate, 'MMM dd, yyyy h:mm a')}`);
            if (earlyBirdPaymentEnd) {
                console.log(`   - Tournament earlyBirdPaymentEnd: ${format(earlyBirdPaymentEnd, 'MMM dd, yyyy h:mm a')}`);
            }
            console.log(`   - ACTUAL expiry: ${format(actualExpiryDate, 'MMM dd, yyyy h:mm a')}`);
            console.log(`   - Minutes until expiry: ${minutesUntilExpiry}`);

            // if (reminderMode) {
            //     // Send reminders at 5, 3, and 1 minutes before the ACTUAL expiry
            //     if (minutesUntilExpiry === 5 || minutesUntilExpiry === 3 || minutesUntilExpiry === 1) {
            //         console.log(`⚠️ REMINDER: Entry ${entry.entryNumber} - Only ${minutesUntilExpiry} minute${minutesUntilExpiry > 1 ? 's' : ''} left for early bird rate!`);
            //         reminderCount++;
            if (reminderMode) {
                console.log(`\n🔍 === REMINDER CHECK START [${new Date().toISOString()}] ===`);
                console.log(`📋 Processing entry: ${entry.entryNumber}`);

                const reminderExpiryDate = new Date(entry.earlyBirdExpiryDate!);
                const minutesUntilReminderExpiry = differenceInMinutes(reminderExpiryDate, now);

                console.log(`📅 Stored expiry (10min window): ${format(reminderExpiryDate, 'MMM dd, yyyy h:mm a')}`);
                console.log(`⏱️ Raw minutes until reminder expiry: ${minutesUntilReminderExpiry}`);
                console.log(`🎯 Checking if minutes === 5, 3, or 1: ${minutesUntilReminderExpiry === 5 || minutesUntilReminderExpiry === 3 || minutesUntilReminderExpiry === 1}`);

                // Log the exact minute values for debugging
                console.log(`   - Is 5? ${minutesUntilReminderExpiry === 5}`);
                console.log(`   - Is 3? ${minutesUntilReminderExpiry === 3}`);
                console.log(`   - Is 1? ${minutesUntilReminderExpiry === 1}`);

                if (minutesUntilReminderExpiry === 5 || minutesUntilReminderExpiry === 3 || minutesUntilReminderExpiry === 1) {
                    console.log(`🎯 REMINDER TRIGGERED at exactly ${minutesUntilReminderExpiry} minutes!`);
                    console.log(`📧 Attempting to send email...`);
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
                            console.log(`📨 Sending email to: ${playerEmails.join(", ")}`);
                            console.log(`📝 Email subject: ⏰ ${minutesUntilReminderExpiry} Minute Warning...`);

                            await transporter.sendMail({
                                from: `"${entry.event.tournament.name}" <${process.env.SMTP_USER}>`,
                                to: playerEmails.join(", "),
                                cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
                                subject: `⏰ ${minutesUntilReminderExpiry} Minute Warning: Early Bird Rate Expiring Soon | ${entry.event.tournament.name}`,
                                html: await render(
                                    createElement(EarlyBirdReminderEmail, {
                                        entry: entryForEmail,
                                        tournament: tournamentForEmail,
                                        minutesLeft: minutesUntilReminderExpiry,
                                        allEntries: allEntriesForEmail,
                                    })
                                ),
                            });
                            console.log(`✅ Email sent successfully for entry ${entry.entryNumber}`);
                        } else {
                            console.log(`❌ No valid email addresses for entry ${entry.entryNumber}`);
                        }
                    } catch (emailError) {
                        console.error(`❌ Failed to send email:`, emailError);
                    }
                } else {
                    console.log(`⏸️ No reminder triggered for entry ${entry.entryNumber} (minutes: ${minutesUntilReminderExpiry})`);
                }
                console.log(`=== END CHECK FOR ${entry.entryNumber} ===\n`);
                continue;
            }

            // EXPIRY MODE: Check if entry should expire
            // Entry expires if:
            // 1. The stored 10-minute expiry has passed, AND
            // 2. The tournament's earlyBirdPaymentEnd has passed (if it exists)
            const shouldExpire = isAfter(now, storedExpiryDate) &&
                (!earlyBirdPaymentEnd || isAfter(now, earlyBirdPaymentEnd));

            if (shouldExpire) {
                console.log(`⏰ Entry ${entry.entryNumber} early bird expired!`);
                console.log(`   Expired at: ${now.toISOString()}`);
                console.log(`   Reason: ${isAfter(now, storedExpiryDate) ? '10-minute window passed' : ''} ${(!earlyBirdPaymentEnd || isAfter(now, earlyBirdPaymentEnd)) ? 'and tournament early bird payment deadline passed' : ''}`);

                if (approvedDate) {
                    console.log(`   Approved at: ${approvedDate.toISOString()}`);
                }

                const event = await Event.findById(entry.event._id);
                if (!event) {
                    console.error(`❌ Event not found for entry ${entry.entryNumber}`);
                    continue;
                }

                const regularPrice = event.type === "DOUBLES"
                    ? (event.pricePerPlayer || 0) * 2
                    : (event.pricePerPlayer || 0);

                console.log(`💰 Entry ${entry.entryNumber} - Regular price: ₱${regularPrice}`);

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
                                reason: `Early bird period expired. Amount updated to regular price: ₱${regularPrice}`,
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
                    console.log(`✅ Entry ${entry.entryNumber} successfully updated to regular price`);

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
                                cc: [process.env.SMTP_USER, "development@c-one.ph"].join(", "),
                                subject: `⏰ Early Bird Rate Expired - Amount Updated | ${entry.event.tournament.name}`,
                                html: await render(
                                    createElement(EarlyBirdExpiredEmail, {
                                        entry: updatedEntry,
                                        event: event,
                                        tournament: entry.event.tournament,
                                        previousAmount: previousAmount,
                                        newAmount: regularPrice,
                                        approvedDate: approvedDate || null,
                                        expiryDate: actualExpiryDate
                                    })
                                ),
                            });
                            console.log(`📧 Sent expiry notification email for entry ${entry.entryNumber}`);
                        }
                    } catch (emailError) {
                        console.error(`❌ Failed to send expiry email for entry ${entry.entryNumber}:`, emailError);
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
                                expiredAt: new Date().toISOString()
                            }
                        });
                    } catch (logError) {
                        console.error("❌ Failed to create log for early bird expiry:", logError);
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
                            console.log(`📢 Published entry change for ${populatedEntry.entryNumber} with amount ₱${pendingAmount}`);
                        }
                    } catch (pubsubError) {
                        console.error("❌ Failed to publish entry change:", pubsubError);
                    }
                }
            } else if (isAfter(now, storedExpiryDate) && earlyBirdPaymentEnd && !isAfter(now, earlyBirdPaymentEnd)) {
                // This case: 10-minute window passed but tournament early bird deadline hasn't passed yet
                console.log(`⏳ Entry ${entry.entryNumber} - 10-minute window passed, but tournament early bird deadline (${format(earlyBirdPaymentEnd, 'MMM dd, yyyy h:mm a')}) hasn't passed yet. Keeping early bird rate.`);
            } else {
                console.log(`⏳ Entry ${entry.entryNumber} - ${minutesUntilExpiry} minutes remaining for early bird rate`);
            }
        }

        if (reminderMode) {
            console.log(`✅ Early bird reminder check completed. Sent ${reminderCount} reminders.`);
            return {
                success: true,
                updatedCount: 0,
                reminderCount: reminderCount
            };
        } else {
            console.log(`✅ Early bird expiry check completed. Updated ${updatedCount} entries.`);
            return {
                success: true,
                updatedCount: updatedCount
            };
        }

    } catch (error) {
        console.error("❌ Error in early bird expiry check:", error);
        return {
            success: false,
            updatedCount: 0,
            error: error
        };
    }
};