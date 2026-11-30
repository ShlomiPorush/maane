import { describe, expect, it } from "vitest"
import { CHECK_SETTINGS, CHECK_STALE_MS, checkState, checksFor } from "./checks.ts"
import { SETTING_KEYS } from "./settings.ts"

describe("the checks a settings save queues", () => {
  it("queues the check whose settings changed, once, and nothing for a key no check reads", () => {
    expect(checksFor(["graph.clientSecret", "graph.mailbox"])).toEqual(["graph"])
    expect(checksFor(["smtp2go.password"])).toEqual(["smtp2go"])
    expect(checksFor(["failover.security", "smtp2go.host"])).toEqual(["smtp2go", "failover"])
    expect(checksFor(["smtp2go.apiKey", "smtp2go.webhookToken", "mail.bounceAddress", "scanner.address"])).toEqual([])
    expect(checksFor([])).toEqual([])
  })

  it("names only registered settings", () => {
    for (const keys of Object.values(CHECK_SETTINGS))
      for (const key of keys) expect(SETTING_KEYS as readonly string[]).toContain(key)
  })
})

describe("a check's state", () => {
  const now = new Date("2026-11-29T10:00:00.000Z")
  const at = (ms: number) => new Date(now.getTime() - ms)

  it("reads a result by its age, its outcome and its problem", () => {
    expect(checkState(null, now)).toBe("not_checked")
    expect(checkState({ ok: true, problem: null, checkedAt: at(60_000) }, now)).toBe("ok")
    expect(checkState({ ok: false, problem: "auth", checkedAt: at(60_000) }, now)).toBe("failed")
    expect(checkState({ ok: false, problem: "not_configured", checkedAt: at(60_000) }, now)).toBe("not_configured")
    expect(checkState({ ok: true, problem: null, checkedAt: at(CHECK_STALE_MS) }, now)).toBe("ok")
    expect(checkState({ ok: true, problem: null, checkedAt: at(CHECK_STALE_MS + 1) }, now)).toBe("stale")
    expect(checkState({ ok: false, problem: "auth", checkedAt: at(CHECK_STALE_MS + 1) }, now)).toBe("stale")
  })

  it("reads a result as changed when its settings were saved after the check started", () => {
    const result = { ok: true, problem: null, checkedAt: at(60_000) }
    expect(checkState(result, now, at(30_000))).toBe("changed")
    expect(checkState(result, now, at(90_000))).toBe("ok")
    expect(checkState({ ...result, checkedAt: at(CHECK_STALE_MS + 1) }, now, at(30_000))).toBe("changed")
    expect(checkState(null, now, at(30_000))).toBe("not_checked")
  })
})
