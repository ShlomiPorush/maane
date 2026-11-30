import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SYSTEM } from "@maane/server/audit"
import { connectionCheck } from "@maane/server/db/schema"
import { CONNECTION_CHECK, openJobQueue } from "@maane/server/jobs/queue"
import { createSettingsCipher } from "@maane/server/settings/crypto"
import { Settings } from "@maane/server/settings/service"
import { createTestDatabase, testKey } from "@maane/server/testing/db"
import { CHECK_CODE_MAX, type SmtpTestResult } from "@maane/shared"
import { eq } from "drizzle-orm"
import { PgBoss } from "pg-boss"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { outcomeOf, runConnectionCheck, saveCheck } from "./checks.ts"
import { clamdScanner } from "./files/scanner.ts"
import { FileService } from "./files/service.ts"
import { FileStore } from "./files/store.ts"
import { GraphGateway } from "./intake/graph.ts"
import { CONNECTION_CHECK_CRON, registerJobs } from "./jobs.ts"
import type { SmtpTimeouts } from "./send/smtp.ts"
import { type StandInClamd, startStandInClamd } from "./testing/clamd.ts"
import { type StandInSmtp, startStandInSmtp } from "./testing/smtp.ts"

const QUICK: SmtpTimeouts = { connection: 2000, greeting: 1500, socket: 3000, setup: 4000, send: 5000 }

let database: Awaited<ReturnType<typeof createTestDatabase>>
let dir: string
let clamd: StandInClamd
let smtp2go: StandInSmtp
let settings: Settings

beforeAll(async () => {
  database = await createTestDatabase()
  dir = await mkdtemp(join(tmpdir(), "maane-checks-"))
  clamd = await startStandInClamd()
  smtp2go = await startStandInSmtp()
  settings = new Settings(database.db, createSettingsCipher([{ version: 1, value: testKey() }]), {
    "smtp2go.host": smtp2go.host,
    "smtp2go.port": String(smtp2go.port),
    "smtp2go.user": smtp2go.user,
    "smtp2go.password": smtp2go.password,
  })
  await settings.update({ "scanner.address": clamd.address }, SYSTEM)
})

afterAll(async () => {
  await smtp2go.close()
  await clamd.close()
  await database.drop()
  await rm(dir, { recursive: true, force: true })
})

const rowOf = async (name: string) =>
  (await database.db.select().from(connectionCheck).where(eq(connectionCheck.name, name)))[0]

describe("a stored connection check", () => {
  it("keeps the result of the check that started last, whichever finishes last", async () => {
    const earlier = new Date("2026-11-29T10:00:00.000Z")
    const later = new Date("2026-11-29T10:00:05.000Z")
    const result = (ok: boolean, code: string | null): SmtpTestResult => ({
      provider: "failover",
      ok,
      problem: ok ? null : "auth",
      code,
      checkedAt: "2026-11-29T11:00:00.000Z",
    })
    await saveCheck(database.db, "failover", outcomeOf(result(true, null)), later)
    await saveCheck(database.db, "failover", outcomeOf(result(false, "EAUTH")), earlier)
    expect(await rowOf("failover")).toMatchObject({ ok: true, problem: null, code: null, startedAt: later })

    const newest = new Date("2026-11-29T11:00:00.000Z")
    await saveCheck(database.db, "failover", outcomeOf(result(false, "E".repeat(500))), newest)
    const row = await rowOf("failover")
    expect(row).toMatchObject({ ok: false, problem: "auth", status: null, startedAt: newest })
    expect(row?.code).toHaveLength(CHECK_CODE_MAX)
  })

  it("stores what a check found, without the server's answer or the mailbox, and sends no mail", async () => {
    const checks = { db: database.db, settings, graph: new GraphGateway(), timeouts: QUICK }
    expect(await runConnectionCheck(checks, "smtp2go")).toEqual({ ok: true, problem: null, code: null, status: null })
    expect(await rowOf("smtp2go")).toMatchObject({ ok: true, problem: null, code: null, status: null })
    expect(await runConnectionCheck(checks, "graph")).toMatchObject({ ok: false, problem: "not_configured" })
    const graph = await rowOf("graph")
    expect(graph).toMatchObject({ ok: false, problem: "not_configured", code: null, status: null })
    expect(Object.keys(graph ?? {}).sort()).toEqual(["code", "name", "ok", "problem", "startedAt", "status"])
    expect(smtp2go.received).toEqual([])
  })
})

describe("the connection-check job", () => {
  it("checks every connection at start, schedules each hourly by its own key, and answers a queued test", async () => {
    await database.db.delete(connectionCheck)
    const boss = new PgBoss({ connectionString: database.url, schema: "pgboss" })
    await boss.start()
    const queue = await openJobQueue(database.url)
    try {
      const store = new FileStore(join(dir, "files"))
      await store.prepare()
      const files = new FileService({ db: database.db, settings, scanner: clamdScanner, store })
      const checks = { db: database.db, settings, graph: new GraphGateway(), timeouts: QUICK }
      await registerJobs(boss, { heartbeatFile: join(dir, "heartbeat"), files, checks })
      const schedules = await boss.getSchedules(CONNECTION_CHECK)
      expect(schedules.map((s) => [s.key, s.cron, s.data]).sort()).toEqual([
        ["failover", CONNECTION_CHECK_CRON, { check: "failover" }],
        ["graph", CONNECTION_CHECK_CRON, { check: "graph" }],
        ["smtp2go", CONNECTION_CHECK_CRON, { check: "smtp2go" }],
      ])
      await expect
        .poll(async () => (await database.db.select().from(connectionCheck)).length, { timeout: 20_000 })
        .toBe(3)
      expect(await rowOf("failover")).toMatchObject({ ok: false, problem: "not_configured" })

      const id = await queue.send(CONNECTION_CHECK, { check: "smtp2go" })
      await expect
        .poll(async () => (await queue.job(CONNECTION_CHECK, id))?.state, { timeout: 20_000 })
        .toBe("completed")
      expect((await queue.job(CONNECTION_CHECK, id))?.output).toEqual({
        ok: true,
        problem: null,
        code: null,
        status: null,
      })
    } finally {
      await queue.stop()
      await boss.stop({ graceful: false })
    }
  }, 60_000)
})
