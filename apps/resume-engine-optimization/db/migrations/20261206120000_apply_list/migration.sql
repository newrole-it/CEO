-- The apply list: ticked offers from job boards wait here for a tailored CV. Additive: one new
-- nullable column and its index.
ALTER TABLE "UserOffer" ADD COLUMN "applyListAt" TIMESTAMP(3);

CREATE INDEX "UserOffer_userId_applyListAt_idx" ON "UserOffer"("userId", "applyListAt");
