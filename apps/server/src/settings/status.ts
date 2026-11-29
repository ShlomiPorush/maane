import {
  type CheckResultView,
  CONNECTION_CHECKS,
  type ConnectionCheck,
  checkState,
  GRAPH_PROBLEMS,
  SCANNER_CHECKS,
  type ScannerSummaryView,
  SMTP_PROBLEMS,
  type SystemStatusView,
} from "@maane/shared"
import { count, eq } from "drizzle-orm"
import type { Db } from "../db/client.ts"
import { connectionCheck, message, scannerCheck } from "../db/schema.ts"
import { hasDefaultAddress } from "../organizations/intake.ts"
import type { Settings } from "./service.ts"

type CheckRow = typeof connectionCheck.$inferSelect

const PROBLEMS: Record<ConnectionCheck, readonly string[]> = {
  graph: GRAPH_PROBLEMS,
  smtp2go: SMTP_PROBLEMS,
  failover: SMTP_PROBLEMS,
}

function checkView(check: ConnectionCheck, row: CheckRow | undefined, now: Date): CheckResultView {
  if (!row) return { state: "not_checked", problem: null, code: null, status: null, checkedAt: null }
  const problem = row.ok ? null : PROBLEMS[check].includes(row.problem ?? "") ? row.problem : "error"
  return {
    state: checkState({ ok: row.ok, problem, checkedAt: row.startedAt }, now),
    problem,
    code: row.code,
    status: row.status,
    checkedAt: row.startedAt.toISOString(),
  }
}

async function scannerView(db: Db, settings: Settings, now: Date): Promise<ScannerSummaryView> {
  const [row] = await db.select().from(scannerCheck).where(eq(scannerCheck.id, 1))
  if (!row)
    return { state: "not_checked", failedCheck: null, version: null, address: null, current: false, checkedAt: null }
  return {
    state: checkState({ ok: row.ok, problem: null, checkedAt: row.checkedAt }, now),
    failedCheck: SCANNER_CHECKS.find((check) => check === row.failedCheck) ?? null,
    version: row.version,
    address: row.address,
    current: row.address === (await settings.get("scanner.address")),
    checkedAt: row.checkedAt.toISOString(),
  }
}

export async function systemStatus(db: Db, settings: Settings, now: Date = new Date()): Promise<SystemStatusView> {
  const rows = new Map((await db.select().from(connectionCheck)).map((row) => [row.name, row]))
  const [waiting] = await db.select({ n: count() }).from(message).where(eq(message.state, "stored"))
  return {
    checks: Object.fromEntries(
      CONNECTION_CHECKS.map((check) => [check, checkView(check, rows.get(check), now)]),
    ) as SystemStatusView["checks"],
    scanner: await scannerView(db, settings, now),
    intake: { waiting: waiting?.n ?? 0, hasDefaultAddress: await hasDefaultAddress(db) },
  }
}
