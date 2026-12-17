import "./only-test-db"
import assert from "node:assert/strict"
import { after, test } from "node:test"
import { PrismaClient } from "@prisma/client"
import { pgAdapter } from "../db/client"
import {
  addToApplyList,
  listApplyList,
  removeFromApplyList,
  setApplyText,
  tailorAnyway,
} from "../src/server/apply-list/service"
import { createApiToken } from "../src/server/auth/api-tokens"
import { cvOfListedOffer, cvOfOwnOffer } from "../src/server/apply-list/service"
import { DELETE, GET, POST } from "../src/app/api/ext/apply-list/route"
import { CV_TAILOR } from "../src/server/queue/enqueue"

/**
 * The apply list's intake and list (src/server/apply-list/service.ts): a ticked offer becomes the
 * person's offer and a queued CV_TAILOR task; no page is read.
 */

const db = new PrismaClient({ adapter: pgAdapter() })
const stamp = `apply${Date.now()}`
const userIds: number[] = []

after(async () => {
  for (const userId of userIds) {
    await db.backgroundTask.deleteMany({
      where: { type: CV_TAILOR, AND: [{ payload: { path: ["userId"], equals: userId } }] },
    })
  }
  await db.user.deleteMany({ where: { email: { contains: stamp } } })
  await db.job.deleteMany({ where: { originalUrl: { contains: stamp } } })
  await db.company.deleteMany({ where: { name: { contains: stamp } } })
  await db.$disconnect()
})

let counter = 0

async function makeUser() {
  counter += 1
  const user = await db.user.create({
    data: { email: `u${counter}-${stamp}@example.com`, role: "USER" },
  })
  userIds.push(user.id)
  return user
}

async function makeJob(companyName: string, title: string) {
  counter += 1
  const key = `${stamp}-${counter}`
  const company = await db.company.create({
    data: { name: companyName, normalizedName: `co-${key}` },
  })
  return db.job.create({
    data: {
      companyId: company.id,
      sourceType: "LEVER",
      title,
      normalizedTitle: title.toLowerCase(),
      summary: "",
      descriptionText: "",
      originalUrl: `https://example.com/jobs/${key}`,
      canonicalUrl: `https://example.com/jobs/${key}`,
      contentHash: `hash-${key}`,
      identityKey: `job-${key}`,
      fingerprint: `fp-${key}`,
    },
  })
}

async function tasksOf(userId: number) {
  return db.backgroundTask.findMany({
    where: { type: CV_TAILOR, AND: [{ payload: { path: ["userId"], equals: userId } }] },
  })
}

async function makeCv(userId: number, jobId: string, company: string, title: string) {
  return db.cvDocument.create({
    data: {
      userId,
      title: `CV ${company}`,
      jobId,
      docType: "CV",
      targetCompany: company,
      targetTitle: title,
    },
  })
}

test("a board link with card data becomes an offer and a queued task", async () => {
  const user = await makeUser()
  const [answer] = await addToApplyList(
    user.id,
    [
      {
        url: `https://justjoin.it/job-offer/${stamp}-x`,
        company: `Acme ${stamp}`,
        title: "Backend Developer",
      },
    ],
    "pl"
  )
  assert.equal(answer.code, "queued")
  assert.ok(answer.jobId)
  const offers = await db.userOffer.findMany({ where: { userId: user.id } })
  assert.equal(offers.length, 1)
  assert.ok(offers[0].applyListAt)
  assert.equal((await tasksOf(user.id)).length, 1)
})

test("the same item twice", async () => {
  const user = await makeUser()
  const item = {
    url: `https://justjoin.it/job-offer/${stamp}-twice`,
    company: `Twice ${stamp}`,
    title: "Backend Developer",
  }
  const [first] = await addToApplyList(user.id, [item], "pl")
  const [second] = await addToApplyList(user.id, [item], "pl")
  assert.equal(first.code, "queued")
  assert.equal(second.code, "queued")
  assert.equal(await db.userOffer.count({ where: { userId: user.id } }), 1)
  assert.equal((await tasksOf(user.id)).length, 1)
  const cv = await makeCv(user.id, first.jobId!, `Twice ${stamp}`, "Backend Developer")
  const [third] = await addToApplyList(user.id, [item], "pl")
  assert.equal(third.code, "ready")
  assert.equal(third.cvId, cv.id)
})

