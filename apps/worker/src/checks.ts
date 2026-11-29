import type { Db } from "@maane/server/db/client"
import { connectionCheck } from "@maane/server/db/schema"
import type { Settings } from "@maane/server/settings/service"
import { CHECK_CODE_MAX, type ConnectionCheck, type GraphTestResult, type SmtpTestResult } from "@maane/shared"
import { lt, sql } from "drizzle-orm"
import { type GraphGateway, graphConfig } from "./intake/graph.ts"
import type { SmtpTimeouts } from "./send/smtp.ts"
import { smtpTest } from "./send/test.ts"

export interface ConnectionChecks {
  db: Db
  settings: Settings
  graph: GraphGateway
  timeouts?: SmtpTimeouts
}

export async function graphTest(settings: Settings, graph: GraphGateway): Promise<GraphTestResult> {
  const config = await graphConfig(settings)
  if (!config)
    return {
      ok: false,
      problem: "not_configured",
      code: null,
      status: null,
      mailbox: (await settings.get("graph.mailbox")).toLowerCase(),
      checkedAt: new Date().toISOString(),
    }
  return graph.test(config)
}

export async function saveCheck(
  db: Db,
  name: ConnectionCheck,
  result: GraphTestResult | SmtpTestResult,
  startedAt: Date,
): Promise<void> {
  const row = {
    ok: result.ok,
    problem: result.problem,
    code: result.code?.slice(0, CHECK_CODE_MAX) ?? null,
    status: "status" in result ? result.status : null,
    startedAt,
  }
  await db
    .insert(connectionCheck)
    .values({ name, ...row })
    .onConflictDoUpdate({
      target: connectionCheck.name,
      set: row,
      setWhere: lt(connectionCheck.startedAt, sql`excluded.started_at`),
    })
}

export async function runConnectionCheck(
  checks: ConnectionChecks,
  check: ConnectionCheck,
): Promise<GraphTestResult | SmtpTestResult> {
  const startedAt = new Date()
  const result =
    check === "graph"
      ? await graphTest(checks.settings, checks.graph)
      : await smtpTest(checks.settings, check, checks.timeouts)
  await saveCheck(checks.db, check, result, startedAt)
  return result
}
