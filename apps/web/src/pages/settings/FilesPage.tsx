import { SCAN_TIMEOUT_MAX_SECONDS, SCAN_TIMEOUT_MIN_SECONDS, SCANNER_POLICIES, SETTINGS } from "@maane/shared"
import { useId } from "react"
import { api, qk } from "../../api/endpoints.ts"
import { useI18n } from "../../i18n/i18n.tsx"
import { EVERY, usePageQuery } from "../../ui/refresh.ts"
import { Group, Row } from "../parts.tsx"
import { ScannerRow } from "./checks.tsx"
import { SettingsAdmin, SettingsFormFrame, useSettingsForm } from "./form.tsx"
import { labelKey, MAX_MB_MAX, MAX_MB_MIN } from "./values.ts"

export function SettingsFilesPage() {
  return (
    <SettingsAdmin page="files">
      <Files />
    </SettingsAdmin>
  )
}

function Files() {
  const { t } = useI18n()
  const query = usePageQuery({ queryKey: qk.settings, queryFn: api.settings, every: EVERY.slow })
  const form = useSettingsForm("files", query)
  const addressId = useId()
  const maxId = useId()
  const scanTimeoutId = useId()
  const typesId = useId()
  const address = "scanner.address" as const
  const policy = "scanner.unavailablePolicy" as const
  const scanTimeout = "scanner.scanTimeoutSeconds" as const
  const maxBytes = "files.maxBytes" as const
  const types = "files.blockedTypes" as const
  return (
    <SettingsFormFrame form={form}>
      {() => (
        <Group id="settings-files" title={t("settings.files")} intro={t("settings.filesIntro")}>
          <ScannerRow addressChanged={form.changed.includes(address)} />
          <Row
            label={t(labelKey(address))}
            hint={t("settings.scannerAddress.hint", {
              form: "host:port",
              bundled: SETTINGS["scanner.address"].defaultValue,
              alerts: "AlertExceedsMax, AlertEncrypted, AlertEncryptedArchive, AlertEncryptedDoc",
              stream: "StreamMaxLength",
            })}
            htmlFor={addressId}
            lock={form.lockOf(address)}
            reset={form.resetOf(address)}
          >
            {form.field(address, addressId, { className: "ui-mono", ltr: true })}
          </Row>
          <Row
            label={t(labelKey(scanTimeout))}
            hint={t("settings.scanTimeout.hint", { min: SCAN_TIMEOUT_MIN_SECONDS, max: SCAN_TIMEOUT_MAX_SECONDS })}
            htmlFor={scanTimeoutId}
            lock={form.lockOf(scanTimeout)}
            reset={form.resetOf(scanTimeout)}
          >
            {form.field(scanTimeout, scanTimeoutId, {
              className: "ui-input-num",
              numeric: { min: SCAN_TIMEOUT_MIN_SECONDS, max: SCAN_TIMEOUT_MAX_SECONDS },
            })}
          </Row>
          <Row
            label={t(labelKey(policy))}
            hint={SCANNER_POLICIES.map((option) => (
              <span key={option} className="ui-set-desc-line">
                {t(`settings.scannerPolicy.explain.${option}`)}
              </span>
            ))}
            lock={form.lockOf(policy)}
            reset={form.resetOf(policy)}
          >
            <fieldset className="ui-seg" aria-label={t(labelKey(policy))}>
              {SCANNER_POLICIES.map((option) => (
                <button
                  key={option}
                  type="button"
                  data-policy={option}
                  aria-pressed={form.value(policy) === option}
                  disabled={Boolean(form.lockOf(policy))}
                  onClick={() => form.edit(policy, option)}
                >
                  {t(`settings.scannerPolicy.mode.${option}`)}
                </button>
              ))}
            </fieldset>
          </Row>
          <Row
            label={t(labelKey(maxBytes))}
            hint={t("settings.maxBytes.hint", { min: MAX_MB_MIN, max: MAX_MB_MAX })}
            htmlFor={maxId}
            lock={form.lockOf(maxBytes)}
            reset={form.resetOf(maxBytes)}
          >
            {form.field(maxBytes, maxId, { className: "ui-input-num", numeric: { min: MAX_MB_MIN, max: MAX_MB_MAX } })}
          </Row>
          <Row
            label={t(labelKey(types))}
            hint={t("settings.blockedTypes.hint")}
            htmlFor={typesId}
            lock={form.lockOf(types)}
            reset={form.resetOf(types)}
          >
            <textarea
              id={typesId}
              ref={form.fieldRef(types)}
              className="ui-input ui-textarea ui-mono"
              dir="ltr"
              rows={5}
              spellCheck={false}
              autoComplete="off"
              disabled={Boolean(form.lockOf(types))}
              value={form.value(types)}
              aria-invalid={form.error?.key === types ? true : undefined}
              onChange={(event) => form.edit(types, event.target.value)}
            />
          </Row>
        </Group>
      )}
    </SettingsFormFrame>
  )
}
