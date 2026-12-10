import { QueryObserver } from "@tanstack/react-query"
import { describe, expect, it, vi } from "vitest"

import { HERE, checkoutOf, localRepo, machineRepo, thereFrom } from "@/features/machines/where"
import { createQueryClient, ofAnotherHelper, queryKeys } from "@/features/repos/query"

// The few parts of a page the query client listens to, without a DOM: events and whether
// the page is visible. Set up before the query client's modules look for a window.
const page = vi.hoisted(() => {
  const window = new EventTarget()
  const visibility: { visibilityState: "hidden" | "visible" } = { visibilityState: "hidden" }
  const document = Object.assign(new EventTarget(), visibility)
  vi.stubGlobal("window", window)
  vi.stubGlobal("document", document)
  return { window, document }
})

const settle = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 30)
  })

it("refetches what is on screen when the window gains focus, and on nothing else", async () => {
  const client = createQueryClient()
  client.mount()
  let calls = 0
  const observer = new QueryObserver(client, {
    queryKey: ["on-screen"],
    queryFn: () => Promise.resolve((calls += 1)),
  })
  const unsubscribe = observer.subscribe(() => undefined)
  await vi.waitFor(() => {
    expect(calls).toBe(1)
  })

  // The window shown for the first time after its page loaded, with nobody at it; then the
  // network going away and coming back. None of it is a person coming back.
  page.document.visibilityState = "visible"
  page.document.dispatchEvent(new Event("visibilitychange"))
  page.window.dispatchEvent(new Event("offline"))
  page.window.dispatchEvent(new Event("online"))
  await settle()
  expect(calls).toBe(1)

  // A person comes back to the window.
  page.window.dispatchEvent(new Event("focus"))
  await vi.waitFor(() => {
    expect(calls).toBe(2)
  })

  // Away to another app and back again.
  page.window.dispatchEvent(new Event("blur"))
  page.document.dispatchEvent(new Event("visibilitychange"))
  await settle()
  expect(calls).toBe(2)
  page.window.dispatchEvent(new Event("focus"))
  await vi.waitFor(() => {
    expect(calls).toBe(3)
  })
  unsubscribe()
  client.unmount()
})

// Every key this machine's queries use, as they were before keys took the machine: pinned so
// that a key of this machine never changes (the self-tests and the cache depend on them).
/** Repository 5's overview as read from `machine` through `helper`. */
const overview = (machine: string, helper: string) =>
  queryKeys.overview(machineRepo(thereFrom(machine, helper), 5))

