import type { DiffViewHandle } from "@/features/diff/session"
import { createStore } from "@/features/diff/store"

/**
 * The diff view the branch detail currently shows, for the self-test: it drives the view
 * through the same handle the benchmark uses. Nothing in the app reads it.
 */
export const detailDiffView = createStore<DiffViewHandle | null>(null)
