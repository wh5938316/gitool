import { Link, useNavigate, useParams } from "@tanstack/react-router"
import { useState } from "react"
import { useTranslation } from "react-i18next"

import { ErrorNotice } from "@/components/error-notice"
import {
  ArchiveIcon,
  BookBookmarkIcon,
  CloneIcon,
  CodeBranchIcon,
  FolderPlusIcon,
  GearIcon,
  XmarkIcon,
} from "@/components/icons"
import { useModalOpen } from "@/components/modal-state"
import { MenuRow } from "@/components/row-menu"
import { Dot } from "@/components/status"
import { copyAndSay } from "@/components/status-pill"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { messageOf } from "@/features/diff/load"
import { AddOnMachineDialog } from "@/features/machines/AddOnMachineDialog"
import { useChosenMachine } from "@/features/machines/chosen"
import { thereOf, useMachines } from "@/features/machines/list"
import { MachineDrawer } from "@/features/machines/MachineDrawer"
import { MachineSwitcher } from "@/features/machines/MachineSwitcher"
import { archiveLink, branchesLink, machineLink } from "@/features/machines/routes"
import { HERE, type RepoRef, type Where, localRepo, repoAt } from "@/features/machines/where"
import { TextWithPaths } from "@/features/paths/PathLabel"
import { pickRepositoryFolder } from "@/features/repos/folder-picker"
import { NAV_HIGHLIGHT, useNavHighlight } from "@/features/repos/nav-highlight"
import {
  useAddRepository,
  useArchiveRepository,
  useArchivedRepositories,
  useRepositories,
} from "@/features/repos/queries"
import { UpdatePill } from "@/features/update/UpdateDialog"
import type { Repository } from "@/lib/bindings/Repository"
import { cn } from "@/lib/utils"

/**
 * What adding a repository said: the backend's error (`paths`: paths that may appear in it,
 * shown short like every path), or that the folder was listed already or restored from the
 * archive (worded when shown, in the language of the moment).
 */
type Notice =
  | { kind: "error"; text: string; paths: ReadonlyArray<string> }
  | { kind: "info"; outcome: "alreadyListed" | "restored"; name: string }

/** Adds a repository through the folder picker and says how it went. */
function useAddFlow() {
  // A folder of this Mac, chosen in its picker.
  const add = useAddRepository(HERE)
  const navigate = useNavigate()
  const [notice, setNotice] = useState<Notice>()
  const start = async () => {
    const path = await pickRepositoryFolder(HERE)
    if (path === null) return
    setNotice(undefined)
    add.mutate(path, {
      onSuccess: ({ repository, outcome }) => {
        if (outcome === "alreadyRegistered")
          setNotice({ kind: "info", outcome: "alreadyListed", name: repository.name })
        if (outcome === "restored")
          setNotice({ kind: "info", outcome: "restored", name: repository.name })
        void navigate(branchesLink(localRepo(repository.id)))
      },
      onError: (error) => {
        setNotice({ kind: "error", text: messageOf(error), paths: [path] })
      },
    })
  }
  return { start, pending: add.isPending, notice, dismiss: () => setNotice(undefined) }
}

/** The big "Add repository" button of the empty home page. */
export function AddRepositoryButton({ className }: { className?: string }) {
  const { t } = useTranslation()
  const flow = useAddFlow()
  return (
    <div className={cn("flex flex-col items-center gap-2", className)}>
      <Button
        type="button"
        size="lg"
        data-action="add-repository"
        disabled={flow.pending}
        onClick={() => {
          void flow.start()
        }}
      >
        <FolderPlusIcon />
        {t("repos.add.button")}
      </Button>
      <NoticeLine notice={flow.notice} />
    </div>
  )
}

function NoticeLine({ notice, onDismiss }: { notice: Notice | undefined; onDismiss?: () => void }) {
  const { t } = useTranslation()
  if (notice === undefined) return null
  return (
    <div
      role={notice.kind === "error" ? "alert" : "status"}
      data-add-notice={notice.kind}
      className="flex items-start gap-2 rounded-lg border border-line bg-card py-1.5 pr-1 pl-2 text-cap text-pretty text-fg-2"
    >
      {notice.kind === "error" && (
        <Dot tone="err" label={t("common.notice.error")} className="mt-[3px]" />
      )}
      <p className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {notice.kind === "error" ? (
          <TextWithPaths text={notice.text} paths={notice.paths} />
        ) : notice.outcome === "alreadyListed" ? (
          t("repos.add.alreadyListed", { name: notice.name })
        ) : (
          t("repos.add.restored", { name: notice.name })
        )}
      </p>
      {onDismiss !== undefined && (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t("common.notice.dismiss")}
          onClick={onDismiss}
        >
          <XmarkIcon />
        </Button>
      )}
    </div>
  )
}

