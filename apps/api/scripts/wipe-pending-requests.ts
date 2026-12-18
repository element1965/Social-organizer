// Rollout of one-time invites (2026-12-17): unconfirmed connection requests made under the old rules.
// Run from apps/api:
//   pnpm exec tsx --env-file=.env scripts/wipe-pending-requests.ts                dry run: counts only
//   pnpm exec tsx --env-file=.env scripts/wipe-pending-requests.ts --apply        deletes PENDING requests older
//                                                                                 than 24 h (already hidden)
//   pnpm exec tsx --env-file=.env scripts/wipe-pending-requests.ts --apply --all  also deletes fresh ones
// Expired rows are also the senders' 7-day cooldown traces (EXPIRED_REQUEST_COOLDOWN_DAYS): deleting them lets
// those senders ask again at once. Answered rows (ACCEPTED, REJECTED, CANCELLED) and connections are never touched.
import { getDb } from '@so/db';
import { countPendingByAge, wipePendingRequests } from '../src/services/pending-wipe.service.js';

const apply = process.argv.includes('--apply');
const all = process.argv.includes('--all');
const db = getDb();

try {
  const host = (() => {
    try {
      return new URL(process.env.DATABASE_URL ?? '').hostname || 'unknown';
    } catch {
      return 'unknown';
    }
  })();
  console.log(`Database host: ${host}`);
  const scope = all ? 'all' : 'expired';
  console.log(apply
    ? `Mode: APPLY (${all ? 'every PENDING request, fresh ones too' : 'PENDING requests older than 24 h'} will be deleted)`
    : 'Mode: dry run (add --apply to delete expired requests, --apply --all to delete fresh ones too)');

  const groups = await db.pendingConnection.groupBy({
    by: ['source', 'status'],
    _count: { _all: true },
    orderBy: [{ status: 'asc' }, { source: 'asc' }],
  });
  console.log('\nRequests by source and status:');
  for (const group of groups) {
    console.log(`  ${(group.status).padEnd(10)} ${(group.source ?? '(none)').padEnd(10)} ${group._count._all}`);
  }
  const { expired, fresh } = await countPendingByAge(db);
  console.log(`\nPENDING older than 24 h (hidden, deleted by --apply): ${expired}`);
  console.log(`PENDING younger than 24 h (still waiting, deleted only with --all): ${fresh}`);

  if (!apply) {
    console.log('Nothing deleted.');
  } else {
    const count = await wipePendingRequests(db, scope);
    console.log(`Deleted ${count} PENDING requests.`);
  }
} finally {
  await db.$disconnect();
}
