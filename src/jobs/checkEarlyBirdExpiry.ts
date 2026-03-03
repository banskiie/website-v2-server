// jobs/checkEarlyBirdExpiry.ts
import { addMinutes, isAfter, format, differenceInMinutes } from "date-fns"
import Entry from "../models/entry.model.js"
import Event from "../models/event.model.js"
import { TransactionType, EntryStatus } from "../types/entry.interface.js"
import logsModel from "../models/logs.model.js"
import { pubsub } from "../conf/pubsub.js"

interface EarlyBirdExpiryResult {
    success: boolean;
    updatedCount: number;
    reminderCount?: number;
    error?: any;
}

export const checkEarlyBirdExpiry = async (reminderMode: boolean = false): Promise<EarlyBirdExpiryResult> => {
    try {
        console.log(`🔍 Running early bird ${reminderMode ? 'reminder' : 'expiry'} check at:`, new Date().toISOString());

        // Find all entries that:
        // 1. Are still marked as early bird
        // 2. Have LEVEL_APPROVED status
        // 3. Are in PAYMENT_PENDING status (haven't paid yet)
        // 4. Have an earlyBirdExpiryDate set (meaning they were approved with early bird rate)
        const query: any = {
            isEarlyBird: true,
            earlyBirdExpiryDate: { $ne: null }, // Only entries that have an expiry date set
            statuses: {
                $elemMatch: {
                    status: "LEVEL_APPROVED"
                }
            }
        };

        // If in reminder mode, only check entries that haven't expired yet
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
            // Use the stored expiry date instead of calculating it
            const expiryDate = new Date(entry.earlyBirdExpiryDate!);

            const minutesUntilExpiry = differenceInMinutes(expiryDate, now);

            const levelApprovedStatus = entry.statuses.find(
                (s: any) => s.status === "LEVEL_APPROVED"
            );
            const approvedDate = levelApprovedStatus ? new Date(levelApprovedStatus.date) : null;

            if (reminderMode) {
                if (minutesUntilExpiry === 5 || minutesUntilExpiry === 3 || minutesUntilExpiry === 1) {
                    console.log(`⚠️ REMINDER: Entry ${entry.entryNumber} - Only ${minutesUntilExpiry} minute${minutesUntilExpiry > 1 ? 's' : ''} left for early bird rate!`);
                    reminderCount++;

                    // TODO: Send reminder email/SMS here
                    // You can implement reminder logic here

                }
                continue
            }

            // EXPIRY MODE: Check if expired (after 10 minutes)
            if (isAfter(now, expiryDate)) {
                console.log(`⏰ Entry ${entry.entryNumber} early bird expired!`);
                console.log(`   ⏰ TIME'S UP! Expired at: ${expiryDate.toISOString()}`);
                if (approvedDate) {
                    console.log(`   Approved at: ${approvedDate.toISOString()}`);
                }

                // Get the event to calculate regular price
                const event = await Event.findById(entry.event._id);
                if (!event) {
                    console.error(`❌ Event not found for entry ${entry.entryNumber}`);
                    continue;
                }

                // Calculate regular price
                const regularPrice = event.type === "DOUBLES"
                    ? (event.pricePerPlayer || 0) * 2
                    : (event.pricePerPlayer || 0);

                console.log(`💰 Entry ${entry.entryNumber} - Regular price: ₱${regularPrice}`);

                // Update the entry
                const updatedEntry = await Entry.findByIdAndUpdate(
                    entry._id,
                    {
                        $set: {
                            isEarlyBird: false,
                            "transactions.$[elem].pendingAmount": regularPrice,
                            earlyBirdExpiryDate: null // Clear the expiry date
                        },
                        $push: {
                            statuses: {
                                status: EntryStatus.PAYMENT_PENDING,
                                date: new Date(),
                                reason: `⏰ TIME'S UP! Early bird period expired after 10 minutes. Amount updated to regular price: ₱${regularPrice}`,
                                by: null // System-generated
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
                    console.log(`✅ Entry ${entry.entryNumber} successfully updated to regular price - TIME'S UP!`);

                    try {
                        await logsModel.create({
                            user: null,
                            action: `⏰ TIME'S UP! Early bird expired for entry ${entry.entryNumber}`,
                            metadata: {
                                entryNumber: entry.entryNumber,
                                entryId: entry._id,
                                approvedDate: approvedDate,
                                expiryDate: expiryDate,
                                minutesValid: 10,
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
                        pubsub.publish("ENTRY_CHANGED", {
                            entryChanged: {
                                type: "UPDATE",
                                entry: {
                                    _id: updatedEntry._id,
                                    dateUpdated: new Date(),
                                    entryNumber: updatedEntry.entryNumber,
                                    entryKey: updatedEntry.entryKey,
                                    isEarlyBird: false,
                                    currentStatus: EntryStatus.PAYMENT_PENDING,
                                    pendingAmount: regularPrice,  // ← Make sure this is included
                                    // Add other fields your UI might need:
                                    eventName: updatedEntry.event?.name,
                                    tournamentName: updatedEntry.event?.tournament?.name,
                                    playerList: {
                                        player1Name: updatedEntry.player1Entry?.firstName + ' ' + updatedEntry.player1Entry?.lastName,
                                        player2Name: updatedEntry.player2Entry ? updatedEntry.player2Entry.firstName + ' ' + updatedEntry.player2Entry.lastName : null
                                    },
                                    club: updatedEntry.club,
                                    isInSoftware: updatedEntry.isInSoftware,
                                }
                            }
                        });
                        console.log(`📢 Published entry change for ${entry.entryNumber}`);
                    } catch (pubsubError) {
                        console.error("❌ Failed to publish entry change:", pubsubError);
                    }
                }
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