/**
 * One line of the sidebar: icon, name, and what is at its end. Shared by its lists. The
 * chosen one is raised by the list's highlight beneath it (`useNavHighlight`), which springs
 * from row to row; a row only darkens its words, and greys on hover when it is not chosen.
 */
const SIDE_ROW =
  "group/row relative z-[1] flex h-[30px] w-full items-center rounded-lg text-sm text-fg-2 transition-colors duration-200 ease-mp hover:text-fg not-has-data-[status=active]:hover:bg-pill has-data-[status=active]:font-medium has-data-[status=active]:text-fg"
const SIDE_LINK =
  "flex h-full min-w-0 flex-1 items-center gap-[9px] rounded-lg px-2 focus-visible:outline-offset-[-2px] [&>svg]:size-[15px] [&>svg]:shrink-0 [&>svg]:text-muted-foreground data-[status=active]:[&>svg]:text-fg"

/** The repositories in the list, adding them, and the ways to the archive and Settings. */
export function Sidebar() {
  const { t } = useTranslation()
  // The machine whose repositories are listed: This Mac, or one chosen in the switcher (shown
  // only once other machines are in the list). One not reached in this run has no list.
  const machines = useMachines()
  const chosenId = useChosenMachine()
  const chosen = machines.machines.find((one) => one.entry.id === chosenId)
  const there = chosen === undefined ? null : thereOf(chosen)
  const where: Where = there ?? HERE
  const listed = chosen === undefined || there !== null
  const down = chosen !== undefined && chosen.state.state !== "connected"
  const repositories = useRepositories(where)
  const archived = useArchivedRepositories(where)
  const flow = useAddFlow()
  const archive = useArchiveRepository()
  const navigate = useNavigate()
  const params = useParams({ strict: false })
  const [details, setDetails] = useState<string | null>(null)
  const [addingThere, setAddingThere] = useState(false)
  // Archiving can be undone from the archive, so it needs no confirmation.
  const archiveRepository = (repository: Repository) => {
    archive.mutate(repoAt(where, repository.id), {
      onSuccess: () => {
        const shown =
          params.repoId === String(repository.id) &&
          (params.machineId ?? null) === (chosen?.entry.id ?? null)
        if (!shown) return
        if (chosen === undefined) void navigate({ to: "/" })
        else void navigate(machineLink(chosen.entry.id))
      },
    })
  }
  const addLabel =
    chosen === undefined
      ? t("repos.add.button")
      : t("machines.sidebar.addOn", { machine: chosen.entry.name })
  // A machine not reached in this run has no archive to count: nothing of this Mac's stands in.
  const archivedCount = listed ? archived.data?.length : undefined
  // Inert while a dialog or the drawer is open (Magpie's rule 11).
  const covered = useModalOpen()
  // The list is drawn once the repositories are read; the foot at once.
  const list = useNavHighlight()
  const foot = useNavHighlight()

  return (
    <aside
      aria-label={t("repos.sidebar.repositories")}
      inert={covered}
      className="flex w-[212px] shrink-0 flex-col border-r-[0.5px] border-line bg-sidebar text-sidebar-foreground"
    >
      <div className="flex h-[46px] shrink-0 items-center justify-between pr-2.5 pl-3.5">
        <span className="flex items-center gap-1.5 text-[13.5px] font-semibold tracking-[0.01em] text-fg">
          <CodeBranchIcon className="size-4" />
          gitool
        </span>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={addLabel}
                data-action="add-repository"
                disabled={chosen === undefined ? flow.pending : down}
                onClick={() => {
                  if (chosen === undefined) void flow.start()
                  else setAddingThere(true)
                }}
              />
            }
          >
            <FolderPlusIcon />
          </TooltipTrigger>
          <TooltipContent side="bottom">{addLabel}</TooltipContent>
        </Tooltip>
      </div>
      {machines.machines.length > 0 && (
        <MachineSwitcher machines={machines.machines} chosen={chosen} onDetails={setDetails} />
      )}
      {flow.notice !== undefined && (
        <div className="px-2.5 pb-1.5">
          <NoticeLine notice={flow.notice} onDismiss={flow.dismiss} />
        </div>
      )}
      {archive.isError && (
        <div className="px-2.5 pb-1.5">
          <ErrorNotice
            title={t("repos.sidebar.couldNotArchive")}
            message={messageOf(archive.error)}
          />
        </div>
      )}
      {/* The scroll bar's room is always kept (8px, the right padding less that), so the rows are
          as wide when the list scrolls as when it does not. */}
      <nav
        aria-label={t("repos.sidebar.list")}
        className={cn(
          "min-h-0 flex-1 overflow-y-scroll pr-0.5 pb-2.5 pl-2.5",
          // Another machine's list while it is not connected: as last read, faded.
          down && "opacity-55"
        )}
      >
        <h2 className="flex h-6 items-center px-2 text-label font-semibold tracking-[0.05em] text-muted-foreground uppercase">
          {t("repos.sidebar.repositories")}
        </h2>
        {!listed ? null : repositories.isPending ? (
          <div className="flex flex-col gap-1.5 px-1 pt-1">
            <Skeleton className="h-5" />
            <Skeleton className="h-5 w-3/4" />
          </div>
        ) : repositories.isError ? (
          <ErrorNotice
            title={t("repos.sidebar.couldNotReadList")}
            message={messageOf(repositories.error)}
            className="mt-1"
          />
        ) : repositories.data.length === 0 ? (
          <p className="px-2 py-1 text-cap text-muted-foreground">{t("repos.sidebar.none")}</p>
        ) : (
          <ul ref={list} className="relative flex flex-col gap-px">
            <li aria-hidden data-nav-hl hidden className={NAV_HIGHLIGHT} />
            {repositories.data.map((repository) => (
              <RepositoryItem
                key={repository.id}
                repo={repoAt(where, repository.id)}
                repository={repository}
                archiving={archive.isPending && archive.variables === repoAt(where, repository.id)}
                onArchive={() => archiveRepository(repository)}
              />
            ))}
          </ul>
        )}
      </nav>
      <div className="shrink-0 border-t-[0.5px] border-line-2 px-2.5 pt-2 pb-2.5">
        <div ref={foot} className="relative flex flex-col gap-px">
          <div aria-hidden data-nav-hl hidden className={NAV_HIGHLIGHT} />
          <div className={SIDE_ROW}>
            <Link
              {...archiveLink(chosen?.entry.id ?? null)}
              data-archive-link
              data-count={archivedCount ?? ""}
              className={SIDE_LINK}
            >
              <ArchiveIcon />
              <span className="min-w-0 flex-1 truncate">{t("repos.archive.title")}</span>
              {listed && archived.isError ? (
                <Dot tone="err" label={t("repos.archive.unreadable")} />
              ) : (
                archivedCount !== undefined &&
                archivedCount > 0 && (
                  <span className="text-cap text-muted-foreground tabular-nums">
                    {archivedCount}
                  </span>
                )
              )}
            </Link>
          </div>
          <div className={SIDE_ROW}>
            <Link to="/settings" data-settings-link className={SIDE_LINK}>
              <GearIcon />
              <span className="min-w-0 flex-1 truncate">{t("settings.page.title")}</span>
            </Link>
            <UpdatePill />
          </div>
        </div>
      </div>
      <MachineDrawer
        machineId={details}
        onClose={() => {
          setDetails(null)
        }}
      />
      {chosen !== undefined && there !== null && (
        <AddOnMachineDialog
          there={there}
          name={chosen.entry.name}
          open={addingThere}
          onClose={() => {
            setAddingThere(false)
          }}
        />
      )}
    </aside>
  )
}

