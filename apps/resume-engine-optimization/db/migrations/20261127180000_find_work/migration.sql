-- "Find work": offer searches take their candidates from the jobs lab's offer index
-- (src/server/offer-search/run.ts). Additive: new nullable columns, and one with a default.
ALTER TABLE "OfferSearch" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'web';
ALTER TABLE "OfferSearch" ADD COLUMN "labRunId" TEXT;

ALTER TABLE "OfferSearchResult" ADD COLUMN "labScore" INTEGER;
ALTER TABLE "OfferSearchResult" ADD COLUMN "labBand" TEXT;
ALTER TABLE "OfferSearchResult" ADD COLUMN "labLines" JSONB;
ALTER TABLE "OfferSearchResult" ADD COLUMN "labReason" TEXT;
ALTER TABLE "OfferSearchResult" ADD COLUMN "payListed" BOOLEAN;
ALTER TABLE "OfferSearchResult" ADD COLUMN "labStatus" TEXT;
