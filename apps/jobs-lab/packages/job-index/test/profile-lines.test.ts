import "./only-test-db"
import assert from "node:assert/strict"
import { after, test } from "node:test"
import { PrismaClient } from "@newrole/jobs-lab-db"
import { finalizeExpansion } from "../src/matching/query-expansion.schema"
import { publishIndexedMatches } from "../src/index/query"

const db = new PrismaClient()
const stamp = `lines${Date.now()}`

after(async () => {
  await db.user.deleteMany({ where: { email: { contains: stamp } } })
  await db.job.deleteMany({ where: { identityKey: { contains: stamp } } })
  await db.company.deleteMany({ where: { name: { contains: stamp } } })
  await db.$disconnect()
})

const expansion = finalizeExpansion(
  JSON.stringify({
    inputPhrase: "Head of Engineering",
    detectedLanguage: "en",
    canonicalRole: {
      titleEn: "Head of Engineering",
      titlePl: "Szef inżynierii",
      function: "engineering",
      seniority: "head",
      track: "management",
    },
    relatedTitles: [
      { title: "Head of Engineering", lang: "en", relation: "equivalent", weight: 1 },
      { title: "Director of Engineering", lang: "en", relation: "equivalent", weight: 0.9 },
      { title: "VP Engineering", lang: "en", relation: "adjacent", weight: 0.8 },
    ],
    seniorityVariants: [],
    synonyms: { en: [], pl: [] },
    signalKeywords: [],
    exclusions: { titleKeywords: [], descriptionKeywords: [], rationale: "" },
    webQueries: ["head of engineering"],
  }),
  { phrase: "Head of Engineering" }
)

test("a profile-ranked match stores its fit lines", async () => {
  const company = await db.company.create({
    data: { name: `Acme ${stamp}`, normalizedName: `acme-${stamp}` },
  })
  const key = `${stamp}-1`
  const job = await db.job.create({
    data: {
      companyId: company.id,
      sourceType: "LEVER",
      title: "Head of Engineering",
      normalizedTitle: "head of engineering",
      summary: "Head of Engineering",
      descriptionText: "Lead engineering teams in Warsaw. Kafka and Kubernetes.",
      locationText: "Warszawa, Polska",
      countryCode: "PL",
      isTechRole: true,
      classifiedAt: new Date(),
      originalUrl: `https://example.com/jobs/${key}`,
      canonicalUrl: `https://example.com/jobs/${key}`,
      contentHash: `hash-${key}`,
      identityKey: key,
      fingerprint: `fp-${key}`,
    },
  })
  const user = await db.user.create({
    data: { email: `${stamp}@example.com`, role: "USER", locale: "en" },
  })
  await db.candidateProfile.create({
    data: {
      userId: user.id,
      currentTitle: "Head of Engineering",
      seniority: "head",
      skills: ["Kafka", "Kubernetes"],
      homeCity: "Warszawa",
    },
  })
  const search = await db.savedSearch.create({
    data: {
      userId: user.id,
      name: "Head of Engineering",
      phrase: "Head of Engineering",
      workMode: "ANY",
      targetTitles: [],
      includedKeywords: [],
      excludedKeywords: [],
      seniority: [],
    },
  })
  const run = await db.searchRun.create({
    data: { savedSearchId: search.id, status: "RUNNING", phase: "matching", progress: 50 },
  })
  await publishIndexedMatches({
    searchRunId: run.id,
    savedSearchId: search.id,
    expansion,
    now: new Date(),
    llm: null,
  })
  const match = await db.jobMatch.findFirst({ where: { searchRunId: run.id, jobId: job.id } })
  assert.ok(match, "the offer is matched")
  const profile = (match.scoreBreakdown as { profile?: { lines?: unknown } }).profile
  assert.ok(Array.isArray(profile?.lines), "profile.lines is stored")
  const lines = profile.lines as { kind: string; text: string }[]
  assert.ok(lines.length > 0)
  for (const line of lines) {
    assert.ok(line.kind === "ok" || line.kind === "warn")
    assert.equal(typeof line.text, "string")
  }
})
