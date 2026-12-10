import { linkOptions } from "@tanstack/react-router"

import type { MachineId, RepoRef } from "@/features/machines/where"
import type { SessionView } from "@/features/sessions/model"

/**
 * The links to a repository's pages: the page's only place that names their routes
 * (`tests/machine-routing.test.ts`), so that a link is always to the machine the repository is
 * on. This Mac's pages are `/repos/<id>/…`, as they always were; another machine's are the same
 * under `/machines/<machine>/…`.
 */

/** The branch list. */
export const branchesLink = (repo: RepoRef) =>
  repo.where.kind === "here"
    ? linkOptions({ to: "/repos/$repoId", params: { repoId: String(repo.id) } })
    : linkOptions({
        to: "/machines/$machineId/repos/$repoId",
        params: { machineId: repo.where.machine, repoId: String(repo.id) },
      })

/** One branch's page, or a checkout's that is not on a branch. */
export const branchLink = (repo: RepoRef, search: { branch: string } | { location: string }) =>
  repo.where.kind === "here"
    ? linkOptions({ to: "/repos/$repoId/branch", params: { repoId: String(repo.id) }, search })
    : linkOptions({
        to: "/machines/$machineId/repos/$repoId/branch",
        params: { machineId: repo.where.machine, repoId: String(repo.id) },
        search,
      })

/** Every session of the repository, in one of its views. */
export const sessionsLink = (repo: RepoRef, view: SessionView) =>
  repo.where.kind === "here"
    ? linkOptions({
        to: "/repos/$repoId/sessions",
        params: { repoId: String(repo.id) },
        search: { view },
      })
    : linkOptions({
        to: "/machines/$machineId/repos/$repoId/sessions",
        params: { machineId: repo.where.machine, repoId: String(repo.id) },
        search: { view },
      })

/** A machine's own page: its connection, and its repositories. */
export const machineLink = (machine: MachineId | string) =>
  linkOptions({ to: "/machines/$machineId", params: { machineId: machine } })

/** Where a machine's archived repositories are: this Mac's archive, or another machine's. */
export const archiveLink = (machine: MachineId | string | null) =>
  machine === null
    ? linkOptions({ to: "/archive" })
    : linkOptions({ to: "/machines/$machineId/archive", params: { machineId: machine } })
