import { pollUntil, seconds, within } from "@/bench/wait"
import { onScanStatus } from "@/features/sessions/scan-status"
import { backend } from "@/lib/backend"
import type { RepositorySessions } from "@/lib/bindings/RepositorySessions"
import type { ScanStatus } from "@/lib/bindings/ScanStatus"
import type { ScanSummary } from "@/lib/bindings/ScanSummary"
import type { SessionGroup } from "@/lib/bindings/SessionGroup"
import type { SessionRoot } from "@/lib/bindings/SessionRoot"
import type { SessionSource } from "@/lib/bindings/SessionSource"
import type { SkipCounts } from "@/lib/bindings/SkipCounts"

/** Session labels (S1, D2, C1, ...) per group key. */
type Groups = {
  branches: Record<string, Array<string>>
  goneBranches: Record<string, Array<string>>
  withoutBranch: Array<string>
  locations: Record<string, Array<string>>
}

type ScanExpectation = Record<string, number>

/** What bench/make-sessions-sample.mjs built (its manifest), plus the runner's additions. */
export type SessionsArgs = {
  phase: "first" | "second"
  repos: { app: string; lib: string; other: string }
  roots: Array<SessionRoot>
  ids: Record<string, string>
  firstScan: Record<SessionSource, ScanExpectation> & { sessionsTotal: number }
  first: Groups & { lib: Array<string> }
  second: Groups & { sessionsTotal: number }
  details: Record<
    string,
    {
      source?: SessionSource
      title?: string | null
      resumeCommand?: string
      directoryExists?: boolean
      archived?: boolean
    }
  >
  /** Second launch: bytes the Claude Code roots must give (what was appended and added). */
  expectedClaudeBytes?: number
}

type Checks = Record<string, boolean>

const PHASE_MS = 120_000
const CALL_MS = 20_000
const SCAN_MS = 60_000

let step = "starting"
function log(next: string) {
  step = next
  void backend.selftestLog(`sessions +${(performance.now() / 1000).toFixed(1)}s: ${next}`)
}

const ask = <T>(what: string, promise: Promise<T>) => within(what, promise, CALL_MS)

/** What did not match, to say why a check failed. Synthetic ids and paths only. */
const mismatches: Array<string> = []

function same(name: string, actual: unknown, expected: unknown): boolean {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok)
    mismatches.push(`${name}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`)
  return ok
}

const byText = (a: string, b: string) => a.localeCompare(b)
const byKey = (a: readonly [string, unknown], b: readonly [string, unknown]) =>
  a[0].localeCompare(b[0])

/** A field of an object by name, as `unknown`. */
function field(object: object, key: string): unknown {
  for (const [name, value] of Object.entries(object)) if (name === key) return value as unknown
  return undefined
}

/** Group keys to sorted labels, keys in order. */
function sortedGroups(record: Record<string, Array<string>>) {
  return Object.fromEntries(
    Object.entries(record)
      .map(([key, labels]) => [key, labels.toSorted(byText)] as const)
      .toSorted(byKey)
  )
}

function countsOf(groups: Array<SessionGroup>) {
  return Object.fromEntries(
    groups.map((group) => [group.key, group.count] as const).toSorted(byKey)
  )
}

/** Asks for a scan and waits until `completed` reaches `count`. */
async function scanUntil(count: number): Promise<ScanSummary> {
  await ask("asking for a scan", backend.sessionScan())
  let status: ScanStatus | undefined
  const done = await pollUntil(async () => {
    status = await backend.sessionScanStatus()
    return status.completed >= count && !status.running && !status.pending
  }, SCAN_MS)
  if (!done || status === undefined)
    throw new Error(`timed out after ${seconds(SCAN_MS)} waiting for scan ${count}`)
  const last = status.last
  if (last === null) throw new Error("no scan summary")
  return last
}

function sourceOf(summary: ScanSummary, source: SessionSource) {
  const found = summary.sources.find((entry) => entry.source === source)
  if (found === undefined) throw new Error(`no ${source} in the scan summary`)
  return found
}

