import assert from "node:assert/strict"
import { test } from "node:test"
import { canonicalApplyUrl, linkedInJobId } from "../src/server/apply-list/linkedin"

test("every LinkedIn address of an offer gives one", () => {
  const want = "https://www.linkedin.com/jobs/view/3912345678/"
  for (const url of [
    "https://www.linkedin.com/jobs/view/3912345678/",
    "https://pl.linkedin.com/jobs/view/3912345678?trk=x",
    "https://www.linkedin.com/jobs/view/backend-developer-at-acme-3912345678/",
    "https://www.linkedin.com/jobs/search/?currentJobId=3912345678&keywords=go",
    "https://www.linkedin.com/jobs/search-results/?currentJobId=3912345678",
    "https://www.linkedin.com/jobs/collections/recommended/?currentJobId=3912345678",
  ]) {
    assert.equal(canonicalApplyUrl(url), want, url)
  }
})

test("other addresses stay as they are", () => {
  assert.equal(linkedInJobId("https://www.linkedin.com/jobs/search/"), null)
  assert.equal(linkedInJobId("https://justjoin.it/job-offer/1?currentJobId=5"), null)
  assert.equal(
    canonicalApplyUrl("https://justjoin.it/job-offer/x"),
    "https://justjoin.it/job-offer/x"
  )
  assert.equal(
    canonicalApplyUrl("https://www.linkedin.com/feed/"),
    "https://www.linkedin.com/feed/"
  )
})
