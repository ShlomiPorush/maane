import { CHECK_SETTINGS, type SettingKey, SMTP_SECURITIES, type WebhookSecretsView } from "@maane/shared"
import { useQueryClient } from "@tanstack/react-query"
import { useId, useState } from "react"
import { api, qk } from "../../api/endpoints.ts"
import { errorText } from "../../api/errors.ts"
import { useI18n } from "../../i18n/i18n.tsx"
import { Copyable } from "../../ui/Copyable.tsx"
import { confirmDialog } from "../../ui/confirm.tsx"
import { EVERY, usePageQuery } from "../../ui/refresh.ts"
import { showToast } from "../../ui/Toast.tsx"
import { Tag } from "../../ui/tags.tsx"
import { Group, Row } from "../parts.tsx"
import { CheckRow } from "./checks.tsx"
import { SettingsAdmin, type SettingsForm, SettingsFormFrame, useSettingsForm } from "./form.tsx"
import { labelKey, SENDING_CODE, SENDING_SECRETS } from "./values.ts"

const SMTP2GO_KEYS: readonly SettingKey[] = CHECK_SETTINGS.smtp2go
const FAILOVER_KEYS: readonly SettingKey[] = CHECK_SETTINGS.failover

export function SettingsSendingPage() {
  return (
    <SettingsAdmin page="sending">
      <Sending />
    </SettingsAdmin>
  )
}

function Sending() {
  const { t } = useI18n()
  const queryClient = useQueryClient()
  const query = usePageQuery({ queryKey: qk.settings, queryFn: api.settings, every: EVERY.slow })
  const form = useSettingsForm("sending", query)
  const ids = useId()
  const row = (key: SettingKey) => <SendingRow key={key} form={form} settingKey={key} id={`${ids}-${key}`} />
  return (
    <SettingsFormFrame form={form}>
      {() => (
        <>
          <Group id="settings-smtp2go" title={t("settings.sending.smtp2goTitle")} intro={t("settings.sending.intro")}>
            <CheckRow check="smtp2go" fieldsChanged={form.changed.some((key) => SMTP2GO_KEYS.includes(key))} />
            {SMTP2GO_KEYS.map(row)}
            {row("smtp2go.apiKey")}
            <WebhookRow
              set={Boolean(form.views.get("smtp2go.webhookPath")?.set && form.views.get("smtp2go.webhookToken")?.set)}
              onMade={() => void queryClient.invalidateQueries({ queryKey: qk.settings })}
            />
          </Group>
          <Group
            id="settings-failover"
            title={t("settings.sending.failoverTitle")}
            intro={t("settings.sending.failoverIntro")}
          >
            <CheckRow check="failover" fieldsChanged={form.changed.some((key) => FAILOVER_KEYS.includes(key))} />
            {FAILOVER_KEYS.map(row)}
            {row("mail.bounceAddress")}
          </Group>
        </>
      )}
    </SettingsFormFrame>
  )
}

function SendingRow({ form, settingKey: key, id }: { form: SettingsForm; settingKey: SettingKey; id: string }) {
  const { t } = useI18n()
  const label = t(labelKey(key))
  const hint = t(`settings.sending.${key}.hint`, { example: "bounces@example.com" })
  if (key === "failover.security")
    return (
      <Row label={label} hint={hint} lock={form.lockOf(key)} reset={form.resetOf(key)}>
        <fieldset className="ui-seg" aria-label={label}>
          {SMTP_SECURITIES.map((option) => (
            <button
              key={option}
              type="button"
              data-security={option}
              aria-pressed={form.value(key) === option}
              disabled={Boolean(form.lockOf(key))}
              onClick={() => form.edit(key, option)}
            >
              {t(`settings.sending.security.${option}`)}
            </button>
          ))}
        </fieldset>
      </Row>
    )
  const stored = form.views.get(key)
  const isSecret = SENDING_SECRETS.includes(key)
  const isPort = key === "smtp2go.port" || key === "failover.port"
  return (
    <Row label={label} hint={hint} htmlFor={id} lock={form.lockOf(key)} reset={form.resetOf(key)}>
      {isSecret ? (
        <span className="ui-scanner-line">
          <Tag tone={stored?.set ? "ok" : "neutral"}>
            {stored?.set ? t("settings.graphSecret.set") : t("settings.graphSecret.notSet")}
          </Tag>
        </span>
      ) : null}
      {form.field(key, id, {
        className: isPort ? "ui-input-num" : isSecret || SENDING_CODE.includes(key) ? "ui-mono" : undefined,
        ltr: true,
        numeric: isPort ? { min: 1, max: 65535 } : undefined,
        secret: isSecret
          ? { placeholder: stored?.set ? t("settings.graphSecret.replace") : t("settings.sending.enterSecret") }
          : undefined,
      })}
    </Row>
  )
}

function WebhookRow({ set, onMade }: { set: boolean; onMade: () => void }) {
  const { t } = useI18n()
  const [busy, setBusy] = useState(false)
  const [made, setMade] = useState<WebhookSecretsView | null>(null)

  const make = async () => {
    if (set || made) {
      const yes = await confirmDialog({
        title: t("settings.sending.webhook.replaceTitle"),
        message: t("settings.sending.webhook.replaceMessage"),
        confirmText: t("settings.sending.webhook.replace"),
      })
      if (!yes) return
    }
    setBusy(true)
    try {
      const secrets = await api.generateWebhook()
      setMade(secrets)
      showToast(t("settings.sending.webhook.done"), "success")
      onMade()
    } catch (failure) {
      showToast(errorText(t, failure), "error")
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Row
        label={t("settings.sending.smtp2go.webhookPath.label")}
        hint={t("settings.sending.smtp2go.webhookPath.hint")}
      >
        <div className="ui-scanner" aria-live="polite" data-webhook={set || made ? "set" : "not-set"}>
          <span className="ui-scanner-line">
            <Tag tone={set || made ? "ok" : "neutral"}>
              {set || made ? t("settings.sending.webhook.set") : t("settings.sending.webhook.notSet")}
            </Tag>
          </span>
          <span className="ui-scanner-note">
            {made
              ? t("settings.sending.webhook.shownOnce")
              : set
                ? t("settings.sending.webhook.setNote")
                : t("settings.sending.webhook.notSetNote")}
          </span>
          {made ? (
            <span className="ui-secret" data-webhook-url="">
              <span className="ui-label">{t("settings.sending.webhook.url")}</span>{" "}
              <Copyable value={made.url} dir="ltr" />
            </span>
          ) : null}
        </div>
        <button
          type="button"
          className="ui-btn ui-btn-sm"
          disabled={busy}
          aria-busy={busy || undefined}
          data-webhook-make=""
          onClick={() => void make()}
        >
          {set || made ? t("settings.sending.webhook.replace") : t("settings.sending.webhook.generate")}
        </button>
      </Row>
      {made ? (
        <Row
          label={t("settings.sending.smtp2go.webhookToken.label")}
          hint={t("settings.sending.smtp2go.webhookToken.hint")}
        >
          <span className="ui-secret" data-webhook-token="">
            <span className="ui-label">{t("settings.sending.webhook.token")}</span>{" "}
            <Copyable value={made.token} dir="ltr" />
          </span>
        </Row>
      ) : null}
    </>
  )
}