/** Compares a source's counts (top level and skipped) with what the manifest expects. */
function checkScan(
  summary: ScanSummary,
  source: SessionSource,
  expected: ScanExpectation
): boolean {
  const actual = sourceOf(summary, source)
  const skipped: SkipCounts = actual.skipped
  let ok = true
  for (const [key, value] of Object.entries(expected)) {
    const found = key in actual ? field(actual, key) : field(skipped, key)
    ok = same(`${source}.${key}`, found, value) && ok
  }
  return ok
}

/** Labels of the sessions in a group, sorted. */
function labelsIn(result: RepositorySessions, group: SessionGroup, byId: Map<string, string>) {
  return group.entries
    .map((entry) => {
      const session = result.sessions[entry.session]
      return session === undefined ? "?" : (byId.get(session.sessionId) ?? session.sessionId)
    })
    .toSorted(byText)
}

function checkGroups(
  name: string,
  result: RepositorySessions,
  counts: RepositorySessions,
  expected: Groups,
  byId: Map<string, string>
): boolean {
  const asRecord = (groups: Array<SessionGroup>) =>
    Object.fromEntries(
      groups.map((group) => [group.key, labelsIn(result, group, byId)] as const).toSorted(byKey)
    )
  let ok = same(`${name}.branches`, asRecord(result.branches), sortedGroups(expected.branches))
  ok =
    same(
      `${name}.goneBranches`,
      asRecord(result.goneBranches),
      sortedGroups(expected.goneBranches)
    ) && ok
  ok =
    same(
      `${name}.withoutBranch`,
      labelsIn(result, result.withoutBranch, byId),
      expected.withoutBranch.toSorted(byText)
    ) && ok
  ok = same(`${name}.locations`, asRecord(result.locations), sortedGroups(expected.locations)) && ok
  // The counts-only answer has the same numbers and nothing else.
  ok = same(`${name}.counts.branches`, countsOf(counts.branches), countsOf(result.branches)) && ok
  ok =
    same(`${name}.counts.locations`, countsOf(counts.locations), countsOf(result.locations)) && ok
  ok = same(`${name}.counts.total`, counts.total, result.total) && ok
  ok =
    same(
      `${name}.counts.empty`,
      counts.sessions.length +
        counts.branches.reduce((sum, group) => sum + group.entries.length, 0),
      0
    ) && ok
  return ok
}

function info(result: RepositorySessions, args: SessionsArgs, label: string) {
  const id = args.ids[label]
  return result.sessions.find((session) => session.sessionId === id)
}

async function repositoryIds(args: SessionsArgs) {
  const listed = await ask("the repository list", backend.repoList())
  const app = listed.find((repo) => repo.path === args.repos.app)
  const lib = listed.find((repo) => repo.path === args.repos.lib)
  if (app === undefined || lib === undefined)
    throw new Error("the sample repositories are not listed")
  return { app: app.id, lib: lib.id }
}

