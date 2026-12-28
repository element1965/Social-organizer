-- History of notifications and of one Need. Additive: the running API and web ignore all of it.
-- Apply before the new API is deployed. Going back to the old API is safe until an author removes the chat link of a
-- closed Need: the old Prisma client expects "chatLink" to be filled.
--
-- Can be dropped in a later release, once the previous API version is gone (nothing reads or writes them any more):
--   tables  collection_complaints, collection_reviews (with its partial index collection_reviews_one_open_idx),
--           collection_review_votes
--   enums   "ComplaintReason", "ReviewStatus", "ReviewAnswer"
--   columns users."hideContacts", users."complaintStrikes", users."complaintBanUntil", collections."blockReason"
--   index   notifications_expiresAt_idx, after checking on production that nothing uses it (pg_stat_user_indexes):
--           on test data the hourly clean-up used notifications_status_type_expiresAt_idx

-- The author may remove the link of the participants' chat from a closed Need
ALTER TABLE "collections"
  ALTER COLUMN "chatLink" DROP NOT NULL,
  ADD COLUMN "wavesIncomplete" BOOLEAN;

ALTER TABLE "notifications" ADD COLUMN "openedAt" TIMESTAMP(3);

CREATE TABLE "collection_cycles" (
    "id" TEXT NOT NULL,
    "collectionId" TEXT NOT NULL,
    "cycleNumber" INTEGER NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3) NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "participantCount" INTEGER NOT NULL,

    CONSTRAINT "collection_cycles_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "collection_cycles_collectionId_cycleNumber_key" ON "collection_cycles"("collectionId", "cycleNumber");
ALTER TABLE "collection_cycles" ADD CONSTRAINT "collection_cycles_collectionId_fkey"
  FOREIGN KEY ("collectionId") REFERENCES "collections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "notifications_status_type_expiresAt_idx" ON "notifications"("status", "type", "expiresAt");

-- Entries whose status shows a real reaction: the same condition as recordSent in notify-routing.service.ts.
-- READ on a closed Need with the closing time as its own means that the closing marked it, not the person.
-- An active Participation counts for the request entries only: a closing notice is not opened by having taken part.
-- Safe to run again.
UPDATE "notifications" n
SET "openedAt" = CASE
  WHEN n."status" IN ('DISMISSED', 'RESPONDED')
    OR (n."status" = 'READ' AND (c."status" NOT IN ('CLOSED', 'CANCELLED') OR n."updatedAt" <> c."updatedAt"))
    THEN n."updatedAt"
  ELSE GREATEST(n."createdAt", (
    SELECT min(o."createdAt") FROM "obligations" o
    WHERE o."collectionId" = n."collectionId" AND o."userId" = n."userId" AND o."unsubscribedAt" IS NULL
  ))
END
FROM "collections" c
WHERE c."id" = n."collectionId" AND n."openedAt" IS NULL
  AND (
    n."status" IN ('DISMISSED', 'RESPONDED')
    OR (n."status" = 'READ' AND (c."status" NOT IN ('CLOSED', 'CANCELLED') OR n."updatedAt" <> c."updatedAt"))
    OR (n."type" IN ('NEW_COLLECTION', 'RE_NOTIFY', 'SPECIAL_AUTHOR', 'SPECIAL_DEVELOPER') AND EXISTS (
      SELECT 1 FROM "obligations" o
      WHERE o."collectionId" = n."collectionId" AND o."userId" = n."userId" AND o."unsubscribedAt" IS NULL
    ))
  );

-- Request entries of a closed Need used to be deleted after a week, so its waves can no longer be counted.
-- Written in SQL on purpose: "updatedAt" stays as it is.
UPDATE "collections" SET "wavesIncomplete" = true WHERE "status" IN ('CLOSED', 'CANCELLED') AND "wavesIncomplete" IS NULL;
