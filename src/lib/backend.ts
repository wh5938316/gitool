import { Channel, invoke } from "@tauri-apps/api/core"
import { open } from "@tauri-apps/plugin-dialog"

import type { Added } from "@/lib/bindings/Added"
import type { ChangedFile } from "@/lib/bindings/ChangedFile"
import type { DiffTarget } from "@/lib/bindings/DiffTarget"
import type { LocationStatus } from "@/lib/bindings/LocationStatus"
import type { PatchStreamSummary } from "@/lib/bindings/PatchStreamSummary"
import type { Repository } from "@/lib/bindings/Repository"
import type { RepositoryOverview } from "@/lib/bindings/RepositoryOverview"
import type { TaskNote } from "@/lib/bindings/TaskNote"
import type { TaskStatus } from "@/lib/bindings/TaskStatus"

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

  /** What people wrote about the tasks of one repository. */
  taskNotes: (repositoryId: number) => invoke<Array<TaskNote>>("task_notes", { repositoryId }),

  /** Saves a task's description and status. Both empty deletes the note (returns null). */
  taskNoteSet: (
    repositoryId: number,
    branch: string,
    description: string,
    status: TaskStatus | null
  ) => invoke<TaskNote | null>("task_note_set", { repositoryId, branch, description, status }),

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
   * `summary.batches` to know when the stream has fully arrived.
   */
  diffPatchStream: (
    repo: string,
    onBatch: (bytes: ArrayBuffer) => void,
    maxFileBytes?: number,
    target?: DiffTarget
  ) => {
    const channel = new Channel<ArrayBuffer>()
    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- a Tauri Channel is not an EventTarget
    channel.onmessage = onBatch
    return invoke<PatchStreamSummary>("diff_patch_stream", {
      repo,
      maxFileBytes: maxFileBytes ?? null,
      onBatch: channel,
      target: target ?? null,
    })
  },

  /** The native folder picker (the dialog plugin, not a command of ours). Null: cancelled. */
  pickFolder: (title: string) => open({ directory: true, multiple: false, title }),

  selftestLog: (message: string) => invoke<null>("selftest_log", { message }),
  selftestConfig: () => invoke<SelftestConfig | null>("selftest_config"),
  selftestReport: (report: Record<string, unknown>) => invoke<null>("selftest_report", { report }),
  /** Self-test only: resolves after `ms`, kept by the backend (see src-tauri/src/selftest.rs). */
  selftestWait: (ms: number) => invoke<null>("selftest_wait", { ms }),
}
