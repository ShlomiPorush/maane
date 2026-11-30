import { LINK_TRACKING } from "@maane/shared"
import { useId } from "react"
import { api, qk } from "../../api/endpoints.ts"
import { useI18n } from "../../i18n/i18n.tsx"
import { EVERY, usePageQuery } from "../../ui/refresh.ts"
import { Group, Row } from "../parts.tsx"
import { SettingsAdmin, SettingsFormFrame, useSettingsForm } from "./form.tsx"
import { labelKey } from "./values.ts"

export function SettingsLinksPage() {
  return (
    <SettingsAdmin page="links">
      <Links />
    </SettingsAdmin>
  )
}

function Links() {
  const { t } = useI18n()
  const query = usePageQuery({ queryKey: qk.settings, queryFn: api.settings, every: EVERY.slow })
  const form = useSettingsForm("links", query)
  const linkDomainId = useId()
  const tracking = "links.tracking" as const
  const linkDomain = "links.domain" as const
  return (
    <SettingsFormFrame form={form}>
      {() => (
        <Group id="settings-links" title={t("settings.linksGroup")} intro={t("settings.linksIntro")}>
          <Row
            label={t(labelKey(tracking))}
            hint={LINK_TRACKING.map((option) => (
              <span key={option} className="ui-set-desc-line">
                {t(`settings.linkTracking.explain.${option}`)}
              </span>
            ))}
            lock={form.lockOf(tracking)}
            reset={form.resetOf(tracking)}
          >
            <fieldset className="ui-seg" aria-label={t(labelKey(tracking))}>
              {LINK_TRACKING.map((option) => (
                <button
                  key={option}
                  type="button"
                  data-tracking={option}
                  aria-pressed={form.value(tracking) === option}
                  disabled={Boolean(form.lockOf(tracking))}
                  onClick={() => form.edit(tracking, option)}
                >
                  {t(`settings.linkTracking.mode.${option}`)}
                </button>
              ))}
            </fieldset>
          </Row>
          <Row
            label={t(labelKey(linkDomain))}
            hint={t("settings.linkDomain.hint", { example: "links.example.com" })}
            htmlFor={linkDomainId}
            lock={form.lockOf(linkDomain)}
          >
            {form.field(linkDomain, linkDomainId, { className: "ui-mono", ltr: true })}
          </Row>
        </Group>
      )}
    </SettingsFormFrame>
  )
}
