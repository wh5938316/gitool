import { Channel, invoke } from "@tauri-apps/api/core"
import { open } from "@tauri-apps/plugin-dialog"

import type { Added } from "@/lib/bindings/Added"
import type { BranchNote } from "@/lib/bindings/BranchNote"
import type { ChangeBatch } from "@/lib/bindings/ChangeBatch"
import type { ChangedFile } from "@/lib/bindings/ChangedFile"
import type { CommitAvatarAnswer } from "@/lib/bindings/CommitAvatarAnswer"
import type { CommitAvatarAsk } from "@/lib/bindings/CommitAvatarAsk"
import type { CommitDetails } from "@/lib/bindings/CommitDetails"
import type { CommitPage } from "@/lib/bindings/CommitPage"
import type { CommitRange } from "@/lib/bindings/CommitRange"
import type { DiffTarget } from "@/lib/bindings/DiffTarget"
import type { LocationStatus } from "@/lib/bindings/LocationStatus"
import type { MachineAsk } from "@/lib/bindings/MachineAsk"
import type { MachineAt } from "@/lib/bindings/MachineAt"
import type { MachineEntry } from "@/lib/bindings/MachineEntry"
import type { MachineEvent } from "@/lib/bindings/MachineEvent"
import type { MachineList } from "@/lib/bindings/MachineList"
import type { MachinePatchAsk } from "@/lib/bindings/MachinePatchAsk"
import type { MachinePatchStreamAsk } from "@/lib/bindings/MachinePatchStreamAsk"
import type { Operation } from "@/lib/bindings/Operation"
import type { PatchStreamSummary } from "@/lib/bindings/PatchStreamSummary"
import type { Preview } from "@/lib/bindings/Preview"
import type { PreviewAnswer } from "@/lib/bindings/PreviewAnswer"
import type { RefreshReason } from "@/lib/bindings/RefreshReason"
import type { Rehearsal } from "@/lib/bindings/Rehearsal"
import type { Repository } from "@/lib/bindings/Repository"
import type { RepositoryOverview } from "@/lib/bindings/RepositoryOverview"
import type { RepositoryPullRequests } from "@/lib/bindings/RepositoryPullRequests"
import type { RepositorySessions } from "@/lib/bindings/RepositorySessions"
import type { RestartAnswer } from "@/lib/bindings/RestartAnswer"
import type { RunEvent } from "@/lib/bindings/RunEvent"
import type { RunResult } from "@/lib/bindings/RunResult"
import type { ScanStatus } from "@/lib/bindings/ScanStatus"
import type { SessionOpened } from "@/lib/bindings/SessionOpened"
import type { SessionRoot } from "@/lib/bindings/SessionRoot"
import type { SessionRoots } from "@/lib/bindings/SessionRoots"
import type { Snapshot } from "@/lib/bindings/Snapshot"
import type { TerminalApp } from "@/lib/bindings/TerminalApp"
import type { TerminalChoice } from "@/lib/bindings/TerminalChoice"
import type { Tool } from "@/lib/bindings/Tool"
import type { ToolsReport } from "@/lib/bindings/ToolsReport"
import type { Uncommitted } from "@/lib/bindings/Uncommitted"
import type { UpdateInfo } from "@/lib/bindings/UpdateInfo"
import type { UpdateState } from "@/lib/bindings/UpdateState"
import type { WatchStatus } from "@/lib/bindings/WatchStatus"

/** What the app was asked to check when launched in self-test mode. */
export type SelftestConfig = { mode: string; args: unknown }

/**
 * The only place the page talks to the Rust side. One typed function per command
 * registered in src-tauri/src/lib.rs, so call sites never spell a command name.
 */
