import { type LOCALES, SETTINGS, type SettingKey, type SettingView } from "@maane/shared"
import { type UseQueryResult, useQueryClient } from "@tanstack/react-query"
import {
  Activity,
  FileSearch,
  Link2,
  type LucideIcon,
  Mailbox,
  Send,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react"
import { type ReactNode, useRef, useState } from "react"
import { NavLink } from "react-router"
import { ApiError } from "../../api/client.ts"
import { api, qk } from "../../api/endpoints.ts"
import { errorText } from "../../api/errors.ts"
import { useI18n } from "../../i18n/i18n.tsx"
import { PageHead } from "../../shell/chrome.tsx"
import { usePageMeta } from "../../shell/pageMeta.tsx"
import { nativeName } from "../../shell/ShellTools.tsx"
import { useMounted } from "../../ui/mounted.ts"
import { SaveBar } from "../../ui/SaveBar.tsx"
import { ErrorState, Loading, StaleNote } from "../../ui/states.tsx"
import { showToast } from "../../ui/Toast.tsx"
import { useUnsaved } from "../../ui/unsaved.tsx"
import { AdminOnly } from "../AdminOnly.tsx"
import { FormError } from "../auth/parts.tsx"
import {
  labelKey,
  NO_DEFAULT,
  parseSetting,
  SETTINGS_PAGES,
  type SettingsPageId,
  sameValue,
  settingsPath,
  settingText,
} from "./values.ts"

type Draft = Partial<Record<SettingKey, string>>
type SettingsQuery = UseQueryResult<{ settings: SettingView[] }>

const PAGE_ICONS: Record<SettingsPageId, LucideIcon> = {
  status: Activity,
  general: SlidersHorizontal,
  security: ShieldCheck,
  graph: Mailbox,
  files: FileSearch,
  sending: Send,
  links: Link2,
}

export function SettingsAdmin({ page, children }: { page: SettingsPageId; children: ReactNode }) {
  const { t } = useI18n()
  return <AdminOnly title={t(`settings.area.${page}`)}>{children}</AdminOnly>
}

function SettingsNav() {
  const { t } = useI18n()
  return (
    <nav className="ui-settings-nav" aria-label={t("settings.navLabel")}>
      {SETTINGS_PAGES.map((page) => {
        const Icon = PAGE_ICONS[page]
        return (
          <NavLink key={page} to={settingsPath(page)} end className="ui-nav-item" data-settings-page={page}>
            <Icon aria-hidden="true" />
            <span>{t(`settings.area.${page}`)}</span>
          </NavLink>
        )
      })}
    </nav>
  )
}

export function SettingsFrame({
  page,
  children,
  footer,
}: {
  page: SettingsPageId
  children: ReactNode
  footer?: ReactNode
}) {
  const { t } = useI18n()
  const title = t(`settings.area.${page}`)
  usePageMeta(title, page === "status" ? [] : [{ label: t("settings.title"), to: "/settings" }])
  return (
    <div className="ui-page">
      <PageHead title={title} description={t(`settings.areaIntro.${page}`)} />
      <div className="ui-settings">
        <SettingsNav />
        <div className="ui-account">{children}</div>
      </div>
      {footer}
    </div>
  )
}

export type SettingsForm = ReturnType<typeof useSettingsForm>

export function useSettingsForm(page: SettingsPageId, query: SettingsQuery) {
  const { t } = useI18n()
  const queryClient = useQueryClient()
  const mounted = useMounted()
  const [draft, setDraft] = useState<Draft>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ key: SettingKey | null; text: string } | null>(null)
  const fields = useRef(new Map<SettingKey, HTMLInputElement | HTMLTextAreaElement>())
  const views = new Map((query.data?.settings ?? []).map((view) => [view.key, view]))
  const shown = (key: SettingKey) => {
    const view = views.get(key)
    return view ? settingText(key, view.value) : ""
  }

  const changed = (Object.keys(draft) as SettingKey[]).filter(
    (key) => draft[key] !== shown(key) && !sameValue(key, draft[key] ?? "", views.get(key)?.value),
  )
  useUnsaved(`settings-${page}`, { count: changed.length, kind: "leave" })

  const value = (key: SettingKey) => draft[key] ?? shown(key)
  const edit = (key: SettingKey, text: string) => {
    setDraft((current) => ({ ...current, [key]: text }))
    if (error?.key === key) setError(null)
  }
  const fieldRef = (key: SettingKey) => (element: HTMLInputElement | HTMLTextAreaElement | null) => {
    if (element) fields.current.set(key, element)
    else fields.current.delete(key)
  }

  const save = async () => {
    const body: Partial<Record<SettingKey, unknown>> = {}
    for (const key of changed) {
      const parsed = parseSetting(key, draft[key] ?? "")
      if (parsed === null) {
        setError({ key, text: t("settings.invalid", { field: t(labelKey(key)) }) })
        fields.current.get(key)?.focus()
        return
      }
      body[key] = parsed
    }
    const sent: Draft = {}
    for (const key of changed) sent[key] = draft[key]
    setBusy(true)
    setError(null)
    try {
      const saved = await api.saveSettings(body)
      if (!mounted.current) return
      queryClient.setQueryData(qk.settings, saved)
      setDraft((current) => {
        const next = { ...current }
        for (const key of Object.keys(sent) as SettingKey[]) if (next[key] === sent[key]) delete next[key]
        return next
      })
      showToast(t("settings.saved"), "success")
      await queryClient.invalidateQueries({ queryKey: qk.setupStatus })
      await queryClient.invalidateQueries({ queryKey: qk.settingsStatus })
      if ("scanner.address" in body) await queryClient.invalidateQueries({ queryKey: qk.scanner })
    } catch (failure) {
      const key = failure instanceof ApiError ? (failure.details.key as SettingKey | undefined) : undefined
      const field = key && views.has(key) ? t(labelKey(key)) : null
      setError({
        key: key ?? null,
        text: field ? t("settings.refusedField", { field, reason: errorText(t, failure) }) : errorText(t, failure),
      })
      if (failure instanceof ApiError && failure.code === "setting_locked")
        await queryClient.invalidateQueries({ queryKey: qk.settings })
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  const lockOf = (key: SettingKey) => {
    const view = views.get(key)
    return view?.locked ? { variable: view.variable } : null
  }

  const resetOf = (key: SettingKey) => {
    if (lockOf(key) || !views.has(key) || NO_DEFAULT.includes(key)) return null
    const fallback = SETTINGS[key].defaultValue
    if (sameValue(key, value(key), fallback)) return null
    const fallbackText = settingText(key, fallback)
    const label =
      key === "general.defaultLocale"
        ? nativeName(fallbackText as (typeof LOCALES)[number])
        : key === "scanner.unavailablePolicy"
          ? t(`settings.scannerPolicy.mode.${fallbackText}`)
          : key === "failover.security"
            ? t(`settings.sending.security.${fallbackText}`)
            : key === "links.tracking"
              ? t(`settings.linkTracking.mode.${fallbackText}`)
              : key === "files.blockedTypes"
                ? t("settings.blockedTypes.defaultList")
                : fallbackText
    return { label, onReset: () => edit(key, fallbackText) }
  }

  const field = (
    key: SettingKey,
    id: string,
    props: {
      className?: string
      ltr?: boolean
      numeric?: { min: number; max: number }
      secret?: { placeholder: string }
    },
  ) => (
    <input
      id={id}
      ref={fieldRef(key)}
      className={`ui-input ${props.className ?? ""}`.trim()}
      data-setting={key}
      type={props.numeric ? "number" : props.secret ? "password" : "text"}
      placeholder={props.secret?.placeholder}
      inputMode={props.numeric ? "numeric" : undefined}
      min={props.numeric?.min}
      max={props.numeric?.max}
      step={props.numeric ? 1 : undefined}
      dir={props.ltr || props.numeric ? "ltr" : undefined}
      spellCheck={props.ltr ? false : undefined}
      autoComplete={props.secret ? "new-password" : "off"}
      disabled={Boolean(lockOf(key))}
      value={value(key)}
      aria-invalid={error?.key === key ? true : undefined}
      onChange={(event) => edit(key, event.target.value)}
    />
  )

  const discard = () => {
    setDraft({})
    setError(null)
  }

  return { page, query, views, changed, error, busy, value, edit, fieldRef, field, lockOf, resetOf, save, discard }
}

export function SettingsFormFrame({ form, children }: { form: SettingsForm; children: () => ReactNode }) {
  const { t } = useI18n()
  const { query } = form
  let body: ReactNode
  if (query.isPending) body = <Loading label={t("settings.loading")} />
  else if (query.isError && !query.data)
    body = <ErrorState title={t("settings.failed")} error={query.error} onRetry={() => void query.refetch()} />
  else
    body = (
      <>
        <StaleNote failed={query.isError} />
        {children()}
        {form.error ? <FormError>{form.error.text}</FormError> : null}
      </>
    )
  return (
    <SettingsFrame
      page={form.page}
      footer={
        <SaveBar
          count={form.changed.length}
          busy={form.busy}
          onSave={() => void form.save()}
          onDiscard={form.discard}
        />
      }
    >
      {body}
    </SettingsFrame>
  )
}
