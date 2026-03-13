import cron from 'node-cron';
import { checkEarlyBirdExpiry } from './checkEarlyBirdExpiry.js';

cron.schedule('0 * * * *', async () => {
    const result = await checkEarlyBirdExpiry();

    if (result && typeof result === 'object' && 'updatedCount' in result) {
        const updatedCount = result.updatedCount as number;
        if (updatedCount > 0) {
        }
    }
});

cron.schedule('*/30 * * * *', async () => {
    const result = await checkEarlyBirdExpiry(true);

    if (result && typeof result === 'object' && 'updatedCount' in result) {
        const updatedCount = result.updatedCount as number;
        if (updatedCount > 0) {
        }
    }
});

// console.log('Early bird expiry scheduler initialized (checking every hour for 3-day expiry at 11:59 PM)');