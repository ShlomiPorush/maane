import { useId } from "react"
import { api, qk } from "../../api/endpoints.ts"
import { useI18n } from "../../i18n/i18n.tsx"
import { EVERY, usePageQuery } from "../../ui/refresh.ts"
import { Group, Row } from "../parts.tsx"
import { SettingsAdmin, SettingsFormFrame, useSettingsForm } from "./form.tsx"
import { labelKey, SESSION_DAYS_MAX, SESSION_DAYS_MIN } from "./values.ts"

export function SettingsSecurityPage() {
  return (
    <SettingsAdmin page="security">
      <Security />
    </SettingsAdmin>
  )
}

function Security() {
  const { t } = useI18n()
  const query = usePageQuery({ queryKey: qk.settings, queryFn: api.settings, every: EVERY.slow })
  const form = useSettingsForm("security", query)
  const daysId = useId()
  const days = "security.sessionDays" as const
  return (
    <SettingsFormFrame form={form}>
      {() => (
        <Group id="settings-security" title={t("settings.security")}>
          <Row
            label={t(labelKey(days))}
            hint={t("settings.sessionDays.hint", { min: SESSION_DAYS_MIN, max: SESSION_DAYS_MAX })}
            htmlFor={daysId}
            lock={form.lockOf(days)}
            reset={form.resetOf(days)}
          >
            {form.field(days, daysId, {
              className: "ui-input-num",
              numeric: { min: SESSION_DAYS_MIN, max: SESSION_DAYS_MAX },
            })}
          </Row>
        </Group>
      )}
    </SettingsFormFrame>
  )
}
