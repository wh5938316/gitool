import type { QueryClient } from "@tanstack/react-query"

import { noteChanges } from "@/features/live/refresh"
import { noteStatus, readMachines } from "@/features/machines/list"
import { type There, thereFrom } from "@/features/machines/where"
import { ofAnotherHelper, queryKeys } from "@/features/repos/query"
import { isSessionQuery, noteScanStatus } from "@/features/sessions/scan-status"
import { backend } from "@/lib/backend"
import type { MachineEvent } from "@/lib/bindings/MachineEvent"
import type { RecordKind } from "@/lib/bindings/RecordKind"

let settle: (subscribed: boolean) => void = () => {}
/** Settles with whether the page took the other machines' events (for the ping self-test). */
export const subscribed: Promise<boolean> = new Promise((resolve) => {
  settle = resolve
})

let started = false

/**
 * Takes what happens on and to the other machines, once per page load (the only subscription
 * to them: the backend keeps one, a second would replace it), and has what is on screen of
 * each machine follow it: its files and refs changing (as this Mac's watcher's changes do), its
 * session scans, its records changed by someone else, and its connection reaching another
 * helper (what was read from the one before is not this one's).
 */
export function startMachineEvents(client: QueryClient): void {
  if (started) return
  started = true
  backend
    .machineSubscribe((event) => {
      follow(client, event)
    })
    .then(
      () => {
        settle(true)
        // Read after the events are taken, so that no change of state falls between the two.
        readMachines().catch((error: unknown) => {
          // oxlint-disable-next-line no-console -- as below
          console.warn(`the machines could not be read: ${String(error)}`)
        })
      },
      (error: unknown) => {
        // oxlint-disable-next-line no-console -- the page has no other log; the self-test forwards warnings to stderr
        console.warn(`other machines' events are off: ${String(error)}`)
        settle(false)
      }
    )
}

function follow(client: QueryClient, { machine, helper, happening }: MachineEvent): void {
  if (happening.kind === "status") {
    // The state first: the queries' gate reads it (`reachable`), so what is invalidated below
    // is read again only once the machine counts as connected.
    noteStatus(happening.status)
    if (helper !== null) {
      client.removeQueries({
        predicate: (query) => ofAnotherHelper(query.queryKey, machine, helper),
      })
      // Connected (again): whatever happened while it was not was not heard.
      if (happening.status.state.state === "connected")
        void client.invalidateQueries({ queryKey: ["machine", machine] })
    }
    return
  }
  // Only a connected machine has anything else to say, and it names the helper.
  if (helper === null) return
  const there = thereFrom(machine, helper)
  if (happening.kind === "changes") noteChanges(happening.batch, there)
  else if (happening.kind === "scanStatus") noteScanStatus(happening.status, there)
  else if (happening.kind === "records" && happening.records !== null)
    void readRecordsAgain(client, there, happening.records)
  // A kind of record not named, or events lost: everything of it may have changed.
  else void client.invalidateQueries({ queryKey: queryKeys.machine(there) })
}

/** Reads again what shows the records of `kind` of the machine `there`. */
function readRecordsAgain(client: QueryClient, there: There, kind: RecordKind): Promise<void> {
  if (kind === "repositories")
    // Both lists, and a repository's page, which says when it is archived or deleted.
    return Promise.all([
      client.invalidateQueries({ queryKey: queryKeys.repositories(there) }),
      client.invalidateQueries({ queryKey: queryKeys.anyRepository(there) }),
    ]).then(() => undefined)
  if (kind === "notes")
    return client.invalidateQueries({
      queryKey: queryKeys.anyRepository(there),
      predicate: (query) => query.queryKey.at(-1) === "notes",
    })
  if (kind === "bindings")
    return client.invalidateQueries({
      predicate: (query) => isSessionQuery(query.queryKey, there),
    })
  return client.invalidateQueries({ queryKey: queryKeys.sessionRoots(there) })
}
