import * as dispatch from "@/features/machines/dispatch"
import {
  type CheckoutRef,
  HERE,
  type MachineRepo,
  type RepoRef,
  type Where,
  isLocal,
  repoKey,
} from "@/features/machines/where"
import type { ChangedFile } from "@/lib/bindings/ChangedFile"
import type { DiffTarget } from "@/lib/bindings/DiffTarget"
import type { PatchStreamSummary } from "@/lib/bindings/PatchStreamSummary"

/**
 * What a diff view shows. A discriminated union so that a new kind of source is a new
 * entry here, without changing any caller of the view.
 *
 * As written here, a source is this Mac's and `repo` is a folder. One of another machine
 * carries `on` (that machine's repository), and its `repo` is that machine's checkout key, never
 * a folder here; it is made only by the functions below (`uncommittedSource`…), from a ref that
 * says the machine.
 */
export type DiffSource = (Shown & { on?: undefined }) | (Shown & { on: MachineRepo })

type Shown =
  | {
      /**
       * The unstaged changes of one checkout: index versus working tree, untracked
       * files included as added files.
       */
      kind: "worktree"
      /** Absolute path of the checkout. */
      repo: string
      /**
       * The registered repository the checkout belongs to (its `Repository.path`), when
       * known: the view then also follows refs moving in it. Not part of what is shown.
       */
      repository?: string
    }
  | {
      /** The staged changes of one checkout: HEAD versus index. */
      kind: "staged"
      repo: string
      repository?: string
    }
  | {
      /**
       * Everything not committed in one checkout, staged or not: HEAD versus the working tree,
       * untracked files included, with the options the staging core reads it with pinned. What
       * is staged does not change it (nor its fingerprint), so ticking never reloads it.
       */
      kind: "uncommitted"
      repo: string
      repository?: string
    }
  | {
      /** What a branch changed since it left the base: `git diff base...branch`. */
      kind: "branch"
      /** Any checkout of the repository; refs are shared. */
      repo: string
      /** Full ref names, e.g. `refs/remotes/origin/main` and `refs/heads/feat/x`. */
      base: string
      branch: string
    }
  | {
      /**
       * What one commit changed: against its first parent, a first commit against nothing.
       * A commit never changes, so this diff is never reloaded on its own (`followsDisk`).
       */
      kind: "commit"
      /** Any checkout of the repository. */
      repo: string
      /** The commit's full id. */
      id: string
    }

/** How the view gets the files and patch of one source. */
export type DiffLoader = {
  /** The changed files, without content. Cheap; answers before any patch. */
  listFiles: () => Promise<Array<ChangedFile>>
  /**
   * Streams the whole patch in batches of whole files. A file over `maxFileBytes`
   * arrives as its header lines only. `onBatch` may still be called after the
   * promise resolves; `summary.batches` says how many to expect. `summary.fingerprint`
   * is the source's fingerprint taken before the patch was read, when it could be.
   */
  streamPatch: (
    onBatch: (bytes: ArrayBuffer) => void,
    maxFileBytes: number | undefined
  ) => Promise<PatchStreamSummary>
  /**
   * The complete patch of one file, whatever its size. `previousPath` is where a
   * renamed file came from: without it git describes the file as added.
   */
  filePatch: (path: string, previousPath: string | null) => Promise<ArrayBuffer>
  /**
   * A short text that changes when the patch may have changed and stays the same while it
   * cannot have; compared before reloading on a change reported from disk.
   */
  fingerprint: () => Promise<string>
}

function loaderOf(on: dispatch.DiffOn, repo: string, target: DiffTarget): DiffLoader {
  return {
    listFiles: () => dispatch.changedFiles(on, repo, target),
    // With the fingerprint taken before git starts, for comparing with later.
    streamPatch: (onBatch, maxFileBytes) =>
      dispatch.patchStream(on, repo, target, onBatch, maxFileBytes, true),
    filePatch: (path, previousPath) => dispatch.patch(on, repo, target, path, previousPath),
    fingerprint: () => dispatch.diffFingerprint(on, repo, target),
  }
}

/** Equal for two sources exactly when they show the same changes (on the same machine). */
export function sourceKey(source: DiffSource): string {
  const shown =
    source.kind === "branch"
      ? `branch:${source.repo}:${source.base}...${source.branch}`
      : source.kind === "commit"
        ? `commit:${source.repo}:${source.id}`
        : `${source.kind}:${source.repo}`
  return source.on === undefined ? shown : `${repoKey(source.on)}:${shown}`
}

/** The machine a source is on. */
export const whereOf = (source: DiffSource): Where => source.on?.where ?? HERE

/** `on` for a source of `repo`: none for this Mac's. */
const onOf = (repo: RepoRef) => (isLocal(repo) ? {} : { on: repo })

/**
 * Everything not committed in one checkout (see the "uncommitted" source); `repository` is the
 * repository's own path, as its machine lists it.
 */
export const uncommittedSource = (checkout: CheckoutRef, repository: string): DiffSource => ({
  kind: "uncommitted",
  repo: checkout.path,
  repository,
  ...onOf(checkout.repo),
})

/** What a branch changed since it left the base, read in `folder` (any checkout of `repo`). */
export const branchSource = (
  repo: RepoRef,
  folder: string,
  base: string,
  branch: string
): DiffSource => ({ kind: "branch", repo: folder, base, branch, ...onOf(repo) })

/** What one commit changed, read in `folder` (any checkout of `repo`). */
export const commitSource = (repo: RepoRef, folder: string, id: string): DiffSource => ({
  kind: "commit",
  repo: folder,
  id,
  ...onOf(repo),
})

/**
 * Whether what a source shows can change with what is on disk: a checkout's changes and a
 * branch's can, a commit's never does (nothing to compare after a change or on focus).
 */
export const followsDisk = (source: DiffSource) => source.kind !== "commit"

function targetOf(source: DiffSource): DiffTarget {
  if (source.kind === "branch") return { kind: "branch", base: source.base, branch: source.branch }
  if (source.kind === "commit") return { kind: "commit", id: source.id }
  if (source.kind === "uncommitted") return { kind: "uncommitted" }
  return { kind: source.kind === "staged" ? "staged" : "unstaged" }
}

/** The target a source asks the backend for (exported for its tests). */
export const targetFor = targetOf

/** Where a source's files and patch come from: its machine, with the matching target. */
export function loaderFor(source: DiffSource): DiffLoader {
  return loaderOf(source.on ?? HERE, source.repo, targetOf(source))
}
