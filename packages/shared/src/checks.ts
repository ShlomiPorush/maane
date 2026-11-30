import type { ScannerCheck } from "./files.ts"
import type { SettingKey } from "./settings.ts"

export const CONNECTION_CHECKS = ["graph", "smtp2go", "failover"] as const
export type ConnectionCheck = (typeof CONNECTION_CHECKS)[number]

export const CHECK_SETTINGS = {
  graph: ["graph.tenantId", "graph.clientId", "graph.clientSecret", "graph.mailbox"],
  smtp2go: ["smtp2go.host", "smtp2go.port", "smtp2go.user", "smtp2go.password"],
  failover: ["failover.host", "failover.port", "failover.security", "failover.user", "failover.password"],
} as const satisfies Record<ConnectionCheck, readonly SettingKey[]>

export function checksFor(keys: readonly string[]): ConnectionCheck[] {
  return CONNECTION_CHECKS.filter((check) =>
    (CHECK_SETTINGS[check] as readonly string[]).some((key) => keys.includes(key)),
  )
}

export const CHECK_CODE_MAX = 200
export const CHECK_STALE_MS = 2 * 60 * 60_000

export const CHECK_STATES = ["ok", "failed", "not_configured", "changed", "stale", "not_checked"] as const
export type CheckState = (typeof CHECK_STATES)[number]

export interface CheckOutcome {
  ok: boolean
  problem: string | null
  code: string | null
  status: number | null
}

export function checkState(
  result: { ok: boolean; problem: string | null; checkedAt: Date } | null,
  now: Date,
  settingsChangedAt: Date | null = null,
): CheckState {
  if (!result) return "not_checked"
  if (settingsChangedAt && settingsChangedAt > result.checkedAt) return "changed"
  if (now.getTime() - result.checkedAt.getTime() > CHECK_STALE_MS) return "stale"
  if (result.ok) return "ok"
  return result.problem === "not_configured" ? "not_configured" : "failed"
}

export interface CheckResultView {
  state: CheckState
  problem: string | null
  code: string | null
  status: number | null
  checkedAt: string | null
}

export interface ScannerSummaryView {
  state: CheckState
  failedCheck: ScannerCheck | null
  version: string | null
  address: string | null
  current: boolean
  checkedAt: string | null
}

export interface SystemStatusView {
  checks: Record<ConnectionCheck, CheckResultView>
  scanner: ScannerSummaryView
  intake: { waiting: number; hasDefaultAddress: boolean }
}

export interface CheckTestView {
  state: "queued" | "running" | "done" | "failed"
  result: CheckOutcome | null
}