test("linkedin without text needs text, with text is queued", async () => {
  const user = await makeUser()
  const url = `https://www.linkedin.com/jobs/view/${Date.now()}${stamp}/`
  const [answer] = await addToApplyList(
    user.id,
    [{ url, company: `Lin ${stamp}`, title: "Data Engineer" }],
    "en"
  )
  assert.equal(answer.code, "needs-text")
  assert.equal((await tasksOf(user.id)).length, 0)
  assert.deepEqual(await setApplyText(user.id, url, "x".repeat(50), "en"), { code: "too-short" })
  const queued = await setApplyText(user.id, url, "Requirements and duties. ".repeat(20), "en")
  assert.equal(queued.code, "queued")
  assert.equal(queued.jobId, answer.jobId)
  assert.equal((await tasksOf(user.id)).length, 1)
  assert.deepEqual(await setApplyText(user.id, "https://example.com/none", "y".repeat(300), "en"), {
    code: "not-on-list",
  })
})

test("same company and role elsewhere is maybe-ready", async () => {
  const user = await makeUser()
  const company = `Acme ${stamp}m`
  const other = await makeJob(company, "Senior Backend Developer")
  const cv = await makeCv(user.id, other.id, company, "Senior Backend Developer")
  const [answer] = await addToApplyList(
    user.id,
    [
      {
        url: `https://theprotocol.it/szczegoly/praca/${stamp}-maybe`,
        company,
        title: "Senior Backend Developer",
      },
    ],
    "pl"
  )
  assert.equal(answer.code, "maybe-ready")
  assert.equal(answer.cvId, cv.id)
  assert.equal((await tasksOf(user.id)).length, 0)
  const [row] = await listApplyList(user.id)
  assert.equal(row.state, "maybe-ready")
  assert.equal(row.maybeCvId, cv.id)
  assert.deepEqual(await tailorAnyway(user.id, answer.jobId!, "pl"), { code: "queued" })
  assert.equal((await tasksOf(user.id)).length, 1)
  assert.deepEqual(await tailorAnyway(user.id, other.id, "pl"), { code: "not-on-list" })
})

test("applied offer", async () => {
  const user = await makeUser()
  const item = {
    url: `https://justjoin.it/job-offer/${stamp}-applied`,
    company: `Applied ${stamp}`,
    title: "Backend Developer",
  }
  const [first] = await addToApplyList(user.id, [item], "pl")
  await db.application.create({
    data: { userId: user.id, jobId: first.jobId, company: item.company, title: item.title },
  })
  const [second] = await addToApplyList(user.id, [item], "pl")
  assert.equal(second.code, "applied")
  assert.deepEqual(await listApplyList(user.id), [])
})

test("remove keeps the offer", async () => {
  const user = await makeUser()
  const [answer] = await addToApplyList(
    user.id,
    [{ url: `https://justjoin.it/job-offer/${stamp}-rm`, company: `Rm ${stamp}`, title: "Dev" }],
    "pl"
  )
  assert.equal((await tasksOf(user.id)).length, 1)
  await removeFromApplyList(user.id, answer.jobId!)
  const offer = await db.userOffer.findUniqueOrThrow({
    where: { userId_jobId: { userId: user.id, jobId: answer.jobId! } },
  })
  assert.equal(offer.applyListAt, null)
  assert.equal((await tasksOf(user.id)).length, 0)
})

test("missing company or title on an unknown link is invalid", async () => {
  const user = await makeUser()
  const answers = await addToApplyList(
    user.id,
    [
      { url: `https://justjoin.it/job-offer/${stamp}-bare` },
      { url: `https://justjoin.it/job-offer/${stamp}-half`, company: "Only company" },
      { url: "not a link" },
    ],
    "pl"
  )
  assert.deepEqual(
    answers.map((answer) => answer.code),
    ["invalid", "invalid", "invalid"]
  )
  assert.equal(await db.userOffer.count({ where: { userId: user.id } }), 0)
})

test("the text of the opened page starts a board offer that waited for it", async () => {
  const user = await makeUser()
  const url = `https://theprotocol.it/praca/${stamp}-opened,oferta,1`
  const [added] = await addToApplyList(
    user.id,
    [{ url, company: `Opened ${stamp}`, title: "Architect" }],
    "pl"
  )
  await db.backgroundTask.updateMany({
    where: { type: CV_TAILOR, AND: [{ payload: { path: ["jobId"], equals: added.jobId! } }] },
    data: { status: "DEAD", lastError: "needs-text" },
  })
  assert.deepEqual(await setApplyText(user.id, url, "too short", "pl"), { code: "too-short" })
  const answer = await setApplyText(user.id, `${url}?s=1&searchId=x`, "Duties. ".repeat(40), "pl")
  assert.deepEqual(answer, { code: "queued", jobId: added.jobId })
  const offer = await db.userOffer.findUniqueOrThrow({
    where: { userId_jobId: { userId: user.id, jobId: added.jobId! } },
  })
  assert.equal(offer.textOrigin, "pasted")
  const [row] = await listApplyList(user.id)
  assert.equal(row.state, "waiting")
})