async function firstPhase(args: SessionsArgs, checks: Checks, report: Record<string, unknown>) {
  const byId = new Map(Object.entries(args.ids).map(([label, id]) => [id, label] as const))
  log("roots")
  // The defaults point at a real person's folders: only their shape is looked at, and
  // nothing is scanned before they are replaced.
  const defaults = await ask("the default roots", backend.sessionRoots())
  checks["roots: the defaults are used on a fresh database"] = same(
    "defaults.custom",
    defaults.custom,
    false
  )
  checks["roots: the defaults cover every source"] = same(
    "defaults.sources",
    [...new Set(defaults.roots.map((root) => root.source))].toSorted(byText),
    ["claudeCode", "claudeDesktop", "codex"]
  )
  const chosen = await ask("choosing the roots", backend.sessionRootsSet(args.roots))
  checks["roots: the chosen list is kept and its folders exist"] =
    same(
      "roots",
      chosen.roots.map((root) => [root.source, root.path, root.exists]),
      args.roots.map((root) => [root.source, root.path, true])
    ) && same("custom", chosen.custom, true)
  // Never scan unless the sample's own folders are the ones in use: the defaults are a real
  // person's records.
  if (!checks["roots: the chosen list is kept and its folders exist"])
    throw new Error("the sample's roots are not in use; not scanning")
  const refused = await backend.sessionRootsSet([{ source: "codex", path: "relative" }]).then(
    () => false,
    () => true
  )
  checks["roots: a relative path is refused"] = refused

  log("adding the repositories")
  await ask("adding app", backend.repoAdd(args.repos.app))
  await ask("adding lib", backend.repoAdd(args.repos.lib))
  const repos = await repositoryIds(args)

  // The page's own subscription (one per page: a second would replace it), listened to.
  const heard: Array<ScanStatus> = []
  onScanStatus((status) => heard.push(status))
  log("first scan")
  const summary = await scanUntil(1)
  report["firstScan"] = summary
  checks["scan: no error"] = same("scan.error", summary.error, null)
  for (const source of ["claudeCode", "claudeDesktop", "codex"] as const) {
    checks[`scan: ${source} counts`] = checkScan(summary, source, args.firstScan[source])
  }
  checks["scan: sessions in the index"] = same(
    "sessionsTotal",
    summary.sessionsTotal,
    args.firstScan.sessionsTotal
  )
  checks["scan: the subscription heard it run and finish"] =
    heard.some((status) => status.running) && heard.at(-1)?.running === false

  log("listing app's sessions")
  const list = await ask("the session list", backend.sessionList(repos.app))
  const counts = await ask("the session counts", backend.sessionCounts(repos.app))
  report["queryMs"] = { list: list.queryMs, counts: counts.queryMs, gitMs: counts.gitMs }
  checks["groups: app's branches, gone branches and locations"] = checkGroups(
    "first",
    list,
    counts,
    args.first,
    byId
  )
  for (const [label, expected] of Object.entries(args.details)) {
    const found = info(list, args, label)
    if (found === undefined) {
      checks[`details: ${label} is listed`] = false
      continue
    }
    const picked = Object.fromEntries(
      Object.keys(expected).map((key) => [key, field(found, key)] as const)
    )
    checks[`details: ${label}`] = same(`details.${label}`, picked, expected)
  }
  const libList = await ask("lib's sessions", backend.sessionList(repos.lib))
  checks["groups: the nested repository has its own"] = same(
    "lib",
    libList.sessions.map((session) => byId.get(session.sessionId) ?? "?").toSorted(byText),
    args.first.lib
  )

  log("binding by hand")
  const s1 = info(list, args, "S1")
  if (s1 === undefined) throw new Error("S1 is not listed")
  await ask("binding S1 to lib", backend.sessionBind(s1.key, repos.lib, "main"))
  const movedApp = await ask("app after binding", backend.sessionList(repos.app))
  const movedLib = await ask("lib after binding", backend.sessionList(repos.lib))
  const libMain = movedLib.branches.find((group) => group.key === "main")
  checks["binding: a bound session leaves app and joins lib's branch"] =
    info(movedApp, args, "S1") === undefined &&
    libMain !== undefined &&
    labelsIn(movedLib, libMain, byId).includes("S1") &&
    same("binding", info(movedLib, args, "S1")?.binding, {
      repositoryId: repos.lib,
      branch: "main",
    })
  await ask(
    "binding S1 to a branch that does not exist",
    backend.sessionBind(s1.key, repos.app, "feat/nowhere")
  )
  const nowhere = await ask("app after binding", backend.sessionList(repos.app))
  checks["binding: bound to a branch that does not exist, it is with the gone ones"] = same(
    "nowhere",
    labelsIn(
      nowhere,
      nowhere.goneBranches.find((group) => group.key === "feat/nowhere") ?? {
        key: "",
        count: 0,
        lastActiveAt: null,
        entries: [],
      },
      byId
    ),
    ["S1"]
  )
  await ask("unbinding", backend.sessionUnbind(s1.key))
  const back = await ask("app after unbinding", backend.sessionList(repos.app))
  const backCounts = await ask("app counts after unbinding", backend.sessionCounts(repos.app))
  checks["binding: undone, it is placed automatically again"] = checkGroups(
    "unbound",
    back,
    backCounts,
    args.first,
    byId
  )
  const badBind = await backend.sessionBind(s1.key, repos.app, "  ").then(
    () => false,
    () => true
  )
  checks["binding: an empty branch is refused"] = badBind

  log("scanning again with nothing changed")
  const again = await scanUntil(2)
  report["secondScan"] = again
  checks["rescan: nothing is read again"] = again.sources.every(
    (source) =>
      same(`rescan.${source.source}.bytesRead`, source.bytesRead, 0) && source.filesRead === 0
  )
}

