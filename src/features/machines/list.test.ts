import { describe, expect, it, vi } from "vitest"

import { localRepo, machineRepo, thereFrom } from "@/features/machines/where"
import { queryKeys } from "@/features/repos/query"
import type { HelperFacts } from "@/lib/bindings/HelperFacts"
import type { LinkState } from "@/lib/bindings/LinkState"
import type { MachineList } from "@/lib/bindings/MachineList"
import type { MachineStatus } from "@/lib/bindings/MachineStatus"

/** The answers `machineList` gives, in turn; each waits for its own promise. */
const lists: Array<Promise<MachineList>> = []

vi.mock("@/lib/backend", () => ({
  backend: {
    machineList: vi.fn<() => Promise<MachineList>>(async () => {
      const next = lists.shift()
      if (next === undefined) throw new Error("not expected")
      return next
    }),
  },
}))

const { enabledWhen, noteStatus, reachable, readMachines, thereOf } =
  await import("@/features/machines/list")

const helper = (identity: string): HelperFacts => ({
  identity,
  version: "0.1.1",
  platform: "linux-x86_64",
  protocol: 1,
  offline: true,
})

const status = (
  id: string,
  state: LinkState,
  lastHelper: HelperFacts | null = null,
  name = id
): MachineStatus => ({
  entry: { id, name, target: `${id}.example`, helperDir: null },
  state,
  lastHelper,
})

const connected = (id: string, identity: string, name = id) =>
  status(id, { state: "connected", helper: helper(identity), since: 1 }, null, name)
const down = (id: string, lastHelper: HelperFacts | null = null) =>
  status(id, { state: "down", problem: "offline", detail: null, since: 1, retryAt: 2 }, lastHelper)

/** A list `machineList` answers when the function given back is called. */
function heldList(list: MachineList): () => void {
  const gate: { open?: () => void } = {}
  lists.push(
    new Promise<void>((resolve) => {
      gate.open = resolve
    }).then(() => list)
  )
  return () => {
    gate.open?.()
  }
}

describe("the machines' states and the gate", () => {
  it("lets this Mac's queries through, and another machine's only to the helper it is connected to", async () => {
    const release = heldList({ machines: [connected("m-a", "h-1"), down("m-b")], skipped: 0 })
    const reading = readMachines()
    release()
    await reading
    const a = thereFrom("m-a", "h-1")
    expect(reachable(queryKeys.repositories({ kind: "here" }))).toBe(true)
    expect(reachable(queryKeys.overview(localRepo(1)))).toBe(true)
    expect(reachable(queryKeys.repositories(a))).toBe(true)
    expect(reachable(queryKeys.overview(machineRepo(a, 3)))).toBe(true)
    // The same machine on another helper (it was replaced), one that is down, one not listed.
    expect(reachable(queryKeys.repositories(thereFrom("m-a", "h-0")))).toBe(false)
    expect(reachable(queryKeys.repositories(thereFrom("m-b", "h-1")))).toBe(false)
    expect(reachable(queryKeys.repositories(thereFrom("m-z", "h-1")))).toBe(false)
    expect(enabledWhen(true)({ queryKey: queryKeys.repositories(a) })).toBe(true)
    expect(enabledWhen(false)({ queryKey: queryKeys.repositories(a) })).toBe(false)
    expect(enabledWhen(true)({ queryKey: queryKeys.repositories(thereFrom("m-b", "h")) })).toBe(
      false
    )
    // Once it goes down, nothing of it is read.
    noteStatus(down("m-a", helper("h-1")))
    expect(reachable(queryKeys.repositories(a))).toBe(false)
  })

  it("keeps a state an event gave while the list was being read, with the list's entry", async () => {
    noteStatus(down("m-a"))
    const release = heldList({
      machines: [connected("m-a", "h-0", "renamed"), down("m-b")],
      skipped: 1,
    })
    const reading = readMachines()
    // Heard after the list was asked for: newer than what the list says.
    noteStatus(connected("m-a", "h-2"))
    release()
    await reading
    expect(reachable(queryKeys.repositories(thereFrom("m-a", "h-2")))).toBe(true)
    expect(reachable(queryKeys.repositories(thereFrom("m-a", "h-0")))).toBe(false)
    // A state heard before the read began is the list's to replace.
    noteStatus(connected("m-b", "h-5"))
    const again = heldList({ machines: [connected("m-a", "h-2"), down("m-b")], skipped: 0 })
    const second = readMachines()
    again()
    await second
    expect(reachable(queryKeys.repositories(thereFrom("m-b", "h-5")))).toBe(false)
  })

  it("shows a machine down with the helper it last had, and none never reached", () => {
    expect(thereOf(connected("m-a", "h-1"))).toEqual(thereFrom("m-a", "h-1"))
    expect(thereOf(down("m-a", helper("h-1")))).toEqual(thereFrom("m-a", "h-1"))
    expect(thereOf(down("m-a"))).toBeNull()
    expect(thereOf(status("m-a", { state: "connecting", attempt: 1 }))).toBeNull()
  })
})
