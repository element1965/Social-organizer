-- The in-app guide for newcomers has two routes (an empty network; the first confirmed connection). When a route
-- was finished or skipped is kept on the server, so it does not start again on another device. null = not shown yet.
-- Everyone who has an account now counts as having seen both: the default fills the existing rows in the same
-- statement and is dropped at once, so accounts created later start with null.
-- Apply before the new API is deployed. The old API and the old web ignore these columns.
ALTER TABLE "users"
  ADD COLUMN "guideStartSeenAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "guideJoinedSeenAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "users"
  ALTER COLUMN "guideStartSeenAt" DROP DEFAULT,
  ALTER COLUMN "guideJoinedSeenAt" DROP DEFAULT;
