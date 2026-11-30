import type {
  CheckResultView,
  CheckState,
  CheckTestView,
  ConnectionCheck,
  ScannerStatusView,
  ScannerSummaryView,
} from "@maane/shared"
import { useQueryClient } from "@tanstack/react-query"
import type { ReactNode } from "react"
import { useState } from "react"
import { api, qk } from "../../api/endpoints.ts"
import { errorText } from "../../api/errors.ts"
import { useI18n } from "../../i18n/i18n.tsx"
import { useMounted } from "../../ui/mounted.ts"
import { EVERY, usePageQuery } from "../../ui/refresh.ts"
import { Time } from "../../ui/Time.tsx"
import { showToast } from "../../ui/Toast.tsx"
import { Tag, type Tone } from "../../ui/tags.tsx"
import { Row } from "../parts.tsx"
import { engineOf } from "./values.ts"

const TEST_POLL_MS = 1_500
const TEST_WAIT_MS = 90_000

const STATE_TONES: Record<CheckState, Tone> = {
  ok: "ok",
  failed: "fail",
  not_configured: "neutral",
  changed: "info",
  stale: "warn",
  not_checked: "neutral",
}

type Translate = ReturnType<typeof useI18n>["t"]

const problemText = (t: Translate, check: ConnectionCheck, problem: string) =>
  check === "graph" ? t(`settings.graph.problem.${problem}`) : t(`settings.sending.problem.${problem}`)

function StateLine({ state, checkedAt }: { state: CheckState; checkedAt: string | null }) {
  const { t } = useI18n()
  return (
    <span className="ui-scanner-line">
      <Tag tone={STATE_TONES[state]}>{t(`settings.status.state.${state}`)}</Tag>
      {checkedAt ? (
        <span className="ui-scanner-note">
          {t("settings.status.checked")} <Time value={checkedAt} mode="ago" />
        </span>
      ) : null}
    </span>
  )
}

function StateNote({ state }: { state: CheckState }) {
  const { t } = useI18n()
  if (state === "changed") return <span className="ui-scanner-note">{t("settings.status.changedNote")}</span>
  if (state === "stale") return <span className="ui-scanner-note">{t("settings.status.staleNote")}</span>
  if (state === "not_checked") return <span className="ui-scanner-note">{t("settings.status.notCheckedNote")}</span>
  return null
}

export function ConnectionState({ check, view }: { check: ConnectionCheck; view: CheckResultView }) {
  const { t } = useI18n()
  return (
    <>
      <StateLine state={view.state} checkedAt={view.checkedAt} />
      {view.state === "failed" && view.problem ? (
        <span className="ui-scanner-fail">{problemText(t, check, view.problem)}</span>
      ) : null}
      {view.state === "not_configured" && view.problem ? (
        <span className="ui-scanner-note">{problemText(t, check, view.problem)}</span>
      ) : null}
      {view.state === "failed" && view.code ? (
        <span className="ui-scanner-note">
          {t("settings.graph.test.code")} <bdi className="ui-mono">{view.code}</bdi>
        </span>
      ) : null}
      <StateNote state={view.state} />
    </>
  )
}

