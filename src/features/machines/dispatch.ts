import type { AnswerOf } from "@/features/machines/answers"
import {
  type CheckoutRef,
  type Here,
  type LocalCheckout,
  type LocalRepo,
  type MachineRepo,
  type RepoRef,
  type There,
  type Where,
  atOf,
} from "@/features/machines/where"
import { backend } from "@/lib/backend"
import type { CommitAvatarAsk } from "@/lib/bindings/CommitAvatarAsk"
import type { CommitRange } from "@/lib/bindings/CommitRange"
import type { DiffTarget } from "@/lib/bindings/DiffTarget"
import type { MachineAsk } from "@/lib/bindings/MachineAsk"
import type { Operation } from "@/lib/bindings/Operation"
import type { RefreshReason } from "@/lib/bindings/RefreshReason"
import type { RunEvent } from "@/lib/bindings/RunEvent"
import type { SessionRoot } from "@/lib/bindings/SessionRoot"
import type { Snapshot } from "@/lib/bindings/Snapshot"

/**
 * The page's one way to the reads and changes of a machine: this Mac's go to its own commands
 * (`backend`) with a repository's id or a checkout's folder, another machine's go to its helper
 * (`machineAsk`) with the id and the checkout's key. Nothing else in the page calls those
 * commands (`tests/machine-routing.test.ts`). Each call reads `backend` when it is made, never
 * before: self-tests put their own functions in its place.
 *
 * What changes a repository, stages, or opens something on this computer takes a `LocalRepo`,
 * a `LocalCheckout` or `Here`: another machine's are only looked at.
 */

/**
 * A machine's failure (`MachineFailure`) as an `Error` with its words, as the page shows any
 * other error's; anything else as it came.
 */
function plainly(failure: unknown): never {
  if (
    typeof failure === "object" &&
    failure !== null &&
    "message" in failure &&
    typeof failure.message === "string"
  )
    throw new Error(failure.message)
  throw failure
}

/** Asks another machine; the answer has the type `answers.ts` names for the kind. */
function ask<K extends MachineAsk["kind"]>(
  there: There,
  question: Extract<MachineAsk, { kind: K }>
): Promise<AnswerOf<K>> {
  return backend.machineAsk<AnswerOf<K>>(atOf(there), question).catch(plainly)
}

/** Whether a diff target is of a working tree: another machine reads it in a checkout. */
const ofWorkTree = (target: DiffTarget) =>
  target.kind === "unstaged" || target.kind === "staged" || target.kind === "uncommitted"

// The registered repositories.

export const repositories = (where: Where) =>
  where.kind === "here" ? backend.repoList() : ask(where, { kind: "repositories" })

export const archivedRepositories = (where: Where) =>
  where.kind === "here" ? backend.repoArchivedList() : ask(where, { kind: "archivedRepositories" })

/**
 * The folders in a folder of another machine (`null`: its user's home folder), to choose a
 * repository's folder there; this Mac's are chosen in the system's folder picker.
 */
export const folders = (there: There, path: string | null) => ask(there, { kind: "folders", path })

export const addRepository = (where: Where, path: string) =>
  where.kind === "here" ? backend.repoAdd(path) : ask(where, { kind: "addRepository", path })

export const archiveRepository = (repo: RepoRef) =>
  repo.where.kind === "here"
    ? backend.repoArchive(repo.id)
    : ask(repo.where, { kind: "archiveRepository", repository: repo.id })

export const restoreRepository = (repo: RepoRef) =>
  repo.where.kind === "here"
    ? backend.repoRestore(repo.id)
    : ask(repo.where, { kind: "restoreRepository", repository: repo.id })

export const deleteRepository = (repo: RepoRef) =>
  repo.where.kind === "here"
    ? backend.repoDelete(repo.id)
    : ask(repo.where, { kind: "deleteRepository", repository: repo.id })

// One repository.

export const overview = (repo: RepoRef) =>
  repo.where.kind === "here"
    ? backend.repoOverview(repo.id)
    : ask(repo.where, { kind: "overview", repository: repo.id })

