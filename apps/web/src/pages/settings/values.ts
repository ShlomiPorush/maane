import {
  BLOCKED_TYPE,
  BLOCKED_TYPES_MAX,
  CHECK_SETTINGS,
  FILES_MAX_BYTES_MAX,
  FILES_MAX_BYTES_MIN,
  GRAPH_SECRET_MAX,
  isClientId,
  isHostName,
  isLinkDomain,
  isMailbox,
  isTenantId,
  LINK_TRACKING,
  LOCALES,
  MEGABYTE,
  normalizeBlockedTypes,
  parseScannerAddress,
  SCAN_TIMEOUT_MAX_SECONDS,
  SCAN_TIMEOUT_MIN_SECONDS,
  SCANNER_POLICIES,
  type SettingKey,
  SMTP_SECURITIES,
} from "@maane/shared"

export const SETTING_AREAS = {
  general: ["general.defaultLocale"],
  security: ["security.sessionDays"],
  graph: CHECK_SETTINGS.graph,
  files: [
    "scanner.address",
    "scanner.unavailablePolicy",
    "scanner.scanTimeoutSeconds",
    "files.maxBytes",
    "files.blockedTypes",
  ],
  sending: [
    ...CHECK_SETTINGS.smtp2go,
    "smtp2go.apiKey",
    "smtp2go.webhookPath",
    "smtp2go.webhookToken",
    ...CHECK_SETTINGS.failover,
    "mail.bounceAddress",
  ],
  links: ["links.tracking", "links.domain"],
} as const satisfies Record<string, readonly SettingKey[]>

export type SettingArea = keyof typeof SETTING_AREAS

export const SETTINGS_PAGES = ["status", ...(Object.keys(SETTING_AREAS) as SettingArea[])] as const
export type SettingsPageId = (typeof SETTINGS_PAGES)[number]

export const settingsPath = (page: SettingsPageId) => (page === "status" ? "/settings" : `/settings/${page}`)

export const SETTING_ROWS: readonly SettingKey[] = Object.values(SETTING_AREAS).flat()

export const SENDING_SECRETS: readonly SettingKey[] = ["smtp2go.password", "smtp2go.apiKey", "failover.password"]
export const SENDING_CODE: readonly SettingKey[] = ["smtp2go.host", "smtp2go.user", "failover.host", "failover.user"]

export const SESSION_DAYS_MIN = 1
export const SESSION_DAYS_MAX = 90
export const MAX_MB_MIN = FILES_MAX_BYTES_MIN / MEGABYTE
export const MAX_MB_MAX = FILES_MAX_BYTES_MAX / MEGABYTE

export const NO_DEFAULT: readonly SettingKey[] = [
  ...CHECK_SETTINGS.graph,
  "smtp2go.user",
  "smtp2go.password",
  "smtp2go.apiKey",
  "failover.host",
  "failover.user",
  "failover.password",
  "mail.bounceAddress",
  "links.domain",
]

const secretText = (text: string) => (text.length <= GRAPH_SECRET_MAX && /^\S(?:[^\r\n]*\S)?$/.test(text) ? text : null)

export function settingText(key: SettingKey, value: unknown): string {
  if (key === "files.maxBytes" && typeof value === "number") return String(value / MEGABYTE)
  if (key === "files.blockedTypes" && Array.isArray(value)) return value.join(", ")
  return String(value ?? "")
}

