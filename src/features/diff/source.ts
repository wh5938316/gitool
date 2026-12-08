import { backend } from "@/lib/backend"
import type { ChangedFile } from "@/lib/bindings/ChangedFile"
import type { DiffTarget } from "@/lib/bindings/DiffTarget"
import type { PatchStreamSummary } from "@/lib/bindings/PatchStreamSummary"

/**
 * What a diff view shows. A discriminated union so that a new kind of source is a new
 * entry here, without changing any caller of the view.
 */
export type DiffSource =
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

function loaderOf(repo: string, target: DiffTarget): DiffLoader {
  return {
    listFiles: () => backend.diffChangedFiles(repo, target),
    // With the fingerprint taken before git starts, for comparing with later.
    streamPatch: (onBatch, maxFileBytes) =>
      backend.diffPatchStream(repo, onBatch, maxFileBytes, target, true),
    filePatch: (path, previousPath) => backend.diffPatch(repo, path, previousPath, target),
    fingerprint: () => backend.diffFingerprint(repo, target),
  }
}

/** Equal for two sources exactly when they show the same changes. */
export function sourceKey(source: DiffSource): string {
  if (source.kind === "branch") return `branch:${source.repo}:${source.base}...${source.branch}`
  if (source.kind === "commit") return `commit:${source.repo}:${source.id}`
  return `${source.kind}:${source.repo}`
}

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

/** Where a source's files and patch come from: the backend, with the matching target. */
export function loaderFor(source: DiffSource): DiffLoader {
  return loaderOf(source.repo, targetOf(source))
}