test("listApplyList states", async () => {
  const user = await makeUser()
  const add = async (slug: string, url?: string) => {
    const [answer] = await addToApplyList(
      user.id,
      [
        {
          url: url ?? `https://justjoin.it/job-offer/${stamp}-${slug}`,
          company: `L${slug} ${stamp}`,
          title: `Role ${slug}`,
        },
      ],
      "pl"
    )
    return answer.jobId!
  }
  const waiting = await add("waiting")
  const failed = await add("failed")
  const ready = await add("ready")
  const refused = await add("refused")
  await db.backgroundTask.updateMany({
    where: {
      type: CV_TAILOR,
      AND: [
        { payload: { path: ["userId"], equals: user.id } },
        { payload: { path: ["jobId"], equals: refused } },
      ],
    },
    data: { status: "DEAD", lastError: "needs-text" },
  })
  const needsText = await add(
    "needs",
    `https://www.linkedin.com/jobs/view/${Date.now()}${stamp}-l/`
  )
  await db.backgroundTask.updateMany({
    where: {
      type: CV_TAILOR,
      AND: [
        { payload: { path: ["userId"], equals: user.id } },
        { payload: { path: ["jobId"], equals: failed } },
      ],
    },
    data: { status: "DEAD", lastError: "no-base" },
  })
  const cv = await makeCv(user.id, ready, `Lready ${stamp}`, "Role ready")
  const rows = new Map((await listApplyList(user.id)).map((row) => [row.jobId, row]))
  assert.equal(rows.size, 5)
  // a board that refused the app: the offer waits for the page's text, it did not fail
  assert.equal(rows.get(refused)?.state, "needs-text")
  assert.equal(rows.get(refused)?.error, null)
  assert.equal(rows.get(waiting)?.state, "waiting")
  assert.equal(rows.get(failed)?.state, "failed")
  assert.equal(rows.get(failed)?.error, "no-base")
  assert.equal(rows.get(ready)?.state, "ready")
  assert.equal(rows.get(ready)?.cvId, cv.id)
  assert.equal(rows.get(needsText)?.state, "needs-text")
})

test("two LinkedIn shapes of one offer are one offer and one task", async () => {
  const user = await makeUser()
  const id = `${Date.now()}${counter}`
  const card = { company: `Shape ${stamp}`, title: "Data Engineer", text: "Duties. ".repeat(40) }
  const answers = await addToApplyList(
    user.id,
    [
      { url: `https://www.linkedin.com/jobs/view/${id}/`, ...card },
      {
        url: `https://www.linkedin.com/jobs/search/?currentJobId=${id}&keywords=${stamp}`,
        ...card,
      },
    ],
    "pl"
  )
  assert.deepEqual(
    answers.map((answer) => answer.code),
    ["queued", "queued"]
  )
  assert.equal(answers[0].jobId, answers[1].jobId)
  assert.equal(await db.userOffer.count({ where: { userId: user.id } }), 1)
  assert.equal((await tasksOf(user.id)).length, 1)
})

test("tailorAnyway never queues a LinkedIn offer without text", async () => {
  const user = await makeUser()
  const [answer] = await addToApplyList(
    user.id,
    [
      {
        url: `https://www.linkedin.com/jobs/view/${Date.now()}${stamp}-n/`,
        company: `Ln ${stamp}`,
        title: "Dev",
      },
    ],
    "pl"
  )
  assert.equal(answer.code, "needs-text")
  assert.deepEqual(await tailorAnyway(user.id, answer.jobId!, "pl"), { code: "needs-text" })
  assert.equal((await tasksOf(user.id)).length, 0)
})

test("two adds at once make one task", async () => {
  const user = await makeUser()
  const item = {
    url: `https://justjoin.it/job-offer/${stamp}-race`,
    company: `Race ${stamp}`,
    title: "Backend Developer",
  }
  const [one, two] = await Promise.all([
    addToApplyList(user.id, [item], "pl"),
    addToApplyList(user.id, [item], "pl"),
  ])
  assert.equal(one[0].code, "queued")
  assert.equal(two[0].code, "queued")
  assert.equal(await db.userOffer.count({ where: { userId: user.id } }), 1)
  assert.equal((await tasksOf(user.id)).length, 1)
})

test("a row whose CV was deleted is idle, and tailorAnyway queues it", async () => {
  const user = await makeUser()
  const item = {
    url: `https://justjoin.it/job-offer/${stamp}-idle`,
    company: `Idle ${stamp}`,
    title: "Backend Developer",
  }
  const [answer] = await addToApplyList(user.id, [item], "pl")
  const cv = await makeCv(user.id, answer.jobId!, item.company, item.title)
  await db.backgroundTask.updateMany({
    where: { type: CV_TAILOR, AND: [{ payload: { path: ["userId"], equals: user.id } }] },
    data: { status: "SUCCEEDED" },
  })
  assert.equal((await listApplyList(user.id))[0].state, "ready")
  await db.cvDocument.delete({ where: { id: cv.id } })
  assert.equal((await listApplyList(user.id))[0].state, "idle")
  assert.deepEqual(await tailorAnyway(user.id, answer.jobId!, "pl"), { code: "queued" })
  assert.equal((await listApplyList(user.id))[0].state, "waiting")
})

