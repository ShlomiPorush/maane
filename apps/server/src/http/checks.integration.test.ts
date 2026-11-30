import { randomBytes } from "node:crypto"
import { CHECK_STALE_MS } from "@maane/shared"
import { PgBoss } from "pg-boss"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { connectionCheck, intakeSource, message, organization, scannerCheck, supportAddress } from "../db/schema.ts"
import { CONNECTION_CHECK, type JobQueue, openJobQueue } from "../jobs/queue.ts"
import { createTestApp } from "../testing/app.ts"
import { nextIp, TestBrowser, testPassword } from "../testing/browser.ts"
import { createTestDatabase } from "../testing/db.ts"

let database: Awaited<ReturnType<typeof createTestDatabase>>
let queue: JobQueue
let app: ReturnType<typeof createTestApp>
let worker: PgBoss
const password = testPassword()

beforeEach(async () => {
  database = await createTestDatabase()
  queue = await openJobQueue(database.url)
  app = createTestApp(database, {}, queue)
  await app.ready
  worker = new PgBoss({ connectionString: database.url, schema: "pgboss", supervise: false, schedule: false })
  await worker.start()
})
afterEach(async () => {
  await worker.stop({ graceful: false })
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

async function queuedChecks(): Promise<string[]> {
  const jobs = await worker.fetch<{ check: string }>(CONNECTION_CHECK, { batchSize: 10 })
  return jobs.map((job) => job.data.check).sort()
}

const graphSecret = () => `${randomBytes(3).toString("hex")}8Q~${randomBytes(18).toString("hex")}`

describe("saving settings", () => {
  it("queues the check of each connection whose settings changed, and none for any other setting", async () => {
    const admin = await firstAdmin()
    const save = async (changes: Record<string, unknown>) =>
      expect((await admin.call("PUT", "/api/v1/settings", changes)).status).toBe(200)

    await save({ "graph.clientSecret": graphSecret(), "graph.mailbox": "intake@example.com" })
    expect(await queuedChecks()).toEqual(["graph"])
    await save({ "smtp2go.port": 2525, "failover.security": "tls" })
    expect(await queuedChecks()).toEqual(["failover", "smtp2go"])
    await save({ "smtp2go.apiKey": testPassword(), "mail.bounceAddress": "bounces@example.com" })
    await save({ "security.sessionDays": 20, "links.tracking": "off" })
    expect(await queuedChecks()).toEqual([])
    expect(await admin.call("PUT", "/api/v1/settings", { "smtp2go.port": "x" })).toMatchObject({ status: 400 })
    expect(await queuedChecks()).toEqual([])
  })
})

describe("a connection test from Settings", () => {
  it("queues the check for the worker and reports its state and result, read by the check it names", async () => {
    const admin = await firstAdmin()
    const queued = await admin.call("POST", "/api/v1/settings/checks/graph")
    expect(queued.status).toBe(202)
    const id = queued.json.id as string
    expect((await admin.call("GET", `/api/v1/settings/checks/graph/${id}`)).json).toEqual({
      state: "queued",
      result: null,
    })
    const [job] = await worker.fetch<{ check: string }>(CONNECTION_CHECK)
    expect(job).toMatchObject({ id, data: { check: "graph" } })
    const output = {
      ok: false,
      problem: "access_denied",
      code: "ErrorAccessDenied",
      status: 403,
    }
    await worker.complete(CONNECTION_CHECK, id, output)
    expect((await admin.call("GET", `/api/v1/settings/checks/graph/${id}`)).json).toEqual({
      state: "done",
      result: output,
    })
    expect((await admin.call("GET", `/api/v1/settings/checks/failover/${id}`)).json).toEqual({
      state: "failed",
      result: null,
    })

    const smtp = (await admin.call("POST", "/api/v1/settings/checks/failover")).json.id as string
    await worker.fetch(CONNECTION_CHECK)
    const smtpOutput = {
      ok: false,
      problem: "auth",
      code: "EAUTH",
      status: null,
    }
    await worker.complete(CONNECTION_CHECK, smtp, smtpOutput)
    expect((await admin.call("GET", `/api/v1/settings/checks/failover/${smtp}`)).json).toEqual({
      state: "done",
      result: smtpOutput,
    })

    expect((await admin.call("POST", "/api/v1/settings/checks/scanner")).status).toBe(404)
    expect((await admin.call("GET", `/api/v1/settings/checks/other/${id}`)).status).toBe(404)
    expect((await admin.call("GET", "/api/v1/settings/checks/graph/not-a-job")).status).toBe(404)
    expect((await admin.call("GET", `/api/v1/settings/checks/graph/${crypto.randomUUID()}`)).status).toBe(404)
  })
})

describe("the system status", () => {
  it("says nothing was checked yet on a new install", async () => {
    const admin = await firstAdmin()
    const empty = { state: "not_checked", problem: null, code: null, status: null, checkedAt: null }
    expect((await admin.call("GET", "/api/v1/settings/status")).json).toEqual({
      checks: { graph: empty, smtp2go: empty, failover: empty },
      scanner: {
        state: "not_checked",
        failedCheck: null,
        version: null,
        address: null,
        current: false,
        checkedAt: null,
      },
      intake: { waiting: 0, hasDefaultAddress: false },
    })
  })

  it("reads each stored check by its age and outcome, the scanner's address, and the mail that waits", async () => {
    const admin = await firstAdmin()
    const now = Date.now()
    const recent = new Date(now - 60_000)
    const old = new Date(now - CHECK_STALE_MS - 60_000)
    await database.db.insert(connectionCheck).values([
      { name: "graph", ok: true, problem: null, code: null, status: 200, startedAt: recent },
      { name: "smtp2go", ok: false, problem: "auth", code: "EAUTH", status: null, startedAt: recent },
      { name: "failover", ok: false, problem: "not_configured", code: null, status: null, startedAt: old },
    ])
    await database.db.insert(scannerCheck).values({
      id: 1,
      address: "old-scanner:3310",
      ok: true,
      failedCheck: null,
      version: "ClamAV 1.5.4/28181/stand-in",
      checkedAt: recent,
    })
    const [source] = await database.db
      .insert(intakeSource)
      .values({ tenantId: crypto.randomUUID(), mailbox: "intake@example.com", current: true })
      .returning()
    await database.db.insert(message).values({
      sourceId: source?.id,
      graphId: randomBytes(8).toString("hex"),
      folder: "inbox",
      receivedAt: new Date(),
      state: "stored",
      content: "parsed",
      graph: { subject: "Hello" },
      fromAddress: "dana@example.com",
      subject: "Hello",
      textBody: "Hello",
    })

    const status = (await admin.call("GET", "/api/v1/settings/status")).json
    expect(status.checks).toEqual({
      graph: { state: "ok", problem: null, code: null, status: 200, checkedAt: recent.toISOString() },
      smtp2go: { state: "failed", problem: "auth", code: "EAUTH", status: null, checkedAt: recent.toISOString() },
      failover: { state: "stale", problem: "not_configured", code: null, status: null, checkedAt: old.toISOString() },
    })
    expect(status.scanner).toEqual({
      state: "changed",
      failedCheck: null,
      version: "ClamAV 1.5.4/28181/stand-in",
      address: "old-scanner:3310",
      current: false,
      checkedAt: recent.toISOString(),
    })
    expect(status.intake).toEqual({ waiting: 1, hasDefaultAddress: false })

    const [org] = await database.db.insert(organization).values({ name: "Example Support" }).returning()
    await database.db
      .insert(supportAddress)
      .values({ organizationId: org?.id ?? "", kind: "exact", value: "help@example.com", isDefault: true })
    expect((await admin.call("PUT", "/api/v1/settings", { "scanner.address": "old-scanner:3310" })).status).toBe(200)
    const after = (await admin.call("GET", "/api/v1/settings/status")).json
    expect(after.scanner).toMatchObject({ current: true, state: "ok" })
    expect(after.intake).toEqual({ waiting: 1, hasDefaultAddress: true })
  })

  it("reads a check as changed once its settings are saved after it started, until a newer check runs", async () => {
    const admin = await firstAdmin()
    const started = new Date(Date.now() - 60_000)
    await database.db
      .insert(connectionCheck)
      .values({ name: "graph", ok: true, problem: null, code: null, status: 200, startedAt: started })
    const stateOf = async () => (await admin.call("GET", "/api/v1/settings/status")).json.checks.graph.state
    expect((await admin.call("PUT", "/api/v1/settings", { "smtp2go.host": "smtp.example.com" })).status).toBe(200)
    expect(await stateOf()).toBe("ok")
    expect((await admin.call("PUT", "/api/v1/settings", { "graph.mailbox": "other@example.com" })).status).toBe(200)
    expect(await stateOf()).toBe("changed")
    await database.db.update(connectionCheck).set({ startedAt: new Date(Date.now() + 1_000) })
    expect(await stateOf()).toBe("ok")
  })
})
