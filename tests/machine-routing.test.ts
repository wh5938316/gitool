import { readFileSync, readdirSync } from "node:fs"
import { join, resolve } from "node:path"

import { describe, expect, it } from "vitest"

// Everything of a repository is reached through a ref that says its machine
// (src/features/machines/where.ts); the types make forgetting the machine fail to compile. Read
// as text, whole-line and block comments left out, this is a second check on the ways the types
// do not cover:
//
// - what reads or changes something a machine has goes through `features/machines/dispatch.ts`,
//   which picks this Mac's command or another machine's request by the ref: no other file of
//   the page calls those commands, nor the requests to another machine;
// - only `features/machines/events.ts` subscribes to the other machines' events (the backend
//   keeps one subscription: a second would replace the first);
// - what is only this Mac's (the watcher's and the scans' subscriptions, cancelling a run, the
//   terminals, the tools' paths, the folder picker, the clipboard, updating) is called only where
//   it is now; a command in neither list is a question to answer before it is used;
// - the links to a repository's pages are made only in `features/machines/routes.ts` (and the
//   route files and the tree generated from them), which refuse another machine's repository
//   until its pages exist;
// - `features/machines/answers.ts` names, for each request the page may make, the type the
//   protocol's list (`asks!` in remote/requests.rs) says it answers.
//
// The self-tests (src/bench, src/selftest.ts) drive this Mac's app as a person would and are
// left out.

const root = resolve(import.meta.dirname, "..")
const read = (path: string) => readFileSync(resolve(root, path), "utf8")

const DISPATCH = "src/features/machines/dispatch.ts"
const EVENTS = "src/features/machines/events.ts"
const ROUTES = "src/features/machines/routes.ts"

/** The commands of something a machine has: called by `dispatch.ts` only. */
const DISPATCH_ONLY = new Set([
  "repoList",
  "repoArchivedList",
  "repoAdd",
  "repoArchive",
  "repoRestore",
  "repoDelete",
  "repoOverview",
  "repoLastFetched",
  "branchNotes",
  "branchNoteSet",
  "pullRequestsRefresh",
  "pullRequestOpen",
  "commitAvatars",
  "commitPage",
  "commitListKey",
  "commitDetails",
  "locationStatus",
  "stagingUncommitted",
  "stagingStagedLines",
  "diffChangedFiles",
  "diffFingerprint",
  "diffPatch",
  "diffPatchStream",
  "watchStatus",
  "toolsInfo",
  "sessionScan",
  "sessionScanStatus",
  "sessionCounts",
  "sessionList",
  "sessionBind",
  "sessionUnbind",
  "sessionRoots",
  "sessionRootsSet",
  "sessionOpen",
  "sessionOpenFolder",
  "operationPreview",
  "operationPreviews",
  "operationRun",
  "operationRunNow",
  "machineAsk",
  "machinePatch",
  "machinePatchStream",
])

/** This Mac's own, and the one file each may be called in. */
const LOCAL_ONLY: Record<string, ReadonlyArray<string>> = {
  machineSubscribe: [EVENTS],
  // The list of machines is this Mac's, kept in one place with each machine's state.
  machineList: ["src/features/machines/list.ts"],
  machineAdd: ["src/features/machines/list.ts"],
  machineEdit: ["src/features/machines/list.ts"],
  machineRemove: ["src/features/machines/list.ts"],
  machineRetry: ["src/features/machines/list.ts"],
  watchSubscribe: ["src/features/live/refresh.ts"],
  sessionScanSubscribe: ["src/features/sessions/scan-status.ts"],
  operationCancel: ["src/features/operations/runner.ts"],
  terminalInfo: ["src/features/sessions/queries.ts"],
  terminalSet: ["src/features/sessions/queries.ts"],
  toolPathSet: ["src/features/settings/queries.ts"],
  pickFolder: ["src/features/repos/folder-picker.ts", "src/features/sessions/SessionSettings.tsx"],
  clipboardWrite: ["src/features/paths/clipboard.ts"],
  updateInfo: ["src/features/update/store.ts"],
  updateSubscribe: ["src/features/update/store.ts"],
  updateCheck: ["src/features/update/store.ts"],
  updateDownload: ["src/features/update/store.ts"],
  updateRestart: ["src/features/update/store.ts"],
  updateAutoSet: ["src/features/update/store.ts"],
  updateOpenReleasePage: ["src/features/update/store.ts"],
  // The benchmark's page reports for itself.
  selftestLog: ["src/routes/bench.diff.tsx"],
  selftestReport: ["src/routes/bench.diff.tsx"],
}

