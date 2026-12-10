import { useSyncExternalStore } from "react"

import { type There, thereFrom } from "@/features/machines/where"
import { backend } from "@/lib/backend"
import type { MachineEntry } from "@/lib/bindings/MachineEntry"
import type { MachineStatus } from "@/lib/bindings/MachineStatus"

/**
 * The other machines of the list and their connections' states, as the page last heard them:
 * read once the page has taken their events (`events.ts`), then kept by those events, and read
 * again after the page changes the list. Kept outside React so that the query client's gate
 * (`reachable`) reads it synchronously.
 */
export type Machines = {
  /** In the list's order. */
  readonly machines: ReadonlyArray<MachineStatus>
  /** Entries of the stored list that could not be used. */
  readonly skipped: number
  /** Whether the list has been read at all. */
  readonly read: boolean
}

let shown: Machines = { machines: [], skipped: 0, read: false }
const listeners = new Set<() => void>()
/** When each machine's state last came from an event, counted in events. */
const heardAt = new Map<string, number>()
let heard = 0

function publish(next: Machines): void {
  shown = next
  for (const listener of listeners) listener()
}

/** Takes a machine's state from an event: newer than any list read before it. */
export function noteStatus(status: MachineStatus): void {
  heard += 1
  heardAt.set(status.entry.id, heard)
  const known = shown.machines.some((one) => one.entry.id === status.entry.id)
  publish({
    ...shown,
    machines: known
      ? shown.machines.map((one) => (one.entry.id === status.entry.id ? status : one))
      : [...shown.machines, status],
  })
}

/**
 * Reads the list again. A machine whose state an event gave while the list was being read
 * keeps that state: the event is the newer of the two.
 */
export async function readMachines(): Promise<void> {
  const before = heard
  const list = await backend.machineList()
  const fresher = new Map(
    shown.machines
      .filter((one) => (heardAt.get(one.entry.id) ?? 0) > before)
      .map((one) => [one.entry.id, one])
  )
  publish({
    machines: list.machines.map((one) => {
      const event = fresher.get(one.entry.id)
      return event === undefined ? one : { ...event, entry: one.entry }
    }),
    skipped: list.skipped,
    read: true,
  })
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The machines of the list, kept up to date. */
export function useMachines(): Machines {
  return useSyncExternalStore(subscribe, () => shown)
}

/** One machine of the list by its id; `undefined` when it is not in the list. */
export function useMachine(id: string): MachineStatus | undefined {
  return useMachines().machines.find((one) => one.entry.id === id)
}

/**
 * What of the machine the page shows: the helper it is connected to, or, while it is not, the
 * one it was last (what was read from there stays on screen, faded); `null` when it has not
 * been reached in this run.
 */
export function thereOf(status: MachineStatus): There | null {
  if (status.state.state === "connected")
    return thereFrom(status.entry.id, status.state.helper.identity)
  if (status.lastHelper !== null) return thereFrom(status.entry.id, status.lastHelper.identity)
  return null
}

/** Whether the machine is connected to the helper `helper`. */
function connectedTo(machine: string, helper: unknown): boolean {
  const status = shown.machines.find((one) => one.entry.id === machine)
  return (
    status !== undefined &&
    status.state.state === "connected" &&
    status.state.helper.identity === helper
  )
}

/**
 * Whether a query may be read now: anything of this Mac always; another machine's only while
 * that machine is connected to the helper its key names. So a machine that is down keeps what
 * was read from it on screen and is not asked (the query client's default `enabled`).
 */
export function reachable(key: ReadonlyArray<unknown>): boolean {
  if (key[0] !== "machine") return true
  return typeof key[1] === "string" && connectedTo(key[1], key[2])
}

/** A query's `enabled` that also waits for its machine: `when` and `reachable`. */
export const enabledWhen =
  (when: boolean) =>
  (query: { queryKey: ReadonlyArray<unknown> }): boolean =>
    when && reachable(query.queryKey)

/** The form of a machine, as the person typed it (empty name and folder: none). */
export type MachineForm = { target: string; name: string; helperDir: string }

const orNull = (text: string) => (text.trim() === "" ? null : text.trim())

/**
 * Adds a machine, after the person confirms in the system's own dialog what will be connected
 * to and run (the backend asks); `null` when they declined.
 */
export async function addMachine(form: MachineForm): Promise<MachineEntry | null> {
  const added = await backend.machineAdd(
    form.target.trim(),
    orNull(form.name),
    orNull(form.helperDir)
  )
  await readMachines()
  return added
}

/** Changes a machine, confirmed as adding one is; `null` when the person declined. */
export async function editMachine(id: string, form: MachineForm): Promise<MachineEntry | null> {
  const changed = await backend.machineEdit(
    id,
    form.target.trim(),
    orNull(form.name),
    orNull(form.helperDir)
  )
  await readMachines()
  return changed
}

/** Takes a machine out of the list (nothing on the machine changes). */
export async function removeMachine(id: string): Promise<void> {
  await backend.machineRemove(id)
  await readMachines()
}

/** Tries a machine that is down again now. */
export function retryMachine(id: string): Promise<null> {
  return backend.machineRetry(id)
}