describe("this machine's keys", () => {
  const repo = localRepo(5)
  const path = "/r/wt"
  const base = "refs/remotes/origin/main"
  const table: Array<[string, ReadonlyArray<unknown>, ReadonlyArray<unknown>]> = [
    ["repositories", queryKeys.repositories(HERE), ["repositories"]],
    ["archived", queryKeys.archived(HERE), ["repositories", "archived"]],
    ["anyRepository", queryKeys.anyRepository(HERE), ["repository"]],
    ["repository", queryKeys.repository(repo), ["repository", 5]],
    ["overview", queryKeys.overview(repo), ["repository", 5, "overview"]],
    ["notes", queryKeys.notes(repo), ["repository", 5, "notes"]],
    ["pullRequests", queryKeys.pullRequests(repo), ["repository", 5, "pull-requests"]],
    ["lastFetched", queryKeys.lastFetched(repo), ["repository", 5, "last-fetched"]],
    [
      "menuPreviews",
      queryKeys.menuPreviews(repo, "feat/x"),
      ["repository", 5, "menu-previews", "feat/x"],
    ],
    ["anyLocation", queryKeys.anyLocation(HERE), ["location"]],
    [
      "locationStatus",
      queryKeys.locationStatus(checkoutOf(repo, path)),
      ["location", "/r/wt", "status"],
    ],
    [
      "locationStatus, none",
      queryKeys.locationStatus(checkoutOf(repo, "")),
      ["location", "", "status"],
    ],
    [
      "uncommitted",
      queryKeys.uncommitted(checkoutOf(repo, path)),
      ["location", "/r/wt", "uncommitted"],
    ],
    [
      "uncommitted, none",
      queryKeys.uncommitted(checkoutOf(repo, "")),
      ["location", "", "uncommitted"],
    ],
    ["commits", queryKeys.commits(repo), ["repository", 5, "commits"]],
    [
      "commitListKey",
      queryKeys.commitListKey(repo, "feat/x", base, 3),
      ["repository", 5, "commits", "key", "feat/x", base, 3],
    ],
    [
      "commitListKey, no base",
      queryKeys.commitListKey(repo, "main", null, 0),
      ["repository", 5, "commits", "key", "main", "", 0],
    ],
    [
      "commitPages",
      queryKeys.commitPages(repo, "own", "feat/x", base, "k1"),
      ["repository", 5, "commits", "pages", "own", "feat/x", base, "k1"],
    ],
    [
      "commitDetails",
      queryKeys.commitDetails(repo, "abc", "feat/x\u0000k1"),
      ["repository", 5, "commits", "details", "abc", "feat/x\u0000k1"],
    ],
    ["commitAvatar", queryKeys.commitAvatar(repo, "a@b.c"), ["repository", 5, "avatars", "a@b.c"]],
    [
      "commitAvatar, no scope",
      queryKeys.commitAvatar(localRepo(-1), ""),
      ["repository", -1, "avatars", ""],
    ],
    ["sessions", queryKeys.sessions(repo), ["repository", 5, "sessions"]],
    [
      "sessionCounts",
      queryKeys.sessionCounts(repo, "s1"),
      ["repository", 5, "sessions", "counts", "s1"],
    ],
    ["sessionList", queryKeys.sessionList(repo, "s1"), ["repository", 5, "sessions", "list", "s1"]],
    ["sessionRoots", queryKeys.sessionRoots(HERE), ["session-roots"]],
    ["terminals", queryKeys.terminals, ["terminals"]],
    ["tools", queryKeys.tools(HERE), ["tools"]],
    ["watchStatus", queryKeys.watchStatus(HERE), ["watch-status"]],
  ]

  it.each(table)("%s is as it was", (_name, key, was) => {
    expect(key).toEqual(was)
  })

  it("covers every key but another machine's own", () => {
    const named = new Set(table.map(([name]) => name.split(",")[0]))
    // Another machine's only: this Mac's folders are chosen in the system's picker.
    expect(Object.keys(queryKeys).filter((name) => !named.has(name))).toEqual([
      "folders",
      "machine",
    ])
  })

  it("puts every key of another machine behind it, and none of this Mac's", () => {
    const there = thereFrom("m1", "h1")
    const elsewhere = machineRepo(there, 5)
    const local = table.map(([, key]) => key)
    const remote: Array<ReadonlyArray<unknown>> = [
      queryKeys.repositories(there),
      queryKeys.archived(there),
      queryKeys.anyRepository(there),
      queryKeys.repository(elsewhere),
      queryKeys.overview(elsewhere),
      queryKeys.notes(elsewhere),
      queryKeys.pullRequests(elsewhere),
      queryKeys.lastFetched(elsewhere),
      queryKeys.anyLocation(there),
      queryKeys.locationStatus(checkoutOf(elsewhere, path)),
      queryKeys.uncommitted(checkoutOf(elsewhere, path)),
      queryKeys.commits(elsewhere),
      queryKeys.commitListKey(elsewhere, "feat/x", base, 3),
      queryKeys.commitPages(elsewhere, "own", "feat/x", base, "k1"),
      queryKeys.commitDetails(elsewhere, "abc", "feat/x"),
      queryKeys.commitAvatar(elsewhere, "a@b.c"),
      queryKeys.sessions(elsewhere),
      queryKeys.sessionCounts(elsewhere, "s1"),
      queryKeys.sessionList(elsewhere, "s1"),
      queryKeys.sessionRoots(there),
      queryKeys.tools(there),
      queryKeys.watchStatus(there),
      queryKeys.folders(there, null),
      queryKeys.folders(there, "/home"),
    ]
    for (const key of remote) expect(key.slice(0, 3)).toEqual(["machine", "m1", "h1"])
    for (const key of remote) expect(key.slice(0, 3)).toEqual(queryKeys.machine(there))
    for (const key of local) expect(key[0]).not.toBe("machine")
    // The same repository id and path on two machines are two keys.
    expect(queryKeys.overview(elsewhere)).not.toEqual(queryKeys.overview(repo))
    expect(queryKeys.overview(elsewhere).slice(3)).toEqual(queryKeys.overview(repo))
  })

  it("tells what was read through another helper of a machine, and nothing of this Mac", () => {
    expect(ofAnotherHelper(overview("m1", "h0"), "m1", "h1")).toBe(true)
    expect(ofAnotherHelper(overview("m1", "h1"), "m1", "h1")).toBe(false)
    expect(ofAnotherHelper(overview("m2", "h0"), "m1", "h1")).toBe(false)
    for (const [, key] of table) expect(ofAnotherHelper(key, "m1", "h1")).toBe(false)
  })
})