/** The page's code, comments left out. */
function code(source: string): string {
  return source
    .replaceAll(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n")
}

/** The page's files the checks read: not the self-tests, the tests or the generated types. */
function pageFiles(): Array<string> {
  return readdirSync(resolve(root, "src"), { recursive: true, encoding: "utf8" })
    .map((path) => join("src", path))
    .filter((path) => /\.tsx?$/.test(path))
    .filter((path) => !/\.test\.tsx?$/.test(path))
    .filter((path) => !path.startsWith("src/bench/") && path !== "src/selftest.ts")
    .filter((path) => !path.startsWith("src/lib/bindings/") && path !== "src/lib/backend.ts")
}

/** What in the files given (path to text) calls a command where it may not be called. */
function misplacedCalls(files: Record<string, string>): Array<string> {
  const found: Array<string> = []
  for (const [path, source] of Object.entries(files)) {
    for (const match of code(source).matchAll(/\bbackend\s*\.\s*([a-z]\w*)/g)) {
      const name = match[1] ?? ""
      const allowed = DISPATCH_ONLY.has(name) ? [DISPATCH] : LOCAL_ONLY[name]
      if (allowed === undefined) found.push(`${path}: ${name} is in neither list`)
      else if (!allowed.includes(path)) found.push(`${path}: ${name}`)
    }
  }
  return found
}

/** What in the files given names a repository's route outside the two places that may. */
function misplacedRoutes(files: Record<string, string>): Array<string> {
  return Object.entries(files)
    .filter(([path]) => path !== ROUTES && !path.startsWith("src/routes/"))
    .filter(([path]) => path !== "src/routeTree.gen.ts")
    .flatMap(([path, source]) =>
      [
        ...code(source).matchAll(/["'`](?:\/machines\/\$machineId)?\/repos\/\$repoId[^"'`]*["'`]/g),
      ].map((match) => `${path}: ${match[0]}`)
    )
}

const theFiles = () => Object.fromEntries(pageFiles().map((path) => [path, read(path)]))

describe("the page's way to a machine", () => {
  it("has files to read", () => {
    const files = pageFiles()
    expect(files).toContain(DISPATCH)
    expect(files).toContain(EVENTS)
    expect(files.some((path) => path.startsWith("src/bench/"))).toBe(false)
  })

  it("calls each command where its list says", () => {
    expect(misplacedCalls(theFiles())).toEqual([])
  })

  it("calls every command of a machine's things in the dispatch, and nothing of this Mac's there", () => {
    const calls = new Set(
      [...code(read(DISPATCH)).matchAll(/\bbackend\s*\.\s*([a-z]\w*)/g)].map(
        (match) => match[1] ?? ""
      )
    )
    expect([...calls].toSorted()).toEqual([...DISPATCH_ONLY].toSorted())
  })

  it("links to a repository's pages only through routes.ts", () => {
    expect(misplacedRoutes(theFiles())).toEqual([])
  })

  // The checks themselves: the ways things were before there were other machines fail.
  it("catches the ways back", () => {
    expect(
      misplacedCalls({
        "src/features/repos/queries.ts": "queryFn: () => backend.repoOverview(id)",
      })
    ).toEqual(["src/features/repos/queries.ts: repoOverview"])
    expect(
      misplacedCalls({
        "src/features/staging/controller.ts":
          "await backend\n  .operationRunNow(this.repositoryId, this.folder, operation)",
      })
    ).toEqual(["src/features/staging/controller.ts: operationRunNow"])
    expect(
      misplacedCalls({ "src/features/live/refresh.ts": "backend.machineSubscribe(follow)" })
    ).toEqual(["src/features/live/refresh.ts: machineSubscribe"])
    expect(misplacedCalls({ "src/features/x.ts": "backend.operationCancel(run)" })).toEqual([
      "src/features/x.ts: operationCancel",
    ])
    expect(misplacedCalls({ "src/features/x.ts": "backend.somethingNew()" })).toEqual([
      "src/features/x.ts: somethingNew is in neither list",
    ])
    expect(
      misplacedRoutes({
        "src/features/branches/BranchList.tsx":
          '<Link to="/repos/$repoId/branch" params={{ repoId: String(repository.id) }} />',
        "src/features/repos/Sidebar.tsx":
          'void navigate({ to: "/repos/$repoId", params: { repoId: String(repository.id) } })',
        "src/features/machines/MachineHome.tsx":
          '<Link to="/machines/$machineId/repos/$repoId" params={{ machineId, repoId }} />',
      })
    ).toEqual([
      'src/features/branches/BranchList.tsx: "/repos/$repoId/branch"',
      'src/features/repos/Sidebar.tsx: "/repos/$repoId"',
      'src/features/machines/MachineHome.tsx: "/machines/$machineId/repos/$repoId"',
    ])
    expect(misplacedCalls({ "src/features/machines/x.ts": "backend.machineRetry(id)" })).toEqual([
      "src/features/machines/x.ts: machineRetry",
    ])
  })

  it("lets through what may be", () => {
    expect(
      misplacedCalls({ [DISPATCH]: "backend.repoList()", [EVENTS]: "backend.machineSubscribe(f)" })
    ).toEqual([])
    expect(
      misplacedCalls({ "src/features/x.ts": "// backend.repoList()\n/** backend.repoOverview */" })
    ).toEqual([])
    expect(misplacedRoutes({ [ROUTES]: 'linkOptions({ to: "/repos/$repoId" })' })).toEqual([])
    expect(
      misplacedRoutes({
        "src/routes/_app/repos/$repoId/index.tsx": 'createFileRoute("/_app/repos/$repoId/")',
      })
    ).toEqual([])
  })
})

/** A type of the protocol's list as the page names it. */
function pageType(rust: string): string {
  const type = rust.trim()
  const vec = /^Vec<(.+)>$/.exec(type)
  if (vec !== null) return `Array<${pageType(vec[1] ?? "")}>`
  const option = /^Option<(.+)>$/.exec(type)
  if (option !== null) return `${pageType(option[1] ?? "")} | null`
  if (type === "()") return "null"
  if (type === "String") return "string"
  if (/^[iu](8|16|32|64)$/.test(type)) return "number"
  return type.split("::").at(-1) ?? type
}

/** What the page may not ask another machine (as `machine-asks.test.ts` has it). */
const NOT_FOR_THE_PAGE = new Set(["ping", "focused", "subscribe", "shutdown", "stagedLines"])

/** Each request the page may make, with what it answers as the page would name it. */
function protocolAnswers(requests: string): Record<string, string> {
  const list = requests.slice(requests.indexOf("asks! {"))
  const answers: Record<string, string> = {}
  for (const match of list.matchAll(
    /=\s*"([A-Za-z]+)",\s*since\s+\d+,\s*(json|bytes|stream|subscribe)\s*\{[^}]*\}\s*->\s*([^;]+);/g
  )) {
    const [, kind = "", way = "", answer = ""] = match
    if (NOT_FOR_THE_PAGE.has(kind)) continue
    // A request answered in raw bytes gives the page the bytes.
    answers[kind] = way === "bytes" ? "ArrayBuffer" : pageType(answer.replaceAll(/\s+/g, ""))
  }
  return answers
}

/** The answers `answers.ts` names, in its two lists. */
function namedAnswers(source: string): Record<string, string> {
  const answers: Record<string, string> = {}
  for (const name of ["Answers", "PatchAnswers"]) {
    const start = source.indexOf(`export type ${name} = {`)
    const body = source.slice(start, source.indexOf("\n}", start))
    for (const match of body.matchAll(/^ {2}(\w+): (.+)$/gm))
      answers[match[1] ?? ""] = (match[2] ?? "").trim()
  }
  return answers
}

const REQUESTS = "crates/gitool-core/src/remote/requests.rs"
const ANSWERS = "src/features/machines/answers.ts"

describe("what another machine answers", () => {
  it("is named in answers.ts as the protocol's list has it, request by request", () => {
    const protocol = protocolAnswers(read(REQUESTS))
    expect(Object.keys(protocol)).toHaveLength(32)
    expect(namedAnswers(read(ANSWERS))).toEqual(protocol)
  })

  // The check itself: one answer changed on either side is found.
  it("finds one answer changed", () => {
    const requests = read(REQUESTS)
    const changed = requests.replace(
      'LastFetched = "lastFetched", since 1, json { repository: i64 } -> Option<i64>;',
      'LastFetched = "lastFetched", since 1, json { repository: i64 } -> i64;'
    )
    expect(changed).not.toBe(requests)
    expect(protocolAnswers(changed)["lastFetched"]).toBe("number")
    expect(namedAnswers(read(ANSWERS))).not.toEqual(protocolAnswers(changed))
    const answers = read(ANSWERS).replace(
      "  overview: RepositoryOverview\n",
      "  overview: Repository\n"
    )
    expect(namedAnswers(answers)["overview"]).toBe("Repository")
    expect(namedAnswers(answers)).not.toEqual(protocolAnswers(requests))
  })

  it("reads the protocol's types as the page names them", () => {
    expect(pageType("Vec<crate::repository::Repository>")).toBe("Array<Repository>")
    expect(pageType("Option<crate::store::BranchNote>")).toBe("BranchNote | null")
    expect(pageType("Option<i64>")).toBe("number | null")
    expect(pageType("()")).toBe("null")
    expect(pageType("String")).toBe("string")
  })
})