export function ScannerSummary({ view }: { view: ScannerSummaryView }) {
  const { t } = useI18n()
  const engine = engineOf(view.version)
  return (
    <>
      <StateLine state={view.state} checkedAt={view.checkedAt} />
      {view.state === "failed" && view.failedCheck ? (
        <span className="ui-scanner-fail">{t(`settings.scanner.check.${view.failedCheck}`)}</span>
      ) : null}
      {view.address && !view.current ? (
        <span className="ui-scanner-note">{t("settings.status.scannerOther", { address: view.address })}</span>
      ) : null}
      {engine ? <span className="ui-scanner-note">{t("settings.scanner.version", engine)}</span> : null}
      {view.address && !view.current ? null : <StateNote state={view.state} />}
    </>
  )
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export function CheckRow({ check, fieldsChanged }: { check: ConnectionCheck; fieldsChanged: boolean }) {
  const { t } = useI18n()
  const queryClient = useQueryClient()
  const status = usePageQuery({ queryKey: qk.settingsStatus, queryFn: api.settingsStatus, every: EVERY.live })
  const [testing, setTesting] = useState(false)
  const mounted = useMounted()

  const test = async () => {
    setTesting(true)
    try {
      const { id } = await api.testCheck(check)
      const until = Date.now() + TEST_WAIT_MS
      let last: CheckTestView["state"] = "queued"
      while (mounted.current && Date.now() < until) {
        await sleep(TEST_POLL_MS)
        if (!mounted.current) return
        const job = await api.checkTest(check, id)
        last = job.state
        if (job.state === "done" && job.result) {
          if (job.result.ok)
            showToast(t(check === "graph" ? "settings.graph.test.okToast" : "settings.sending.test.okToast"), "success")
          else
            showToast(
              t(check === "graph" ? "settings.graph.test.failedToast" : "settings.sending.test.failedToast", {
                problem: problemText(t, check, job.result.problem ?? "error"),
              }),
              "error",
            )
          return
        }
        if (job.state === "failed") break
      }
      if (!mounted.current) return
      if (last === "queued") showToast(t("settings.status.stillQueued"), "info")
      else showToast(t("settings.graph.test.noAnswer"), "error")
    } catch (failure) {
      if (mounted.current) showToast(errorText(t, failure), "error")
    } finally {
      if (mounted.current) setTesting(false)
      await queryClient.invalidateQueries({ queryKey: qk.settingsStatus })
    }
  }

  let state: ReactNode
  if (status.isPending) state = <span className="ui-muted">{t("settings.loading")}</span>
  else if (status.isError && !status.data) state = <span className="ui-muted">{t("settings.status.loadFailed")}</span>
  else if (status.data) state = <ConnectionState check={check} view={status.data.checks[check]} />

  return (
    <Row
      label={t("settings.graph.test.label")}
      hint={check === "graph" ? t("settings.graph.test.hint") : t("settings.sending.test.hint")}
    >
      <div className="ui-scanner" aria-live="polite" data-check={check}>
        {state}
      </div>
      <button
        type="button"
        className="ui-btn ui-btn-sm"
        disabled={testing || fieldsChanged}
        aria-busy={testing || undefined}
        onClick={() => void test()}
      >
        {testing
          ? t("settings.graph.test.testing")
          : check === "graph"
            ? t("settings.graph.test.button")
            : t(`settings.sending.test.${check}`)}
      </button>
      {fieldsChanged ? (
        <span className="ui-hint">
          {check === "graph" ? t("settings.graph.test.saveFirst") : t("settings.sending.test.saveFirst")}
        </span>
      ) : null}
    </Row>
  )
}

export function ScannerRow({ addressChanged }: { addressChanged: boolean }) {
  const { t } = useI18n()
  const queryClient = useQueryClient()
  const status = usePageQuery({ queryKey: qk.scanner, queryFn: api.scannerStatus, every: EVERY.live })
  const [testing, setTesting] = useState(false)
  const mounted = useMounted()

  const test = async () => {
    setTesting(true)
    try {
      const { id } = await api.testScanner()
      const until = Date.now() + TEST_WAIT_MS
      while (mounted.current && Date.now() < until) {
        await sleep(TEST_POLL_MS)
        if (!mounted.current) return
        const job = await api.scannerTest(id)
        if (job.state === "done" && job.result) {
          const result = job.result
          queryClient.setQueryData(qk.scanner, { status: result })
          if (result.ok) showToast(t("settings.scanner.testPassed"), "success")
          else
            showToast(
              t("settings.scanner.testFailed", {
                check: t(`settings.scanner.check.${result.failedCheck ?? "connection"}`),
              }),
              "error",
            )
          return
        }
        if (job.state === "failed") break
      }
      if (mounted.current) showToast(t("settings.scanner.testNoAnswer"), "error")
    } catch (failure) {
      if (mounted.current) showToast(errorText(t, failure), "error")
    } finally {
      if (mounted.current) setTesting(false)
      await queryClient.invalidateQueries({ queryKey: qk.settingsStatus })
    }
  }

  let state: ReactNode
  if (status.isPending) state = <span className="ui-muted">{t("settings.loading")}</span>
  else if (status.isError && !status.data) state = <span className="ui-muted">{t("settings.scanner.loadFailed")}</span>
  else state = <ScannerState status={status.data?.status ?? null} />

  return (
    <Row label={t("settings.scanner.label")} hint={t("settings.scanner.hint")}>
      <div className="ui-scanner" aria-live="polite">
        {state}
      </div>
      <button
        type="button"
        className="ui-btn ui-btn-sm"
        disabled={testing || addressChanged}
        aria-busy={testing || undefined}
        onClick={() => void test()}
      >
        {testing ? t("settings.scanner.testing") : t("settings.scanner.test")}
      </button>
      {addressChanged ? <span className="ui-hint">{t("settings.scanner.saveFirst")}</span> : null}
    </Row>
  )
}

function ScannerState({ status }: { status: ScannerStatusView | null }) {
  const { t } = useI18n()
  if (!status)
    return (
      <>
        <span className="ui-scanner-line">
          <Tag tone="neutral">{t("settings.scanner.notChecked")}</Tag>
        </span>
        <span className="ui-scanner-note">{t("settings.scanner.notCheckedNote")}</span>
      </>
    )
  const engine = engineOf(status.version)
  return (
    <>
      <span className="ui-scanner-line">
        <Tag tone={status.ok ? "ok" : "fail"}>
          {status.ok ? t("settings.scanner.passed") : t("settings.scanner.failed")}
        </Tag>
        <span className="ui-scanner-note">
          {t("settings.scanner.checked")} <Time value={status.checkedAt} mode="ago" />
        </span>
      </span>
      {status.failedCheck ? (
        <span className="ui-scanner-fail">{t(`settings.scanner.check.${status.failedCheck}`)}</span>
      ) : null}
      <span className="ui-scanner-note">{t("settings.scanner.tested", { address: status.address })}</span>
      {engine ? <span className="ui-scanner-note">{t("settings.scanner.version", engine)}</span> : null}
    </>
  )
}
