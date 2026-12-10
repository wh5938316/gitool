import type { Added } from "@/lib/bindings/Added"
import type { BranchNote } from "@/lib/bindings/BranchNote"
import type { ChangedFile } from "@/lib/bindings/ChangedFile"
import type { CommitAvatarAnswer } from "@/lib/bindings/CommitAvatarAnswer"
import type { CommitDetails } from "@/lib/bindings/CommitDetails"
import type { CommitPage } from "@/lib/bindings/CommitPage"
import type { FolderLook } from "@/lib/bindings/FolderLook"
import type { LocationStatus } from "@/lib/bindings/LocationStatus"
import type { MachineAsk } from "@/lib/bindings/MachineAsk"
import type { PatchStreamSummary } from "@/lib/bindings/PatchStreamSummary"
import type { Repository } from "@/lib/bindings/Repository"
import type { RepositoryOverview } from "@/lib/bindings/RepositoryOverview"
import type { RepositoryPullRequests } from "@/lib/bindings/RepositoryPullRequests"
import type { RepositorySessions } from "@/lib/bindings/RepositorySessions"
import type { ScanStatus } from "@/lib/bindings/ScanStatus"
import type { SessionRoots } from "@/lib/bindings/SessionRoots"
import type { ToolsReport } from "@/lib/bindings/ToolsReport"
import type { Uncommitted } from "@/lib/bindings/Uncommitted"
import type { WatchStatus } from "@/lib/bindings/WatchStatus"

/**
 * What another machine answers to each request the page may make (`MachineAsk`), as the
 * protocol's list has it (`asks!` in crates/gitool-core/src/remote/requests.rs): the shell
 * passes the helper's answer on as JSON, so its type is the page's to name, here, once.
 * `tests/machine-routing.test.ts` reads both lists and finds them the same, one line each.
 */
export type Answers = {
  repositories: Array<Repository>
  archivedRepositories: Array<Repository>
  branchNotes: Array<BranchNote>
  overview: RepositoryOverview
  lastFetched: number | null
  pullRequests: RepositoryPullRequests
  commitAvatars: Array<CommitAvatarAnswer>
  watchStatus: WatchStatus
  scanSessions: ScanStatus
  scanStatus: ScanStatus
  sessionCounts: RepositorySessions
  sessionList: RepositorySessions
  sessionRoots: SessionRoots
  toolsReport: ToolsReport
  commitPage: CommitPage
  commitListKey: string
  commitDetails: CommitDetails
  locationStatus: LocationStatus
  uncommitted: Uncommitted
  changedFiles: Array<ChangedFile>
  diffFingerprint: string
  folders: FolderLook
  addRepository: Added
  archiveRepository: Repository
  restoreRepository: Repository
  deleteRepository: null
  setBranchNote: BranchNote | null
  bindSession: null
  unbindSession: null
  setSessionRoots: SessionRoots
}

/** The answers of the two requests that do not answer with JSON. */
export type PatchAnswers = {
  patch: ArrayBuffer
  patchStream: PatchStreamSummary
}

/** The answer to `K` (a kind of `MachineAsk` with no answer named above fails to compile). */
export type AnswerOf<K extends MachineAsk["kind"]> = Answers[K]
