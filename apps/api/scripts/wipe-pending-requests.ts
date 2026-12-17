// Rollout of one-time invites (2026-12-17): unconfirmed connection requests made under the old rules are dropped.
// Run from apps/api:
//   pnpm exec tsx --env-file=.env scripts/wipe-pending-requests.ts          dry run: counts only
//   pnpm exec tsx --env-file=.env scripts/wipe-pending-requests.ts --apply  deletes every PENDING request
// Answered rows (ACCEPTED, REJECTED, CANCELLED) and connections are never touched.
import { getDb } from '@so/db';

const apply = process.argv.includes('--apply');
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
  console.log(apply ? 'Mode: APPLY (PENDING rows will be deleted)' : 'Mode: dry run (add --apply to delete)');

  const groups = await db.pendingConnection.groupBy({
    by: ['source', 'status'],
    _count: { _all: true },
    orderBy: [{ status: 'asc' }, { source: 'asc' }],
  });
  console.log('\nRequests by source and status:');
  for (const group of groups) {
    console.log(`  ${(group.status).padEnd(10)} ${(group.source ?? '(none)').padEnd(10)} ${group._count._all}`);
  }
  const pending = groups.filter((group) => group.status === 'PENDING').reduce((sum, group) => sum + group._count._all, 0);
  console.log(`\nPENDING in total: ${pending}`);

  if (!apply) {
    console.log('Nothing deleted.');
  } else {
    const res = await db.pendingConnection.deleteMany({ where: { status: 'PENDING' } });
    console.log(`Deleted ${res.count} PENDING requests.`);
  }
} finally {
  await db.$disconnect();
}
