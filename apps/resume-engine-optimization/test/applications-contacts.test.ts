import "./only-test-db"
import assert from "node:assert/strict"
import { after, test } from "node:test"
import { PrismaClient } from "@prisma/client"
import { pgAdapter } from "../db/client"
import { lastContacts } from "../src/server/applications/service"

/**
 * The date of the last contact on each application (src/server/applications/service.ts), which
 * the tracker's sections need: the list rows carry no timeline.
 */

const db = new PrismaClient({ adapter: pgAdapter() })
const stamp = `contacts${Date.now()}`

after(async () => {
  await db.user.deleteMany({ where: { email: { contains: stamp } } })
  await db.$disconnect()
})

let counter = 0

async function makeUser() {
  counter += 1
  return db.user.create({ data: { email: `u${counter}-${stamp}@example.com`, role: "USER" } })
}

async function makeApplication(userId: number, company: string) {
  return db.application.create({ data: { userId, company, title: "Engineering Manager" } })
}

function event(applicationId: string, type: string, at: string) {
  return db.applicationEvent.create({
    data: { applicationId, type, channel: "web", at: new Date(at) },
  })
}

test("the latest note or mail of each application, for this person only", async () => {
  const [me, other] = [await makeUser(), await makeUser()]
  const silent = await makeApplication(me.id, "Silent")
  const noted = await makeApplication(me.id, "Noted")
  const mailed = await makeApplication(me.id, "Mailed")
  const theirs = await makeApplication(other.id, "Theirs")
  await event(noted.id, "note", "2026-12-01T10:00:00Z")
  await event(noted.id, "note", "2026-12-05T10:00:00Z")
  // a change of status or of a field is not a contact
  await event(noted.id, "status", "2026-12-09T10:00:00Z")
  await event(silent.id, "edit", "2026-12-09T10:00:00Z")
  await event(mailed.id, "note", "2026-12-02T10:00:00Z")
  await event(mailed.id, "mail", "2026-12-07T10:00:00Z")
  await event(theirs.id, "note", "2026-12-08T10:00:00Z")

  assert.deepEqual(await lastContacts(me.id), {
    [noted.id]: "2026-12-05T10:00:00.000Z",
    [mailed.id]: "2026-12-07T10:00:00.000Z",
  })
  assert.deepEqual(await lastContacts(other.id), { [theirs.id]: "2026-12-08T10:00:00.000Z" })
})
