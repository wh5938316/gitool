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
    }
  | {
      /** The staged changes of one checkout: HEAD versus index. */
      kind: "staged"
      repo: string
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

/** How the view gets the files and patch of one source. */
export type DiffLoader = {
  /** The changed files, without content. Cheap; answers before any patch. */
  listFiles: () => Promise<Array<ChangedFile>>
  /**
   * Streams the whole patch in batches of whole files. A file over `maxFileBytes`
   * arrives as its header lines only. `onBatch` may still be called after the
   * promise resolves; `summary.batches` says how many to expect.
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
}

function loaderOf(repo: string, target: DiffTarget): DiffLoader {
  return {
    listFiles: () => backend.diffChangedFiles(repo, target),
    streamPatch: (onBatch, maxFileBytes) =>
      backend.diffPatchStream(repo, onBatch, maxFileBytes, target),
    filePatch: (path, previousPath) => backend.diffPatch(repo, path, previousPath, target),
  }
}

/** Equal for two sources exactly when they show the same changes. */
export function sourceKey(source: DiffSource): string {
  if (source.kind === "branch") return `branch:${source.repo}:${source.base}...${source.branch}`
  return `${source.kind}:${source.repo}`
}

function targetOf(source: DiffSource): DiffTarget {
  if (source.kind === "branch") return { kind: "branch", base: source.base, branch: source.branch }
  return { kind: source.kind === "staged" ? "staged" : "unstaged" }
}

/** Where a source's files and patch come from: the backend, with the matching target. */
export function loaderFor(source: DiffSource): DiffLoader {
  return loaderOf(source.repo, targetOf(source))
}
