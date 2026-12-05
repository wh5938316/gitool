import type { DiffSession } from "@/features/diff/session"

/**
 * The diff views that are mounted, so that a change reported from disk (or the window
 * regaining focus) can ask each to check whether what it shows moved. Sessions add and
 * remove themselves as they start and are disposed.
 */
export const liveDiffs = new Set<DiffSession>()