export const branchNotes = (repo: RepoRef) =>
  repo.where.kind === "here"
    ? backend.branchNotes(repo.id)
    : ask(repo.where, { kind: "branchNotes", repository: repo.id })

export const setBranchNote = (repo: RepoRef, branch: string, description: string) =>
  repo.where.kind === "here"
    ? backend.branchNoteSet(repo.id, branch, description)
    : ask(repo.where, { kind: "setBranchNote", repository: repo.id, branch, description })

export const lastFetched = (repo: RepoRef) =>
  repo.where.kind === "here"
    ? backend.repoLastFetched(repo.id)
    : ask(repo.where, { kind: "lastFetched", repository: repo.id })

export const pullRequests = (repo: RepoRef, reason: RefreshReason) =>
  repo.where.kind === "here"
    ? backend.pullRequestsRefresh(repo.id, reason)
    : ask(repo.where, { kind: "pullRequests", repository: repo.id, reason })

export const commitAvatars = (repo: RepoRef, asks: Array<CommitAvatarAsk>) =>
  repo.where.kind === "here"
    ? backend.commitAvatars(repo.id, asks)
    : ask(repo.where, { kind: "commitAvatars", repository: repo.id, asks })

// Commits: this Mac reads them in a checkout's folder (any one), another machine in the
// repository's registered folder, by id.

export const commitPage = (
  repo: RepoRef,
  folder: string,
  range: CommitRange,
  skip: number,
  count: number
) =>
  repo.where.kind === "here"
    ? backend.commitPage(folder, range, skip, count)
    : ask(repo.where, { kind: "commitPage", repository: repo.id, range, skip, count })

export const commitListKey = (repo: RepoRef, folder: string, branch: string, base: string | null) =>
  repo.where.kind === "here"
    ? backend.commitListKey(folder, branch, base)
    : ask(repo.where, { kind: "commitListKey", repository: repo.id, branch, base })

export const commitDetails = (repo: RepoRef, folder: string, id: string, branch: string | null) =>
  repo.where.kind === "here"
    ? backend.commitDetails(folder, id, branch)
    : ask(repo.where, { kind: "commitDetails", repository: repo.id, commit: id, branch })

// One checkout.

export const locationStatus = (checkout: CheckoutRef) =>
  checkout.repo.where.kind === "here"
    ? backend.locationStatus(checkout.path)
    : ask(checkout.repo.where, {
        kind: "locationStatus",
        repository: checkout.repo.id,
        checkout: checkout.path,
      })

export const uncommitted = (checkout: CheckoutRef) =>
  checkout.repo.where.kind === "here"
    ? backend.stagingUncommitted(checkout.path)
    : ask(checkout.repo.where, {
        kind: "uncommitted",
        repository: checkout.repo.id,
        checkout: checkout.path,
      })

// Diffs. This Mac's are read in `folder` (a checkout, or any checkout for one between
// commits), and a diff view of this Mac may not know its repository (the /diff route): `Here`.
// Another machine's are read in the checkout `folder` names, or in the repository.

/** Where a diff is read: this Mac, or a repository of another machine. */
export type DiffOn = Here | MachineRepo

const checkoutFor = (folder: string, target: DiffTarget) => (ofWorkTree(target) ? folder : null)

export const changedFiles = (on: DiffOn, folder: string, target: DiffTarget) =>
  "kind" in on
    ? backend.diffChangedFiles(folder, target)
    : ask(on.where, {
        kind: "changedFiles",
        repository: on.id,
        checkout: checkoutFor(folder, target),
        target,
      })

export const diffFingerprint = (on: DiffOn, folder: string, target: DiffTarget) =>
  "kind" in on
    ? backend.diffFingerprint(folder, target)
    : ask(on.where, {
        kind: "diffFingerprint",
        repository: on.id,
        checkout: checkoutFor(folder, target),
        target,
      })

export const patch = (
  on: DiffOn,
  folder: string,
  target: DiffTarget,
  path: string,
  previousPath: string | null
) =>
  "kind" in on
    ? backend.diffPatch(folder, path, previousPath, target)
    : backend
        .machinePatch(atOf(on.where), {
          repository: on.id,
          checkout: checkoutFor(folder, target),
          target,
          path,
          previousPath,
        })
        .catch(plainly)

