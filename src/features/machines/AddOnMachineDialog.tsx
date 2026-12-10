import { useQuery } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { type ComponentProps, type RefObject, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { ErrorNotice } from "@/components/error-notice"
import {
  BookBookmarkIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  FolderIcon,
  PlusIcon,
} from "@/components/icons"
import { announce } from "@/components/status-pill"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { messageOf } from "@/features/diff/load"
import * as dispatch from "@/features/machines/dispatch"
import { childOf, parentOf, startFolder } from "@/features/machines/folders"
import { branchesLink } from "@/features/machines/routes"
import { type There, machineRepo } from "@/features/machines/where"
import { useAddRepository, useRepositories } from "@/features/repos/queries"
import { queryKeys } from "@/features/repos/query"
import type { FolderLook } from "@/lib/bindings/FolderLook"
import type { FolderProblem } from "@/lib/bindings/FolderProblem"
import { cn } from "@/lib/utils"

/** Rows drawn while a folder is read: about as many as a folder shows at once. */
const PLACEHOLDER_ROWS = 7
/** The bars' widths in those rows, so that they read as names rather than a block. */
const PLACEHOLDER_WIDTHS = ["w-28", "w-40", "w-24", "w-48", "w-32", "w-20", "w-36"]

/**
 * Registers a repository on another machine, its folder chosen by going through that machine's
 * folders as its helper lists them (this Mac's folder picker cannot see them); a path can be
 * typed or pasted too. The dialog holds still while folders are read: its list has a height
 * of its own and scrolls inside, every line that says something has its room whether or not
 * it says it, and while a folder is read its rows are drawn as placeholders. The names and
 * paths come from the other machine: they are shown as text and sent back to its helper only.
 * Opens the repository's page once it is in the list.
 */
export function AddOnMachineDialog({
  there,
  name,
  open,
  onClose,
}: {
  there: There
  /** The machine's name. */
  name: string
  open: boolean
  onClose: () => void
}) {
  const { t } = useTranslation()
  const field = useRef<HTMLInputElement>(null)
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <DialogContent data-dialog="add-on-machine" data-machine={name} initialFocus={field}>
        <DialogHeader className="flex-col items-start justify-center gap-0.5 pr-12">
          <DialogTitle>{t("machines.addRepository.title", { machine: name })}</DialogTitle>
          <DialogDescription className="w-full truncate text-cap text-muted-foreground">
            {t("machines.addRepository.body")}
          </DialogDescription>
        </DialogHeader>
        {/* Mounted with each opening (the popup's content is not kept while closed), and
            again for another machine or helper: it starts where `startFolder` says. Opened
            again while the last one is still leaving (about 0.15 s), it is the same one, in
            the folder it was left in. */}
        <FolderBrowser
          key={`${there.machine}\n${there.helper}`}
          there={there}
          field={field}
          onAdded={onClose}
        />
      </DialogContent>
    </Dialog>
  )
}

function useFolderLook(there: There, path: string | null) {
  return useQuery({
    queryKey: queryKeys.folders(there, path),
    queryFn: () => dispatch.folders(there, path),
    // Each visit reads the folder as it is now; nothing of a folder left is kept.
    gcTime: 0,
    refetchOnWindowFocus: false,
  })
}

