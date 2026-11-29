import { LOCALES } from "@maane/shared"
import { api, qk } from "../../api/endpoints.ts"
import { useI18n } from "../../i18n/i18n.tsx"
import { nativeName } from "../../shell/ShellTools.tsx"
import { EVERY, usePageQuery } from "../../ui/refresh.ts"
import { Group, Row } from "../parts.tsx"
import { SettingsAdmin, SettingsFormFrame, useSettingsForm } from "./form.tsx"
import { labelKey } from "./values.ts"

export function SettingsGeneralPage() {
  return (
    <SettingsAdmin page="general">
      <General />
    </SettingsAdmin>
  )
}

function General() {
  const { t } = useI18n()
  const query = usePageQuery({ queryKey: qk.settings, queryFn: api.settings, every: EVERY.slow })
  const form = useSettingsForm("general", query)
  const locale = "general.defaultLocale" as const
  return (
    <SettingsFormFrame form={form}>
      {() => (
        <Group id="settings-general" title={t("settings.general")}>
          <Row
            label={t(labelKey(locale))}
            hint={t("settings.defaultLocale.hint")}
            lock={form.lockOf(locale)}
            reset={form.resetOf(locale)}
          >
            <fieldset className="ui-seg" aria-label={t(labelKey(locale))}>
              {LOCALES.map((option) => (
                <button
                  key={option}
                  type="button"
                  lang={option}
                  aria-pressed={form.value(locale) === option}
                  disabled={Boolean(form.lockOf(locale))}
                  onClick={() => form.edit(locale, option)}
                >
                  {nativeName(option)}
                </button>
              ))}
            </fieldset>
          </Row>
        </Group>
      )}
    </SettingsFormFrame>
  )
}
