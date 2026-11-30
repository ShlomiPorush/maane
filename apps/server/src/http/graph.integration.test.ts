import { randomBytes } from "node:crypto"
import { eq } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { auditLog, intakeSource, setting } from "../db/schema.ts"
import { type JobQueue, openJobQueue } from "../jobs/queue.ts"
import { createTestApp } from "../testing/app.ts"
import { nextIp, TestBrowser, testPassword } from "../testing/browser.ts"
import { createTestDatabase } from "../testing/db.ts"

let database: Awaited<ReturnType<typeof createTestDatabase>>
let queue: JobQueue
let app: ReturnType<typeof createTestApp>
const password = testPassword()

beforeEach(async () => {
  database = await createTestDatabase()
  queue = await openJobQueue(database.url)
  app = createTestApp(database, {}, queue)
  await app.ready
})
afterEach(async () => {
  await queue.stop()
  await app.close()
  await database.drop()
})

async function firstAdmin() {
  const b = new TestBrowser(app.fetch, nextIp())
  expect((await b.setup("first.admin", password)).status).toBe(200)
  await b.enroll(password)
  return b
}

const clientSecret = () => `${randomBytes(3).toString("hex")}8Q~${randomBytes(18).toString("hex")}`

describe("Graph in Settings", () => {
  it("stores the client secret encrypted, never returns it, and makes the tenant and mailbox the current source", async () => {
    const admin = await firstAdmin()
    const tenant = crypto.randomUUID()
    const secret = clientSecret()
    const saved = await admin.call("PUT", "/api/v1/settings", {
      "graph.tenantId": tenant.toUpperCase(),
      "graph.clientId": crypto.randomUUID(),
      "graph.clientSecret": secret,
      "graph.mailbox": "intake@example.com",
    })
    expect(saved.status).toBe(200)
    expect(JSON.stringify(saved.json)).not.toContain(secret)
    expect(saved.json.settings).toContainEqual({
      key: "graph.clientSecret",
      value: null,
      secret: true,
      set: true,
      locked: false,
      variable: null,
    })
    const [row] = await database.db.select().from(setting).where(eq(setting.key, "graph.clientSecret"))
    expect(row?.value).toBeNull()
    expect(row?.ciphertext).toBeTruthy()
    expect(row?.ciphertext).not.toContain(secret)
    const audits = await database.db.select().from(auditLog).where(eq(auditLog.entityId, "graph.clientSecret"))
    expect(audits.map((audit) => audit.details)).toEqual([{ secret: true }])
    expect(JSON.stringify(await database.db.select().from(auditLog))).not.toContain(secret)

    const sources = async () =>
      (await database.db.select().from(intakeSource)).map((source) => [source.tenantId, source.mailbox, source.current])
    expect(await sources()).toEqual([[tenant, "intake@example.com", true]])
    expect((await admin.call("PUT", "/api/v1/settings", { "graph.mailbox": "Other@Example.com" })).status).toBe(200)
    expect((await sources()).sort()).toEqual([
      [tenant, "intake@example.com", false],
      [tenant, "other@example.com", true],
    ])
    expect((await admin.call("PUT", "/api/v1/settings", { "graph.mailbox": "intake@example.com" })).status).toBe(200)
    expect((await sources()).sort()).toEqual([
      [tenant, "intake@example.com", true],
      [tenant, "other@example.com", false],
    ])
    expect((await admin.call("PUT", "/api/v1/settings", { "security.sessionDays": 20 })).status).toBe(200)
    expect((await sources()).filter((source) => source[2])).toHaveLength(1)
    for (const [key, value] of [
      ["graph.mailbox", "intake"],
      ["graph.tenantId", "not a tenant"],
      ["graph.clientId", "application"],
      ["graph.clientSecret", " padded "],
      ["graph.clientSecret", ""],
    ] as const)
      expect((await admin.call("PUT", "/api/v1/settings", { [key]: value })).json).toMatchObject({
        error: "setting_invalid",
        key,
      })
  })
})
