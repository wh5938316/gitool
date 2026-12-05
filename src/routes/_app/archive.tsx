import { createFileRoute } from "@tanstack/react-router"

import { ArchivePage } from "@/features/repos/ArchivePage"

/** `/archive`: archived repositories, to restore or to delete for good. */
export const Route = createFileRoute("/_app/archive")({
  component: ArchivePage,
})