export const patchStream = (
  on: DiffOn,
  folder: string,
  target: DiffTarget,
  onBatch: (bytes: ArrayBuffer) => void,
  maxFileBytes: number | undefined,
  fingerprint: boolean
) =>
  "kind" in on
    ? backend.diffPatchStream(folder, onBatch, maxFileBytes, target, fingerprint)
    : backend
        .machinePatchStream(
          atOf(on.where),
          {
            repository: on.id,
            checkout: checkoutFor(folder, target),
            target,
            maxFileBytes: maxFileBytes ?? null,
            fingerprint,
          },
          onBatch
        )
        .catch(plainly)

// The machine's file watcher, session index and tools.

export const watchStatus = (where: Where) =>
  where.kind === "here" ? backend.watchStatus() : ask(where, { kind: "watchStatus" })

export const scanSessions = (where: Where) =>
  where.kind === "here" ? backend.sessionScan() : ask(where, { kind: "scanSessions" })

export const scanStatus = (where: Where) =>
  where.kind === "here" ? backend.sessionScanStatus() : ask(where, { kind: "scanStatus" })

export const sessionRoots = (where: Where) =>
  where.kind === "here" ? backend.sessionRoots() : ask(where, { kind: "sessionRoots" })

export const setSessionRoots = (where: Where, roots: Array<SessionRoot> | null) =>
  where.kind === "here"
    ? backend.sessionRootsSet(roots)
    : ask(where, { kind: "setSessionRoots", roots })

export const toolsReport = (where: Where) =>
  where.kind === "here" ? backend.toolsInfo() : ask(where, { kind: "toolsReport" })

export const sessionCounts = (repo: RepoRef) =>
  repo.where.kind === "here"
    ? backend.sessionCounts(repo.id)
    : ask(repo.where, { kind: "sessionCounts", repository: repo.id })

export const sessionList = (repo: RepoRef) =>
  repo.where.kind === "here"
    ? backend.sessionList(repo.id)
    : ask(repo.where, { kind: "sessionList", repository: repo.id })

/** Binds a session (by its key on `repo`'s machine) to a branch of `repo` by hand. */
export const bindSession = (repo: RepoRef, session: number, branch: string) =>
  repo.where.kind === "here"
    ? backend.sessionBind(session, repo.id, branch)
    : ask(repo.where, { kind: "bindSession", session, repository: repo.id, branch })

/** Lets a session (by its key on `where`) be placed by its folders and branches again. */
export const unbindSession = (where: Where, session: number) =>
  where.kind === "here"
    ? backend.sessionUnbind(session)
    : ask(where, { kind: "unbindSession", session })

// Only this Mac: what changes a repository, stages, or opens something here.

export const operationPreviews = (repo: LocalRepo, operations: Array<Operation>) =>
  backend.operationPreviews(repo.id, operations)

export const operationPreview = (repo: LocalRepo, operation: Operation, folder?: string) =>
  backend.operationPreview(repo.id, operation, folder)

export const operationRun = (
  repo: LocalRepo,
  run: number,
  operation: Operation,
  expected: Snapshot,
  onEvent: (event: RunEvent) => void,
  folder?: string
) => backend.operationRun(repo.id, run, operation, expected, onEvent, folder)

/** Stages or unstages in a checkout at once (see `backend.operationRunNow`). */
export const operationRunNow = (checkout: LocalCheckout, operation: Operation) =>
  backend.operationRunNow(checkout.repo.id, checkout.path, operation)

/** Every staged line of one file of a checkout (see `backend.stagingStagedLines`). */
export const stagedLines = (checkout: LocalCheckout, path: string) =>
  backend.stagingStagedLines(checkout.path, path)

export const pullRequestOpen = (repo: LocalRepo, number: number) =>
  backend.pullRequestOpen(repo.id, number)

/** Opens a session (by its key) where it was started. */
export const sessionOpen = (_here: Here, session: number) => backend.sessionOpen(session)

/** Opens a session's folder (by the session's key) in Finder. */
export const sessionOpenFolder = (_here: Here, session: number) =>
  backend.sessionOpenFolder(session)
