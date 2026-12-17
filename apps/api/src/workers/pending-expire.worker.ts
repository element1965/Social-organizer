import type { Job } from 'bullmq';
import { getDb } from '@so/db';
import { expirePendingRequests } from '../services/connection-request.service.js';

/**
 * Every 15 minutes: unconfirmed connection requests older than 24 hours are deleted, so they leave every
 * feed and badge and never block a new request. Reads already ignore them in between (livePendingWhere).
 */
export async function processPendingExpire(_job: Job): Promise<void> {
  const removed = await expirePendingRequests(getDb());
  if (removed > 0) console.log(`[Pending Expire] Deleted ${removed} expired requests`);
}