export const backend = {
  ping: (message: string) => invoke<string>("ping", { message }),

  /** Repositories in the list (not archived), in order, marked when the folder is gone. */
  repoList: () => invoke<Array<Repository>>("repo_list"),

  /** Archived repositories, most recently archived first. */
  repoArchivedList: () => invoke<Array<Repository>>("repo_archived_list"),

  /**
   * Registers the repository `path` belongs to: its main checkout, a linked worktree or
   * any folder inside one. Adding one in the list is not an error, adding an archived one
   * restores it (`outcome` says which).
   */
  repoAdd: (path: string) => invoke<Added>("repo_add", { path }),

  /** Takes a repository out of the list; its notes stay. Nothing on disk changes. */
  repoArchive: (id: number) => invoke<Repository>("repo_archive", { id }),

  /** Puts an archived repository back at the end of the list, with its notes. */
  repoRestore: (id: number) => invoke<Repository>("repo_restore", { id }),

  /**
   * Deletes an archived repository and its notes for good. Refused for one that is not
   * archived. Nothing on disk changes.
   */
  repoDelete: (id: number) => invoke<null>("repo_delete", { id }),

  /** Locations with change counts, branches and the base branch, read live from git. */
  repoOverview: (id: number) => invoke<RepositoryOverview>("repo_overview", { id }),

  /** Staged, unstaged, untracked and conflicted files of one checkout. */
  locationStatus: (path: string) => invoke<LocationStatus>("location_status", { path }),

  /**
   * A checkout's uncommitted changes (HEAD against the working tree, untracked files
   * included) and what of each is staged, read from the real index: line by line where the
   * core can tell, otherwise whole files with the reason. Reads only.
   */
  stagingUncommitted: (repo: string) => invoke<Uncommitted>("staging_uncommitted", { repo }),

  /**
   * Every staged line of one file, for a file with more runs of them than
   * `stagingUncommitted` carries (`stagedLinesOnRequest`), in the core's compact form as raw
   * bytes (see `decodeFileLines`). Reads only.
   */
  stagingStagedLines: (repo: string, path: string) =>
    invoke<ArrayBuffer>("staging_staged_lines", { repo, path }),

  /** What people wrote about the branches of one repository. */
  branchNotes: (repositoryId: number) =>
    invoke<Array<BranchNote>>("branch_notes", { repositoryId }),

  /** Saves a branch's note. An empty one clears it (returns null). */
  branchNoteSet: (repositoryId: number, branch: string, description: string) =>
    invoke<BranchNote | null>("branch_note_set", { repositoryId, branch, description }),

  /**
   * Files a target changes, without content; unstaged (untracked files included) when
   * no target is given. Returns in milliseconds.
   */
  diffChangedFiles: (repo: string, target?: DiffTarget) =>
    invoke<Array<ChangedFile>>("diff_changed_files", { repo, target: target ?? null }),

  /**
   * The patch for the whole target, or for one path, as raw bytes. For a renamed file
   * pass `previousPath`, or git describes it as added.
   */
  diffPatch: (repo: string, path?: string, previousPath?: string | null, target?: DiffTarget) =>
    invoke<ArrayBuffer>("diff_patch", {
      repo,
      path: path ?? null,
      previousPath: previousPath ?? null,
      target: target ?? null,
    }),

  /**
   * Streams the patch in batches of whole files. `onBatch` may still be called after
   * the returned promise resolves: compare the number of batches received with
   * `summary.batches` to know when the stream has fully arrived. With `fingerprint`, the
   * summary carries the target's fingerprint, taken before git started.
   */
  diffPatchStream: (
    repo: string,
    onBatch: (bytes: ArrayBuffer) => void,
    maxFileBytes?: number,
    target?: DiffTarget,
    fingerprint?: boolean
  ) => {
    const channel = new Channel<ArrayBuffer>()
    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- a Tauri Channel is not an EventTarget
    channel.onmessage = onBatch
    return invoke<PatchStreamSummary>("diff_patch_stream", {
      repo,
      maxFileBytes: maxFileBytes ?? null,
      onBatch: channel,
      target: target ?? null,
      fingerprint: fingerprint ?? false,
    })
  },

  /**
   * A short text that changes when the patch of a target may have changed (unstaged when no
   * target is given). Cheap: compare it to decide whether a diff on screen needs reloading.
   */
  diffFingerprint: (repo: string, target?: DiffTarget) =>
    invoke<string>("diff_fingerprint", { repo, target: target ?? null }),

  /**
   * A page of a branch's commits, newest first: `count` (50 when not given, 500 at most) after
   * the first `skip`, each marked `unpushed` against where a push of the branch would go.
   */
  commitPage: (repo: string, range: CommitRange, skip: number, count?: number) =>
    invoke<CommitPage>("commit_page", { repo, range, skip, count: count ?? null }),

  /**
   * A short text that changes when a list of `branch`'s commits may have: its tip, the base's
   * (a full ref name; null for the base's own list) or its push target's moved. Never because
   * a file was edited.
   */
  commitListKey: (repo: string, branch: string, base: string | null) =>
    invoke<string>("commit_list_key", { repo, branch, base }),

  /** One commit with its whole message; marked against `branch`'s push target when given. */
  commitDetails: (repo: string, id: string, branch: string | null) =>
    invoke<CommitDetails>("commit_details", { repo, id, branch }),

  /**
   * The pictures of commits' people in a repository, by address. The backend asks GitHub (gh,
   * by commit; no address is ever sent) about those it does not know yet when it can, and keeps
   * what it says; what could not be asked comes back `notAsked`. Never draws an address it has
   * not checked: a picture's `url` is on GitHub's avatar host, or a synthetic `data:` picture in
   * a self-test.
   */
  commitAvatars: (repositoryId: number, asks: Array<CommitAvatarAsk>) =>
    invoke<Array<CommitAvatarAnswer>>("commit_avatars", { id: repositoryId, asks }),

  /** Where PATH came from and which git and gh are used. Waits for the startup resolution. */
  toolsInfo: () => invoke<ToolsReport>("tools_info"),

  /**
   * Uses `path` for a tool after checking it really is that tool (rejects with the reason
   * when not); null looks the tool up on PATH again. Kept for later launches.
   */
  toolPathSet: (tool: Tool, path: string | null) =>
    invoke<ToolsReport>("tool_path_set", { tool, path }),

  /**
   * Calls `onChange` with every batch of changes the file watcher reports from now on. One
   * subscription per page: a second replaces the first.
   */
  watchSubscribe: (onChange: (batch: ChangeBatch) => void) => {
    const channel = new Channel<ChangeBatch>()
    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- a Tauri Channel is not an EventTarget
    channel.onmessage = onChange
    return invoke<null>("watch_subscribe", { onChange: channel })
  },

  /** What the file watcher covers and how much it has reported. */
  watchStatus: () => invoke<WatchStatus>("watch_status"),

  /**
   * Asks for a scan of the agents' session records (after the running one, if any) and
   * returns the status at once; the scan runs in the background. Scans also run a few
   * seconds after start, when the window regains focus (at most every 30 s) and every 10
   * minutes, except in self-test mode.
   */
  sessionScan: () => invoke<ScanStatus>("session_scan"),

  /** Whether a scan runs, how far it is, and what the last one found and skipped. */
  sessionScanStatus: () => invoke<ScanStatus>("session_scan_status"),

  /**
   * Calls `onStatus` whenever the scan status changes (at most every 250 ms while a scan
   * runs; always when one finishes). One subscription per page: a second replaces the first.
   */
  sessionScanSubscribe: (onStatus: (status: ScanStatus) => void) => {
    const channel = new Channel<ScanStatus>()
    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- a Tauri Channel is not an EventTarget
    channel.onmessage = onStatus
    return invoke<null>("session_scan_subscribe", { onStatus: channel })
  },

  /**
   * How many sessions each branch and location of a repository has, and the
   * branches sessions recorded that no longer exist. Counts only (`sessions` and every
   * group's `entries` are empty): quick enough for every refresh of the branch list.
   */
  sessionCounts: (repositoryId: number) =>
    invoke<RepositorySessions>("session_counts", { repositoryId }),

  /**
   * A repository's sessions, each once in `sessions` (title, times, directory, resume
   * command), and by branch and location in groups whose entries point into it.
   */
  sessionList: (repositoryId: number) =>
    invoke<RepositorySessions>("session_list", { repositoryId }),

  /**
   * Assigns a session (its `key`) to a branch of a repository by hand. It then appears under
   * that branch and nowhere else until `sessionUnbind`.
   */
  sessionBind: (session: number, repositoryId: number, branch: string) =>
    invoke<null>("session_bind", { session, repositoryId, branch }),

  /** Lets a session be placed by its directories and branches again. */
  sessionUnbind: (session: number) => invoke<null>("session_unbind", { session }),

  /**
   * Opens a session's folder (by its `key`, never a path) in Finder and resolves with the
   * folder; rejects when it is gone. In a self-test nothing is opened: the folder comes back
   * all the same.
   */
  sessionOpenFolder: (session: number) => invoke<string>("session_open_folder", { session }),

  /**
   * "Open session" (by its `key`, never a link, an id or a command): opens it where it was
   * started, as its `opensWith` says (Claude Desktop or the Codex app, through its `claude://`
   * or `codex://` link; a terminal session in the terminal chosen in Settings, running its
   * resume command), and resolves with where it went once it is handed over. Rejects, with
   * words for the window, for a session whose `opensWith` is null, one whose record or (for a
   * terminal) folder is gone, a chosen terminal that is not installed, or when `open` fails.
   * In a self-test nothing is opened: the link or command comes back in `unopened`.
   */
  sessionOpen: (session: number) => invoke<SessionOpened>("session_open", { session }),

  /** The terminal terminal sessions resume in, and which terminals are installed. */
  terminalInfo: () => invoke<TerminalChoice>("terminal_info"),

  /** Chooses that terminal (one of a fixed list, never a path). */
  terminalSet: (terminal: TerminalApp) => invoke<TerminalChoice>("terminal_set", { terminal }),

  /** The folders scanned for session records, and whether each exists. */
  sessionRoots: () => invoke<SessionRoots>("session_roots"),

  /**
   * Chooses the folders scanned for session records (absolute paths); null goes back to the
   * defaults. Takes effect at the next scan.
   */
  sessionRootsSet: (roots: Array<SessionRoot> | null) =>
    invoke<SessionRoots>("session_roots_set", { roots }),

  /**
   * What each operation would do in a repository, or why it cannot, side by side: the
   * actions of a branch's menu, asked when the menu opens. Reads only.
   */
  operationPreviews: (repositoryId: number, operations: Array<Operation>) =>
    invoke<Array<PreviewAnswer>>("operation_previews", { id: repositoryId, operations }),

  /**
   * What one operation would do, to confirm; for a pull request, with the form given. A commit
   * names the checkout it is made in (`folder`, one of the repository's own).
   */
  operationPreview: (repositoryId: number, operation: Operation, folder?: string) =>
    invoke<Preview>("operation_preview", { id: repositoryId, operation, folder: folder ?? null }),

  /**
   * Runs an operation confirmed from `preview`; refuses when the repository no longer is as
   * the preview saw it. `onEvent` hears each command start, print and end as it happens.
   * `run` is the caller's own number for this run, for `operationCancel`; `folder` as for the
   * preview.
   */
  operationRun: (
    repositoryId: number,
    run: number,
    operation: Operation,
    expected: Snapshot,
    onEvent: (event: RunEvent) => void,
    folder?: string
  ) => {
    const channel = new Channel<RunEvent>()
    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- a Tauri Channel is not an EventTarget
    channel.onmessage = onEvent
    return invoke<RunResult>("operation_run", {
      id: repositoryId,
      run,
      operation,
      expected,
      onEvent: channel,
      folder: folder ?? null,
    })
  },

  /**
   * Stages or unstages in a checkout of the repository at once, without a confirmation: the
   * core previews and runs with that preview's snapshot, and refuses (running nothing) when a
   * file is no longer what its fingerprint says. Only stage and unstage.
   */
  operationRunNow: (repositoryId: number, folder: string, operation: Operation) =>
    invoke<RunResult>("operation_run_now", { id: repositoryId, folder, operation }),

  /** Stops run `run` at its network step (fetch, push); does nothing once it is over. */
  operationCancel: (run: number) => invoke<null>("operation_cancel", { run }),

  /** When the repository's remotes were last fetched, by anyone (ms since 1970), or null. */
  repoLastFetched: (repositoryId: number) =>
    invoke<number | null>("repo_last_fetched", { id: repositoryId }),

  /**
   * The repository's pull requests, read again with gh when `reason` calls for it: always
   * after an operation or when asked, on opening and on focus only when the last read is a
   * few minutes old. A repository with no remote on github.com never runs gh.
   */
  pullRequestsRefresh: (repositoryId: number, reason: RefreshReason) =>
    invoke<RepositoryPullRequests>("pull_requests_refresh", { id: repositoryId, reason }),

  /**
   * Opens a pull request (by number, as last read) in the browser and resolves with its
   * address; only https addresses. In a self-test nothing opens: the address comes back.
   */
  pullRequestOpen: (repositoryId: number, number: number) =>
    invoke<string>("pull_request_open", { id: repositoryId, number }),

  /** Puts `text` on the clipboard; works whether or not the window has focus. */
  clipboardWrite: (text: string) => invoke<null>("clipboard_write", { text }),

  /** The app's version and build, whether updates are checked by themselves, and their state. */
  updateInfo: () => invoke<UpdateInfo>("update_info"),

  /**
   * Calls `onState` with the update state now and whenever it changes (download progress at
   * most every 100 ms). Subscribed once, by src/features/update/store.ts: a second
   * subscription replaces the first.
   */
  updateSubscribe: (onState: (state: UpdateState) => void) => {
    const channel = new Channel<UpdateState>()
    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- a Tauri Channel is not an EventTarget
    channel.onmessage = onState
    return invoke<null>("update_subscribe", { onState: channel })
  },

  /** Checks for a newer release now (and downloads it when it can be installed). */
  updateCheck: () => invoke<UpdateState>("update_check"),

  /** Downloads the update again, after a download or an install failed. */
  updateDownload: () => invoke<UpdateState>("update_download"),

  /**
   * Installs the downloaded update and restarts the app, unless an operation is running
   * (`busy` names them). On success the app quits; the answer may never arrive.
   */
  updateRestart: () => invoke<RestartAnswer>("update_restart"),

  /** Turns automatic update checks on or off, and keeps the choice. */
  updateAutoSet: (on: boolean) => invoke<null>("update_auto_set", { on }),

  /**
   * Opens the newest release's page in the browser (its address is the core's, from the
   * repository the build knows). In a self-test nothing opens: the address comes back.
   */
  updateOpenReleasePage: () => invoke<string | null>("update_open_release_page"),

  /** Self-test only: sets the update state, what checks and downloads rehearse, the repository. */
  selftestUpdateSet: (change: {
    state?: UpdateState
    rehearsal?: Rehearsal
    repository?: string
  }) =>
    invoke<null>("selftest_update_set", {
      state: change.state ?? null,
      rehearsal: change.rehearsal ?? null,
      repository: change.repository ?? null,
    }),

  /** The other machines of the list, each with its connection's state, in the list's order. */
  machineList: () => invoke<MachineList>("machine_list"),

  /**
   * Adds a machine: `target` as one would type it after `ssh`, the helper's folder as
   * `~/…` or `/…` (the default when empty). The backend first has the person confirm, in
   * the system's own dialog, what will be connected to and run there: `null` when they
   * declined, and nothing changed. It connects at once. Rejects with a `MachineChangeError`.
   */
  machineAdd: (target: string, name?: string | null, helperDir?: string | null) =>
    invoke<MachineEntry | null>("machine_add", {
      target,
      name: name ?? null,
      helperDir: helperDir ?? null,
    }),

  /**
   * Changes a machine; a new target or folder connects it anew, a new name alone does not.
   * Confirmed as adding one is (`null`: declined). Rejects with a `MachineChangeError`.
   */
  machineEdit: (id: string, target: string, name?: string | null, helperDir?: string | null) =>
    invoke<MachineEntry | null>("machine_edit", {
      id,
      target,
      name: name ?? null,
      helperDir: helperDir ?? null,
    }),

  /** Takes a machine out of the list. Rejects with a `MachineChangeError`. */
  machineRemove: (id: string) => invoke<null>("machine_remove", { id }),

  /** Tries a machine that is down again now. Rejects with a `MachineFailure`. */
  machineRetry: (id: string) => invoke<null>("machine_retry", { id }),

  /**
   * Calls `onEvent` with what happens on and to every other machine from now on. One
   * subscription per page: a second replaces the first.
   */
  machineSubscribe: (onEvent: (event: MachineEvent) => void) => {
    const channel = new Channel<MachineEvent>()
    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- a Tauri Channel is not an EventTarget
    channel.onmessage = onEvent
    return invoke<null>("machine_subscribe", { onEvent: channel })
  },

  /**
   * Asks the helper `at` names; the answer is what the app's own command of that kind gives
   * (`T` is the caller's to name). Rejects with a `MachineFailure`.
   */
  machineAsk: <T>(at: MachineAt, ask: MachineAsk) => invoke<T>("machine_ask", { at, ask }),

  /** One file's patch (or the whole patch) on another machine, as raw bytes. */
  machinePatch: (at: MachineAt, ask: MachinePatchAsk) =>
    invoke<ArrayBuffer>("machine_patch", { at, ask }),

  /** As `diffPatchStream`, on another machine. */
  machinePatchStream: (
    at: MachineAt,
    ask: MachinePatchStreamAsk,
    onBatch: (bytes: ArrayBuffer) => void
  ) => {
    const channel = new Channel<ArrayBuffer>()
    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- a Tauri Channel is not an EventTarget
    channel.onmessage = onBatch
    return invoke<PatchStreamSummary>("machine_patch_stream", { at, ask, onBatch: channel })
  },

  /** The native folder picker (the dialog plugin, not a command of ours). Null: cancelled. */
  pickFolder: (title: string) => open({ directory: true, multiple: false, title }),

  selftestLog: (message: string) => invoke<null>("selftest_log", { message }),
  selftestConfig: () => invoke<SelftestConfig | null>("selftest_config"),
  selftestReport: (report: Record<string, unknown>) => invoke<null>("selftest_report", { report }),
  /** Self-test only: resolves after `ms`, kept by the backend (see src-tauri/src/selftest.rs). */
  selftestWait: (ms: number) => invoke<null>("selftest_wait", { ms }),
  /**
   * Self-test only: saves a PNG of the window's web view (never the screen), the page's
   * viewport, as `name` in the folder `GITOOL_SELFTEST_SHOTS` names; returns its size in pixels.
   */
  selftestSnapshot: (name: string) =>
    invoke<{ file: string; width: number; height: number }>("selftest_snapshot", {
      name,
      width: window.innerWidth,
      height: window.innerHeight,
    }),
}
