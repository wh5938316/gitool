import type { DiffSource } from "@/features/diff/source"
import type { RepositoryChange } from "@/lib/bindings/RepositoryChange"

/** The shortest time between the end of one load and an automatic reload. */
export const AUTO_RELOAD_MIN_GAP_MS = 1000
/** The longest: a diff that keeps changing still reloads at least this often. */
export const AUTO_RELOAD_MAX_GAP_MS = 60_000

/**
 * How long after a load ends the diff may reload on its own: ten times what that load took,
 * and two seconds per megabyte of patch, kept between one second and a minute. A small diff
 * follows every change within a second; the 8 MB benchmark sample (about 0.25 s to load)
 * reloads at most every 16 s while files keep changing, so that a build rewriting tracked
 * files does not keep the view busy reloading. The Reload button is never held back.
 */
export function autoReloadGap(loadMs: number, patchBytes: number): number {
  const wanted = Math.max(10 * loadMs, (2000 * patchBytes) / 1_000_000)
  return Math.min(AUTO_RELOAD_MAX_GAP_MS, Math.max(AUTO_RELOAD_MIN_GAP_MS, wanted))
}

/**
 * Whether a change the watcher reported can have changed what `source` shows. A checkout's
 * diffs follow its files and index; any ref moving in the repository (a reset, a commit) can
 * change its staged changes, and the branch diff follows the repository's refs. A commit's
 * never changes.
 */
export function affectedBy(source: DiffSource, change: RepositoryChange): boolean {
  if (source.kind === "commit") return false
  if (source.kind === "branch") return change.refs && change.repositoryPath === source.repo
  return (
    change.locations.includes(source.repo) ||
    (change.refs && source.repository === change.repositoryPath)
  )
}