function RepositoryItem({
  repo,
  repository,
  archiving,
  onArchive,
}: {
  repo: RepoRef
  repository: Repository
  archiving: boolean
  onArchive: () => void
}) {
  const { t } = useTranslation()
  const items = (
    <>
      <DropdownMenuItem
        data-action="copy-repository-path"
        onClick={() => {
          void copyAndSay(
            repository.path,
            t("repos.menu.pathCopied", { name: repository.name }),
            t("repos.menu.pathNotCopied", { name: repository.name })
          )
        }}
      >
        <CloneIcon />
        {t("common.menu.copyPath")}
      </DropdownMenuItem>
      <DropdownMenuItem data-action="archive-repository" disabled={archiving} onClick={onArchive}>
        <ArchiveIcon />
        {t("repos.menu.archive")}
      </DropdownMenuItem>
    </>
  )
  return (
    <MenuRow
      label={t("common.row.actions", { name: repository.name })}
      items={items}
      menuClassName="mr-0.5 size-6"
      render={
        <li
          className={cn(SIDE_ROW, "pr-0")}
          data-repository-path={repository.path}
          data-missing={repository.missing}
        />
      }
    >
      {/* No tooltip with the path (the owner, 2026-12-08: "左侧仓库列表不需要tooltip"): the
          row's menu has "Copy path". */}
      <Link {...branchesLink(repo)} className={SIDE_LINK} activeOptions={{ includeSearch: false }}>
        <BookBookmarkIcon />
        <span className={cn("min-w-0 truncate", repository.missing && "text-muted-foreground")}>
          {repository.name}
        </span>
        {repository.missing && (
          <Badge variant="warn" data-badge="missing" className="ml-auto">
            {t("repos.row.missing")}
          </Badge>
        )}
      </Link>
    </MenuRow>
  )
}