async function secondPhase(args: SessionsArgs, checks: Checks, report: Record<string, unknown>) {
  const byId = new Map(Object.entries(args.ids).map(([label, id]) => [id, label] as const))
  log("roots kept")
  const roots = await ask("the roots", backend.sessionRoots())
  checks["roots: the chosen list was kept"] =
    same(
      "roots",
      roots.roots.map((root) => root.path),
      args.roots.map((root) => root.path)
    ) && roots.custom
  if (!checks["roots: the chosen list was kept"])
    throw new Error("the sample's roots are not in use; not scanning")
  const repos = await repositoryIds(args)
  log("scan after the changes")
  const summary = await scanUntil(1)
  report["scan"] = summary
  checks["scan: no error"] = same("scan.error", summary.error, null)
  checks["scan: Claude Code reads only what was appended and added"] = checkScan(
    summary,
    "claudeCode",
    {
      filesRead: 2,
      filesGone: 1,
      bytesRead: args.expectedClaudeBytes ?? -1,
      bytesVerified: 64,
      partialLines: 0,
    }
  )
  checks["scan: Desktop sees the deletion"] = checkScan(summary, "claudeDesktop", {
    filesRead: 1,
    filesGone: 1,
    unknownDeletions: 0,
  })
  checks["scan: Codex finds the compressed rollout"] = checkScan(summary, "codex", {
    filesRead: 1,
    filesGone: 1,
  })
  checks["scan: nothing is forgotten"] = same(
    "sessionsTotal",
    summary.sessionsTotal,
    args.second.sessionsTotal
  )

  log("listing app's sessions")
  const list = await ask("the session list", backend.sessionList(repos.app))
  const counts = await ask("the session counts", backend.sessionCounts(repos.app))
  checks["groups: follow the removed worktree, the renamed branch and the new session"] =
    checkGroups("second", list, counts, args.second, byId)
  const flags = (label: string) => {
    const found = info(list, args, label)
    return found === undefined
      ? null
      : { recordMissing: found.recordMissing, deletedInApp: found.deletedInApp }
  }
  checks["details: a deleted transcript's session stays, marked"] = same("S11", flags("S11"), {
    recordMissing: true,
    deletedInApp: false,
  })
  checks["details: a session deleted in Desktop is marked, its transcript still there"] = same(
    "S1",
    flags("S1"),
    {
      recordMissing: false,
      deletedInApp: true,
    }
  )
  checks["details: a compressed rollout is still there"] = same("C1", flags("C1"), {
    recordMissing: false,
    deletedInApp: false,
  })
  const s8 = info(list, args, "S8")
  checks["details: the removed worktree's session keeps its directory"] =
    s8 !== undefined && same("S8.directoryExists", s8.directoryExists, false)
}

/** The `sessions` self-test; see bench/sessions-selftest.mjs. No animation frames needed. */
export async function runSessionsCheck(args: SessionsArgs): Promise<Record<string, unknown>> {
  const checks: Checks = {}
  const report: Record<string, unknown> = { check: "sessions", phase: args.phase, checks }
  try {
    const work =
      args.phase === "first" ? firstPhase(args, checks, report) : secondPhase(args, checks, report)
    await within(`the ${args.phase} phase (at ${step})`, work, PHASE_MS)
  } catch (error) {
    report["error"] = `${String(error)} (at ${step})`
  }
  report["mismatches"] = mismatches
  const failed = Object.entries(checks)
    .filter(([, ok]) => !ok)
    .map(([name]) => name)
  if (failed.length > 0 && report["error"] === undefined)
    report["error"] = `failed: ${failed.join("; ")}`
  return report
}
