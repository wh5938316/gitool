import type { MachineAt } from "@/lib/bindings/MachineAt"

/**
 * Which machine something is on. A repository's id, a session's key and a checkout's path are
 * each machine's own: two machines both have a repository 1, and two Macs of one user name have
 * the same paths. So everything of a repository is reached through a `RepoRef`, which says the
 * machine; what changes a repository or opens something on this computer takes a `LocalRepo` or
 * `Here`, and a value of another machine does not compile there.
 */

declare const machineBrand: unique symbol
declare const helperBrand: unique symbol
/** A machine's id in the list, as only a status of that machine gives it (`thereFrom`). */
export type MachineId = string & { readonly [machineBrand]: true }
/** The identity of the helper the page read a machine's data from. */
export type HelperId = string & { readonly [helperBrand]: true }

/** This Mac. */
export type Here = { readonly kind: "here" }
/** Another machine, and the helper there that what is shown was read from. */
export type There = {
  readonly kind: "there"
  readonly machine: MachineId
  readonly helper: HelperId
}
export type Where = Here | There

export type LocalRepo = { readonly where: Here; readonly id: number }
export type MachineRepo = { readonly where: There; readonly id: number }
/** A registered repository, on the machine that registered it. */
export type RepoRef = LocalRepo | MachineRepo
/**
 * One checkout of a repository: on this Mac its folder, on another machine its key (its path as
 * that machine's overview lists it, never used as a path here).
 */
export type CheckoutRef = { readonly repo: RepoRef; readonly path: string }
export type LocalCheckout = { readonly repo: LocalRepo; readonly path: string }

export const HERE: Here = Object.freeze({ kind: "here" })

// Refs are kept, one per machine, repository and checkout, so that a page's effects and memos
// that depend on one see the same object on every render.
const theres = new Map<string, There>()
const locals = new Map<number, LocalRepo>()
const machines = new Map<string, MachineRepo>()
const checkouts = new Map<string, CheckoutRef>()

/**
 * The machine `machine` with the helper `helper` there. Only what reads the machines' states
 * and events calls this (features/machines).
 */
export function thereFrom(machine: string, helper: string): There {
  const key = `${machine}\u0000${helper}`
  let there = theres.get(key)
  if (there === undefined) {
    there = Object.freeze({
      kind: "there",
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the brands are given here, and only here
      machine: machine as MachineId,
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- as above
      helper: helper as HelperId,
    })
    theres.set(key, there)
  }
  return there
}

/** A short text naming the machine: "here" for this Mac, else its id and helper. */
export function whereKey(where: Where): string {
  return where.kind === "here" ? "here" : `m:${where.machine}:${where.helper}`
}

/** A repository of this Mac, by its id. */
export function localRepo(id: number): LocalRepo {
  let repo = locals.get(id)
  if (repo === undefined) {
    repo = Object.freeze({ where: HERE, id })
    locals.set(id, repo)
  }
  return repo
}

/** A repository of another machine, by its id there. */
export function machineRepo(there: There, id: number): MachineRepo {
  const key = `${whereKey(there)}\u0000${id}`
  let repo = machines.get(key)
  if (repo === undefined) {
    repo = Object.freeze({ where: there, id })
    machines.set(key, repo)
  }
  return repo
}

/** The repository `id` of the machine `where`. */
export function repoAt(where: Here, id: number): LocalRepo
export function repoAt(where: There, id: number): MachineRepo
export function repoAt(where: Where, id: number): RepoRef
export function repoAt(where: Where, id: number): RepoRef {
  return where.kind === "here" ? localRepo(id) : machineRepo(where, id)
}

/**
 * A text that tells repositories apart across machines. For this Mac it is the id alone, as
 * every key of the page built from a repository's id was before there were other machines (the
 * scroll memory, the note saves' order, the commits shown), so none of them changes.
 */
export function repoKey(repo: RepoRef): string {
  return repo.where.kind === "here" ? String(repo.id) : `${whereKey(repo.where)}:${repo.id}`
}

/** The checkout `path` of `repo`. */
export function checkoutOf(repo: LocalRepo, path: string): LocalCheckout
export function checkoutOf(repo: RepoRef, path: string): CheckoutRef
export function checkoutOf(repo: RepoRef, path: string): CheckoutRef {
  const key = `${repoKey(repo)}\u0000${path}`
  let checkout = checkouts.get(key)
  if (checkout === undefined) {
    checkout = Object.freeze({ repo, path })
    checkouts.set(key, checkout)
  }
  return checkout
}

/** Whether a repository is this Mac's (narrows it to `LocalRepo`). */
export const isLocal = (repo: RepoRef): repo is LocalRepo => repo.where.kind === "here"

/** What a request to another machine carries to say where it goes. */
export const atOf = (there: There): MachineAt => ({ machine: there.machine, helper: there.helper })
