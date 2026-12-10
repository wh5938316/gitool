import { linkOptions } from "@tanstack/react-router"

import type { RepoRef } from "@/features/machines/where"
import type { SessionView } from "@/features/sessions/model"

/**
 * The links to a repository's pages: the page's only place that names their routes
 * (`tests/machine-routing.test.ts`), so that a link is always to the machine the repository is
 * on. This Mac's pages are `/repos/<id>/…`; another machine's have no pages yet, and asking for
 * a link to one throws.
 */

function idOf(repo: RepoRef): string {
  if (repo.where.kind !== "here") throw new Error("another machine's pages do not exist yet")
  return String(repo.id)
}

/** The branch list. */
export const branchesLink = (repo: RepoRef) =>
  linkOptions({ to: "/repos/$repoId", params: { repoId: idOf(repo) } })

/** One branch's page, or a checkout's that is not on a branch. */
export const branchLink = (repo: RepoRef, search: { branch: string } | { location: string }) =>
  linkOptions({ to: "/repos/$repoId/branch", params: { repoId: idOf(repo) }, search })

/** Every session of the repository, in one of its views. */
export const sessionsLink = (repo: RepoRef, view: SessionView) =>
  linkOptions({ to: "/repos/$repoId/sessions", params: { repoId: idOf(repo) }, search: { view } })