function FolderBrowser({
  there,
  field,
  onAdded,
}: {
  there: There
  field: RefObject<HTMLInputElement | null>
  onAdded: () => void
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const repositories = useRepositories(there)
  const add = useAddRepository(there)
  // The folder asked for (null: the helper's home folder), settled as the dialog opens.
  const [at, setAt] = useState(() => startFolder(repositories.data))
  // What is typed in the path's field, from the first key until the next folder is gone to.
  const [typed, setTyped] = useState<string | null>(null)
  const [notAbsolute, setNotAbsolute] = useState(false)
  const look = useFolderLook(there, at)
  const shown: FolderLook | undefined = look.data
  const listed = shown?.kind === "listed" ? shown : undefined
  const here = shown?.path ?? at
  const up = listed !== undefined ? listed.parent : here === null ? null : parentOf(here)
  const reading = look.isPending

  const go = (path: string | null) => {
    add.reset()
    setNotAbsolute(false)
    setTyped(null)
    if (path === at) void look.refetch()
    else setAt(path)
  }
  const goTyped = () => {
    const path = (typed ?? here ?? "").trim()
    if (!path.startsWith("/")) {
      setNotAbsolute(true)
      return
    }
    go(path)
  }
  const addHere = () => {
    if (listed === undefined || !listed.repository) return
    add.mutate(listed.path, {
      onSuccess: ({ repository, outcome }) => {
        if (outcome === "alreadyRegistered")
          announce(t("repos.add.alreadyListed", { name: repository.name }))
        if (outcome === "restored") announce(t("repos.add.restored", { name: repository.name }))
        onAdded()
        void navigate(branchesLink(machineRepo(there, repository.id)))
      },
    })
  }

  const note = notAbsolute
    ? t("machines.addRepository.notAbsolute")
    : listed?.truncated === true
      ? t("machines.addRepository.truncated")
      : ""
  const why =
    listed === undefined || listed.repository ? "" : t("machines.addRepository.notRepository")

  return (
    <>
      <DialogBody
        className="flex flex-col gap-2"
        data-folder-browser=""
        data-reading={reading}
        data-folder-at={here ?? ""}
      >
        <div className="flex items-center gap-1.5">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  data-action="folder-up"
                  disabled={up === null}
                  aria-label={t("machines.addRepository.up")}
                  onClick={() => {
                    go(up)
                  }}
                />
              }
            >
              <ChevronUpIcon />
            </TooltipTrigger>
            <TooltipContent>{t("machines.addRepository.up")}</TooltipContent>
          </Tooltip>
          <Input
            ref={field}
            value={typed ?? here ?? ""}
            onChange={(event) => {
              setTyped(event.target.value)
              setNotAbsolute(false)
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing) return
              event.preventDefault()
              goTyped()
            }}
            aria-label={t("machines.addRepository.folder")}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            className="font-mono text-cap"
            data-folder-path=""
          />
        </div>
        {/* A new folder starts at the top of its list; the scroll bar's room is always kept,
            so that rows are as wide in a short folder as in a long one. */}
        <div
          key={at ?? ""}
          className="h-66 min-h-0 shrink-0 overflow-y-scroll"
          data-folder-list=""
          aria-busy={reading}
        >
          {add.isError && (
            <ErrorNotice
              title={t("machines.addRepository.notAdded")}
              message={messageOf(add.error)}
              className="mb-2"
              data-add-on-machine-error=""
            />
          )}
          <Folders
            look={look}
            onOpen={(folder) => {
              if (listed !== undefined) go(childOf(listed.path, folder))
            }}
          />
        </div>
        <p className="h-lh shrink-0 truncate text-cap text-muted-foreground" data-folder-note="">
          {note}
        </p>
      </DialogBody>
      <DialogFooter className="justify-between gap-3">
        <span className="min-w-0 truncate text-cap text-muted-foreground" data-add-why="">
          {why}
        </span>
        <Button
          type="button"
          data-action="add-on-machine"
          disabled={add.isPending || listed === undefined || !listed.repository}
          onClick={addHere}
        >
          <PlusIcon />
          {t("machines.addRepository.add")}
        </Button>
      </DialogFooter>
    </>
  )
}

const ROW = "flex h-8 w-full min-w-0 items-center gap-2 rounded-lg px-2"

/** The folders of the folder looked at, or why there are none to show. */
function Folders({
  look,
  onOpen,
}: {
  look: ReturnType<typeof useFolderLook>
  onOpen: (name: string) => void
}) {
  const { t } = useTranslation()
  if (look.isPending)
    return (
      <ul aria-label={t("machines.addRepository.reading")} className="flex flex-col">
        {PLACEHOLDER_WIDTHS.slice(0, PLACEHOLDER_ROWS).map((width) => (
          <li key={width} className={ROW} data-folder-placeholder="">
            <Skeleton className="size-3.5 shrink-0 rounded-sm" />
            <Skeleton className={cn("h-2.5 rounded-sm", width)} />
          </li>
        ))}
      </ul>
    )
  if (look.isError)
    return (
      <ErrorNotice
        title={t("machines.addRepository.notRead")}
        message={messageOf(look.error)}
        data-folder-failed=""
      />
    )
  const shown = look.data
  if (shown.kind === "unreadable")
    return <Quiet data-folder-problem={shown.problem}>{t(PROBLEM_WORDS[shown.problem])}</Quiet>
  if (shown.folders.length === 0)
    return <Quiet data-folder-empty="">{t("machines.addRepository.empty")}</Quiet>
  return (
    <ul className="flex flex-col" aria-label={t("machines.addRepository.folders")}>
      {shown.folders.map((folder) => (
        <li key={folder.name}>
          <button
            type="button"
            data-folder-row={folder.name}
            data-folder-repository={folder.repository}
            onClick={() => {
              onOpen(folder.name)
            }}
            className={cn(
              ROW,
              "group/folder text-left text-menu text-fg-2 outline-none hover:bg-pill hover:text-fg focus-visible:bg-pill focus-visible:text-fg"
            )}
          >
            {folder.repository ? (
              <BookBookmarkIcon className="size-3.5 shrink-0 text-tint" />
            ) : (
              <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <span className={cn("min-w-0 truncate", folder.repository && "text-fg")}>
              {folder.name}
            </span>
            {folder.repository && (
              <span className="shrink-0 text-cap text-muted-foreground">
                {t("machines.addRepository.isRepository")}
              </span>
            )}
            <ChevronRightIcon className="ml-auto size-3 shrink-0 text-faint group-hover/folder:text-muted-foreground" />
          </button>
        </li>
      ))}
    </ul>
  )
}

function Quiet({ children, ...props }: ComponentProps<"p">) {
  return (
    <p
      className="flex h-full items-center justify-center text-cap text-muted-foreground"
      {...props}
    >
      {children}
    </p>
  )
}

/** What is said in place of the list for each reason a folder could not be read. */
const PROBLEM_WORDS = {
  notFound: "machines.addRepository.notFound",
  notAFolder: "machines.addRepository.notAFolder",
  noPermission: "machines.addRepository.noPermission",
  other: "machines.addRepository.unreadable",
} as const satisfies Record<FolderProblem, string>
