import { useId } from "react"
import { api, qk } from "../../api/endpoints.ts"
import { useI18n } from "../../i18n/i18n.tsx"
import { EVERY, usePageQuery } from "../../ui/refresh.ts"
import { Tag } from "../../ui/tags.tsx"
import { Group, Row } from "../parts.tsx"
import { CheckRow } from "./checks.tsx"
import { SettingsAdmin, SettingsFormFrame, useSettingsForm } from "./form.tsx"
import { labelKey } from "./values.ts"

export function SettingsGraphPage() {
  return (
    <SettingsAdmin page="graph">
      <Graph />
    </SettingsAdmin>
  )
}

function Graph() {
  const { t } = useI18n()
  const query = usePageQuery({ queryKey: qk.settings, queryFn: api.settings, every: EVERY.slow })
  const form = useSettingsForm("graph", query)
  const tenantId = useId()
  const clientId = useId()
  const secretId = useId()
  const mailboxId = useId()
  const tenant = "graph.tenantId" as const
  const client = "graph.clientId" as const
  const clientSecret = "graph.clientSecret" as const
  const mailbox = "graph.mailbox" as const
  return (
    <SettingsFormFrame form={form}>
      {() => {
        const secret = form.views.get(clientSecret)
        return (
          <Group id="settings-graph" title={t("settings.graphGroup")} intro={t("settings.graphIntro")}>
            <CheckRow check="graph" fieldsChanged={form.changed.length > 0} />
            <Row
              label={t(labelKey(tenant))}
              hint={t("settings.graphTenant.hint", { example: "example.onmicrosoft.com" })}
              htmlFor={tenantId}
              lock={form.lockOf(tenant)}
            >
              {form.field(tenant, tenantId, { className: "ui-mono", ltr: true })}
            </Row>
            <Row
              label={t(labelKey(client))}
              hint={t("settings.graphClient.hint")}
              htmlFor={clientId}
              lock={form.lockOf(client)}
            >
              {form.field(client, clientId, { className: "ui-mono", ltr: true })}
            </Row>
            <Row
              label={t(labelKey(clientSecret))}
              hint={t("settings.graphSecret.hint")}
              htmlFor={secretId}
              lock={form.lockOf(clientSecret)}
            >
              <span className="ui-scanner-line">
                <Tag tone={secret?.set ? "ok" : "neutral"}>
                  {secret?.set ? t("settings.graphSecret.set") : t("settings.graphSecret.notSet")}
                </Tag>
              </span>
              {form.field(clientSecret, secretId, {
                className: "ui-mono",
                ltr: true,
                secret: {
                  placeholder: secret?.set ? t("settings.graphSecret.replace") : t("settings.graphSecret.enter"),
                },
              })}
            </Row>
            <Row
              label={t(labelKey(mailbox))}
              hint={t("settings.graphMailbox.hint", { example: "intake@example.com" })}
              htmlFor={mailboxId}
              lock={form.lockOf(mailbox)}
            >
              {form.field(mailbox, mailboxId, { ltr: true })}
            </Row>
          </Group>
        )
      }}
    </SettingsFormFrame>
  )
}
