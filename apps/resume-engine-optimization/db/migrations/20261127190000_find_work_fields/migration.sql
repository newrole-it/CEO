-- "Find work": two more of the jobs lab's fields per link (src/server/job-search/client.ts
-- LabMatch firstSeenAt, viaIntermediary), for the table's date and intermediary mark.
-- Additive: new nullable columns.
ALTER TABLE "OfferSearchResult" ADD COLUMN "labFirstSeenAt" TIMESTAMP(3);
ALTER TABLE "OfferSearchResult" ADD COLUMN "viaIntermediary" BOOLEAN;
