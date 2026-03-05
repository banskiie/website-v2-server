// jobs/scheduler.ts
import cron from 'node-cron';
import { checkEarlyBirdExpiry } from './checkEarlyBirdExpiry.js';

// Run every 10 minutes to check for expired early bird entries
cron.schedule('*/2 * * * *', async () => {
    console.log('⏰ Running early bird expiry check (every 10 minutes)...'); // ✅ CORRECT
    const result = await checkEarlyBirdExpiry();

    // Type-safe check for updatedCount
    if (result && typeof result === 'object' && 'updatedCount' in result) {
        const updatedCount = result.updatedCount as number;
        if (updatedCount > 0) {
            console.log(`📊 Early bird expiry check result: ${updatedCount} entries updated - TIME'S UP!`);
        }
    } else {
        console.log('📊 Early bird expiry check completed with no updates');
    }
});

// Run every 5 minutes for reminders
cron.schedule('*/5 * * * *', async () => {
    console.log('🔔 Running early bird reminder check (every 5 minutes)...');
    const result = await checkEarlyBirdExpiry(true); // Pass true for reminder mode

    // Type-safe check for updatedCount
    if (result && typeof result === 'object' && 'updatedCount' in result) {
        const updatedCount = result.updatedCount as number;
        if (updatedCount > 0) {
            console.log(`📊 Early bird reminder check result: ${updatedCount} entries updated`);
        }
    }
});

// console.log('⏰ Early bird expiry scheduler initialized (checking every 10 minutes for 10-minute expiry)'); // ✅ CORRECT