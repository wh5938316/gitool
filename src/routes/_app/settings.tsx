import { createFileRoute } from "@tanstack/react-router"

import { SettingsPage } from "@/features/settings/SettingsPage"

/** `/settings`: which git and gh are used, and where their PATH came from. */
export const Route = createFileRoute("/_app/settings")({
  component: SettingsPage,
})
