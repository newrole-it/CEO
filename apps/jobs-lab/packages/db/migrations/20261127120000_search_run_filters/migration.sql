-- The filters newrole.it's search API received for a run. Adds a nullable column only.
-- AlterTable
ALTER TABLE "SearchRun" ADD COLUMN     "filters" JSONB;
