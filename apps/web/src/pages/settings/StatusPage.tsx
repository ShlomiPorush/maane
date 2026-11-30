import type { ConnectionCheck, SystemStatusView } from "@maane/shared"
import type { ReactNode } from "react"
import { Link } from "react-router"
import { api, qk } from "../../api/endpoints.ts"
import { formatNumber } from "../../format/number.ts"
import { useI18n } from "../../i18n/i18n.tsx"
import { EVERY, usePageQuery } from "../../ui/refresh.ts"
import { Banner, ErrorState, Loading, StaleNote } from "../../ui/states.tsx"
import { Group, Row } from "../parts.tsx"
import { ConnectionState, ScannerSummary } from "./checks.tsx"
import { SettingsAdmin, SettingsFrame } from "./form.tsx"
import { type SettingsPageId, settingsPath } from "./values.ts"

export function SettingsStatusPage() {
  return (
    <SettingsAdmin page="status">
      <SystemStatus />
    </SettingsAdmin>
  )
}

function SystemStatus() {
  const { t } = useI18n()
  const query = usePageQuery({ queryKey: qk.settingsStatus, queryFn: api.settingsStatus, every: EVERY.live })
  let body: ReactNode
  if (query.isPending) body = <Loading label={t("settings.status.loading")} />
  else if (query.isError && !query.data)
    body = (
      <ErrorState title={t("settings.status.loadFailed")} error={query.error} onRetry={() => void query.refetch()} />
    )
  else if (query.data)
    body = (
      <>
        <StaleNote failed={query.isError} />
        <StatusGroups status={query.data} />
      </>
    )
  return <SettingsFrame page="status">{body}</SettingsFrame>
}

function OpenArea({ page }: { page: SettingsPageId }) {
  const { t } = useI18n()
  return (
    <Link to={settingsPath(page)} className="ui-btn ui-btn-sm" data-open-area={page}>
      {t(`settings.area.${page}`)}
    </Link>
  )
}

function StatusGroups({ status }: { status: SystemStatusView }) {
  const { t, tc } = useI18n()
  const connection = (check: ConnectionCheck, label: string, covers: string, page: SettingsPageId) => (
    <Row label={label} hint={covers}>
      <div className="ui-scanner" data-status={check}>
        <ConnectionState check={check} view={status.checks[check]} />
      </div>
      <OpenArea page={page} />
    </Row>
  )
  const { waiting, hasDefaultAddress } = status.intake
  return (
    <>
      {hasDefaultAddress ? null : (
        <Banner
          tone="warn"
          title={
            waiting > 0
              ? tc("settings.status.intake.waitingTitle", waiting)
              : t("settings.status.intake.noDefaultTitle")
          }
          action={
            <Link to="/organizations" className="ui-btn ui-btn-sm" data-open-organizations="">
              {t("settings.status.intake.openOrganizations")}
            </Link>
          }
        >
          {t("settings.status.intake.noDefaultText")}
        </Banner>
      )}
      <Group id="settings-status-checks" title={t("settings.status.checks")} intro={t("settings.status.checksIntro")}>
        {connection("graph", t("settings.graphGroup"), t("settings.status.covers.graph"), "graph")}
        <Row label={t("settings.scanner.label")} hint={t("settings.status.covers.scanner")}>
          <div className="ui-scanner" data-status="scanner">
            <ScannerSummary view={status.scanner} />
          </div>
          <OpenArea page="files" />
        </Row>
        {connection("smtp2go", t("settings.sending.smtp2goTitle"), t("settings.status.covers.smtp"), "sending")}
        {connection("failover", t("settings.sending.failoverTitle"), t("settings.status.covers.smtp"), "sending")}
      </Group>
      <Group id="settings-status-intake" title={t("settings.status.intake.title")}>
        <Row label={t("settings.status.intake.waitingLabel")} hint={t("settings.status.intake.waitingHint")}>
          <span className="ui-set-value" data-status="intake">
            {formatNumber(waiting)}
          </span>
        </Row>
      </Group>
    </>
  )
}
