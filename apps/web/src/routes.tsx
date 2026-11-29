import type { ComponentType } from "react"
import { createBrowserRouter, type RouteObject } from "react-router"
import { AccountPage } from "./pages/AccountPage.tsx"
import { AuditPage } from "./pages/AuditPage.tsx"
import { EnrollPage } from "./pages/auth/EnrollPage.tsx"
import { LoginPage } from "./pages/auth/LoginPage.tsx"
import { SetupPage } from "./pages/auth/SetupPage.tsx"
import { CategoriesPage } from "./pages/CategoriesPage.tsx"
import { ImportPage } from "./pages/ImportPage.tsx"
import { IntakePage } from "./pages/IntakePage.tsx"
import { NotFoundPage } from "./pages/NotFoundPage.tsx"
import { OrganizationPage } from "./pages/OrganizationPage.tsx"
import { OrganizationsPage } from "./pages/OrganizationsPage.tsx"
import { SettingsFilesPage } from "./pages/settings/FilesPage.tsx"
import { SettingsGeneralPage } from "./pages/settings/GeneralPage.tsx"
import { SettingsGraphPage } from "./pages/settings/GraphPage.tsx"
import { SettingsLinksPage } from "./pages/settings/LinksPage.tsx"
import { SettingsSecurityPage } from "./pages/settings/SecurityPage.tsx"
import { SettingsSendingPage } from "./pages/settings/SendingPage.tsx"
import { SettingsStatusPage } from "./pages/settings/StatusPage.tsx"
import { TicketPage } from "./pages/TicketPage.tsx"
import { TicketsPage } from "./pages/TicketsPage.tsx"
import { UsersPage } from "./pages/UsersPage.tsx"
import { Root } from "./shell/Root.tsx"
import { Shell } from "./shell/Shell.tsx"

type PageRoute = { id: string; path: string; Component: ComponentType }

export const PAGES: readonly PageRoute[] = [
  { id: "home", path: "/", Component: TicketsPage },
  { id: "ticket", path: "/tickets/:number", Component: TicketPage },
  { id: "intake", path: "/intake", Component: IntakePage },
  { id: "organizations", path: "/organizations", Component: OrganizationsPage },
  { id: "organization", path: "/organizations/:id", Component: OrganizationPage },
  { id: "categories", path: "/categories", Component: CategoriesPage },
  { id: "import", path: "/import", Component: ImportPage },
  { id: "users", path: "/users", Component: UsersPage },
  { id: "settings", path: "/settings", Component: SettingsStatusPage },
  { id: "settings-general", path: "/settings/general", Component: SettingsGeneralPage },
  { id: "settings-security", path: "/settings/security", Component: SettingsSecurityPage },
  { id: "settings-graph", path: "/settings/graph", Component: SettingsGraphPage },
  { id: "settings-files", path: "/settings/files", Component: SettingsFilesPage },
  { id: "settings-sending", path: "/settings/sending", Component: SettingsSendingPage },
  { id: "settings-links", path: "/settings/links", Component: SettingsLinksPage },
  { id: "audit", path: "/audit", Component: AuditPage },
  { id: "account", path: "/account", Component: AccountPage },
  { id: "not-found", path: "*", Component: NotFoundPage },
]

export const ROUTES: RouteObject[] = [
  {
    element: <Root />,
    children: [
      { path: "/login", element: <LoginPage /> },
      { path: "/setup", element: <SetupPage /> },
      { path: "/enroll", element: <EnrollPage /> },
      {
        element: <Shell />,
        children: PAGES.map(({ path, Component }) => ({ path, element: <Component /> })),
      },
    ],
  },
]

export function createRouter() {
  return createBrowserRouter(ROUTES)
}
