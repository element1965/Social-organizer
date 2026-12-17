-- A connection request sent from a Need page keeps the Need, so the connection the author confirms
-- records it (connections.viaCollectionId), as the instant Need connection did before. No FK.
ALTER TABLE "pending_connections" ADD COLUMN "viaCollectionId" TEXT;
