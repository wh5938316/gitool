import { createFileRoute } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"

import { BookBookmarkIcon, CursorRaysIcon } from "@/components/icons"
import { EmptyState } from "@/components/page"
import { HERE } from "@/features/machines/where"
import { useRepositories } from "@/features/repos/queries"
import { AddRepositoryButton } from "@/features/repos/Sidebar"

export const Route = createFileRoute("/_app/")({
  component: Home,
})

function Home() {
  const { t } = useTranslation()
  const repositories = useRepositories(HERE)
  const empty = repositories.data?.length === 0
  return (
    <div className="mp-view flex flex-1 flex-col items-center justify-center p-8" data-state="home">
      {empty ? (
        <EmptyState
          icon={<BookBookmarkIcon />}
          title={t("app.home.noRepositories")}
          className="w-full max-w-md border-solid bg-card"
        >
          <p>{t("app.home.noRepositoriesHelp")}</p>
          <AddRepositoryButton className="mt-3" />
        </EmptyState>
      ) : (
        <EmptyState
          icon={<CursorRaysIcon />}
          title={t("app.home.chooseRepository")}
          className="w-full max-w-md border-none"
        />
      )}
    </div>
  )
}