export function parseSetting(key: SettingKey, text: string): unknown {
  if (key === "security.sessionDays") {
    if (!/^\d{1,3}$/.test(text.trim())) return null
    const days = Number(text.trim())
    return days >= SESSION_DAYS_MIN && days <= SESSION_DAYS_MAX ? days : null
  }
  if (key === "scanner.scanTimeoutSeconds") {
    if (!/^\d{1,3}$/.test(text.trim())) return null
    const seconds = Number(text.trim())
    return seconds >= SCAN_TIMEOUT_MIN_SECONDS && seconds <= SCAN_TIMEOUT_MAX_SECONDS ? seconds : null
  }
  if (key === "files.maxBytes") {
    if (!/^\d{1,3}$/.test(text.trim())) return null
    const megabytes = Number(text.trim())
    return megabytes >= MAX_MB_MIN && megabytes <= MAX_MB_MAX ? megabytes * MEGABYTE : null
  }
  if (key === "files.blockedTypes") {
    const list = normalizeBlockedTypes(text)
    return list.length <= BLOCKED_TYPES_MAX && list.every((entry) => BLOCKED_TYPE.test(entry)) ? list : null
  }
  if (key === "scanner.address") return parseScannerAddress(text.trim()) ? text.trim() : null
  if (key === "graph.tenantId") return text.trim() === "" || isTenantId(text.trim()) ? text.trim() : null
  if (key === "graph.clientId") return text.trim() === "" || isClientId(text.trim()) ? text.trim() : null
  if (key === "graph.mailbox") return text.trim() === "" || isMailbox(text.trim()) ? text.trim().toLowerCase() : null
  if (key === "graph.clientSecret" || SENDING_SECRETS.includes(key)) return secretText(text)
  if (key === "smtp2go.port" || key === "failover.port") {
    if (!/^\d{1,5}$/.test(text.trim())) return null
    const port = Number(text.trim())
    return port >= 1 && port <= 65535 ? port : null
  }
  if (key === "smtp2go.host" || key === "failover.host")
    return text.trim() === "" || isHostName(text.trim()) ? text.trim() : null
  if (key === "smtp2go.user" || key === "failover.user")
    return text.trim().length <= 255 && !/[\r\n]/.test(text) ? text.trim() : null
  if (key === "mail.bounceAddress")
    return text.trim() === "" || isMailbox(text.trim()) ? text.trim().toLowerCase() : null
  if (key === "failover.security") return (SMTP_SECURITIES as readonly string[]).includes(text) ? text : null
  if (key === "links.tracking") return (LINK_TRACKING as readonly string[]).includes(text) ? text : null
  if (key === "links.domain")
    return text.trim() === "" || isLinkDomain(text.trim().toLowerCase()) ? text.trim().toLowerCase() : null
  if (key === "scanner.unavailablePolicy") return (SCANNER_POLICIES as readonly string[]).includes(text) ? text : null
  return (LOCALES as readonly string[]).includes(text) ? text : null
}

export function sameValue(key: SettingKey, text: string, value: unknown): boolean {
  const parsed = parseSetting(key, text)
  return parsed !== null && JSON.stringify(parsed) === JSON.stringify(value)
}

export function engineOf(version: string | null): { version: string; signatures: string } | null {
  const match = version ? /^ClamAV ([^/\s]+)\/(\d+)/.exec(version) : null
  return match?.[1] && match[2] ? { version: match[1], signatures: match[2] } : null
}

export function labelKey(key: SettingKey): string {
  if (key === "general.defaultLocale") return "settings.defaultLocale.label"
  if (key === "scanner.address") return "settings.scannerAddress.label"
  if (key === "scanner.unavailablePolicy") return "settings.scannerPolicy.label"
  if (key === "scanner.scanTimeoutSeconds") return "settings.scanTimeout.label"
  if (key === "files.maxBytes") return "settings.maxBytes.label"
  if (key === "files.blockedTypes") return "settings.blockedTypes.label"
  if (key === "graph.tenantId") return "settings.graphTenant.label"
  if (key === "graph.clientId") return "settings.graphClient.label"
  if (key === "graph.clientSecret") return "settings.graphSecret.label"
  if (key === "graph.mailbox") return "settings.graphMailbox.label"
  if (key === "links.tracking") return "settings.linkTracking.label"
  if (key === "links.domain") return "settings.linkDomain.label"
  if (key.startsWith("smtp2go.") || key.startsWith("failover.") || key === "mail.bounceAddress")
    return `settings.sending.${key}.label`
  return "settings.sessionDays.label"
}