test("a failed task is queued again on the next add, and the first date is kept", async () => {
  const user = await makeUser()
  const item = {
    url: `https://justjoin.it/job-offer/${stamp}-retry`,
    company: `Retry ${stamp}`,
    title: "Backend Developer",
  }
  const [first] = await addToApplyList(user.id, [item], "pl")
  const key = { userId_jobId: { userId: user.id, jobId: first.jobId! } }
  const at = (await db.userOffer.findUniqueOrThrow({ where: key })).applyListAt
  await db.backgroundTask.updateMany({
    where: { type: CV_TAILOR, AND: [{ payload: { path: ["userId"], equals: user.id } }] },
    data: { status: "DEAD", lastError: "no-base" },
  })
  const [again] = await addToApplyList(user.id, [item], "pl")
  assert.equal(again.code, "queued")
  assert.equal((await tasksOf(user.id)).length, 2)
  assert.equal((await listApplyList(user.id))[0].state, "waiting")
  assert.deepEqual((await db.userOffer.findUniqueOrThrow({ where: key })).applyListAt, at)
})

async function call(
  handler: (request: Request) => Promise<Response>,
  token: string,
  method: string,
  path = "",
  body?: unknown
) {
  const response = await handler(
    new Request(`http://127.0.0.1:43123/api/ext/apply-list${path}`, {
      method,
      headers: { authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  )
  return { status: response.status, json: (await response.json()) as Record<string, unknown> }
}

test("routes: 26 items are refused, a list is read, an offer is taken off", async () => {
  const user = await makeUser()
  const { token } = await createApiToken(user.id, "test")
  const item = (n: number) => ({
    url: `https://justjoin.it/job-offer/${stamp}-r${n}`,
    company: `Acme ${stamp}`,
    title: `Dev ${n}`,
  })
  const tooMany = await call(POST, token, "POST", "", {
    items: Array.from({ length: 26 }, (_, n) => item(n)),
    locale: "pl",
  })
  assert.equal(tooMany.status, 400)
  assert.equal((await tasksOf(user.id)).length, 0)

  const added = await call(POST, token, "POST", "", { items: [item(1)], locale: "pl" })
  assert.equal(added.status, 200)
  const [result] = added.json.results as { code: string; jobId: string }[]
  assert.equal(result.code, "queued")

  const listed = await call(GET, token, "GET")
  const rows = listed.json.rows as { jobId: string }[]
  assert.deepEqual(
    rows.map((row) => row.jobId),
    [result.jobId]
  )

  const removed = await call(DELETE, token, "DELETE", `?jobId=${result.jobId}`)
  assert.deepEqual(removed.json, { ok: true })
  assert.equal(((await call(GET, token, "GET")).json.rows as unknown[]).length, 0)

  assert.equal((await call(GET, "nr_wrong", "GET")).status, 401)
})

test("the form's CV: an own offer's by jobHint, never another person's", async () => {
  const mine = await makeUser()
  const other = await makeUser()
  const job = await makeJob(`Acme ${stamp}`, "Backend Developer")
  await db.userOffer.create({ data: { userId: mine.id, jobId: job.id } })
  const cv = await makeCv(mine.id, job.id, `Acme ${stamp}`, "Backend Developer")
  assert.equal((await cvOfOwnOffer(mine.id, job.id))?.id, cv.id)
  assert.equal(await cvOfOwnOffer(other.id, job.id), null)
  assert.equal(await cvOfOwnOffer(mine.id, "no-such-job"), null)
})

test("the form's CV: a listed offer's by company and title on another address", async () => {
  const user = await makeUser()
  const job = await makeJob(`Beta ${stamp}`, "Data Engineer")
  await db.userOffer.create({ data: { userId: user.id, jobId: job.id, applyListAt: new Date() } })
  const cv = await makeCv(user.id, job.id, `Beta ${stamp}`, "Data Engineer")
  const page = {
    url: "https://jobs.lever.co/other-host/abc/apply",
    company: `Beta ${stamp}`,
    title: "Data Engineer",
  }
  const found = await cvOfListedOffer(user.id, page)
  assert.equal(found?.id, cv.id)
  assert.deepEqual(found?.offer, { company: `Beta ${stamp}`, title: "Data Engineer" })
  // Off the list, the offer's CV is no longer offered by name.
  await removeFromApplyList(user.id, job.id)
  assert.equal(await cvOfListedOffer(user.id, page), null)
})
