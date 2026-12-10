import type { QueryClient } from "@tanstack/react-query"
import type { AnyRouter } from "@tanstack/react-router"

import { judgeRun, trackedChecks } from "@/bench/frames"
import { checkPathLabel } from "@/bench/paths-check"
import { pollUntil, sleep, within } from "@/bench/wait"
import { liveStats } from "@/features/live/refresh"
import { HERE, localRepo } from "@/features/machines/where"
import { queryKeys } from "@/features/repos/query"
import { backend } from "@/lib/backend"
import type { ToolsReport } from "@/lib/bindings/ToolsReport"

/**
 * The launches that remember PATH, all on one database and with a fake login shell that
 * takes `slowShell.delayMs` to answer (see bench/tools-selftest.mjs):
 *
 * - `remember`: nothing remembered yet, so the first git call waits for the shell (PATH A).
 * - `remembered`: starts with PATH A without waiting; the shell then answers PATH B, which
 *   replaces it and has the page read everything again, once.
 * - `confirmed`: starts with PATH B; the shell answers B again: nothing is read again.
 * - `remembered-without-git`: B's git was deleted, so the app waits for the shell (PATH C)
 *   instead of saying that git is missing.
 * - `remembered-shell-fails`: the shell does not answer; PATH C stays in use, and Settings
 *   says it is remembered and why the shell could not be asked.
 */
type RememberPhase =
  | "remember"
  | "remembered"
  | "confirmed"
  | "remembered-without-git"
  | "remembered-shell-fails"

/** What bench/tools-selftest.mjs passes; see that file. */
export type ToolsArgs = {
  /**
   * `resolve`: started with a bare environment; PATH must come from the login shell, and a
   * git path chosen by hand is checked and used. `missing`: the chosen git was deleted
   * between launches; the app must say so once and lead to Settings. `fallback`: the shell
   * does not answer and nothing is remembered; PATH is the fallback, and Settings says so.
   * The rest: see `RememberPhase`.
   */
  phase: "resolve" | "missing" | "fallback" | RememberPhase
  /** A sample repository. */
  repo: string
  /** The git on the login shell's PATH, as the runner found it. */
  expectedGit: string
  /** A script that runs git and logs each call; chosen by hand in `resolve`. */
  wrapper: string
  /** A file that is not executable. */
  notExecutable: string
  /** A fake gh under the temporary folder (bench/fake-gh.mjs), chosen in `resolve`. */
  fakeGh: { path: string; version: string }
  /** The remember phases: the git wrapper on each PATH the fake shell gives. */
  slowShell?: { delayMs: number; gitA: string; gitB: string; gitC: string }
}

type Checks = Record<string, boolean>
type Report = Record<string, unknown>

const PHASE_MS = 120_000
const CALL_MS = 20_000
const UI_MS = 10_000

let step = "starting"
function log(next: string) {
  step = next
  void backend.selftestLog(`tools +${(performance.now() / 1000).toFixed(1)}s: ${next}`)
}

const one = (selector: string) => document.querySelector<HTMLElement>(selector)
const ask = <T>(what: string, promise: Promise<T>) => within(what, promise, CALL_MS)
const shown = (what: string, condition: () => boolean) =>
  within(what, pollUntil(condition, UI_MS), UI_MS + 5000)

/** The report without PATH's folders, which must not end up in any output. */
function summary(report: ToolsReport) {
  return {
    pathSource: report.pathSource,
    pathEntries: report.pathEntries.length,
    git: report.git,
    gh: report.gh,
  }
}

/** Types into an input so that React sees it (see branches-check.ts), then submits its form. */
async function typeAndSubmit(input: HTMLInputElement, value: string) {
  input.focus()
  input.select()
  document.execCommand("insertText", false, value)
  if (input.value !== value) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  }
  // Lets React render the typed text before the form reads it.
  await sleep(50)
  input.form?.requestSubmit()
}

const gitRow = () => one('[data-tool="git"]')
const gitError = () => one('[data-tool-error="git"]')?.textContent ?? ""

/** Chooses `path` for git in Settings and waits for the outcome: an error, or it in use. */
async function chooseGit(path: string): Promise<{ error: string; manual: string }> {
  // "Choose by hand" is folded away while git works, as a person finds it.
  const choose = one('[data-tool-choose="git"]')
  if (choose instanceof HTMLDetailsElement) choose.open = true
  await sleep(50)
  const input = one('[data-tool-input="git"]')
  if (!(input instanceof HTMLInputElement)) throw new Error("Settings has no input for git")
  const before = gitError()
  await typeAndSubmit(input, path)
  await shown(
    `choosing ${path} to finish`,
    () => (gitError() !== "" && gitError() !== before) || gitRow()?.dataset["toolManual"] === path
  )
  await sleep(100)
  return { error: gitError(), manual: gitRow()?.dataset["toolManual"] ?? "" }
}

async function registered(repo: string) {
  const added = await ask("adding the sample", backend.repoAdd(repo))
  return added.repository
}

async function resolvePhase(
  router: AnyRouter,
  queryClient: QueryClient,
  args: ToolsArgs,
  checks: Checks,
  report: Report
) {
  log("the environment")
  const tools = await ask("the environment", backend.toolsInfo())
  report["tools"] = summary(tools)
  checks["pathFromTheLoginShell"] = tools.pathSource.kind === "loginShell"
  checks["gitIsTheLoginShellsGit"] = tools.git.path === args.expectedGit
  checks["gitReportsAVersion"] = (tools.git.version ?? "") !== "" && tools.git.problem === null
  // A self-test runs offline: a gh outside the temporary folder is refused even for its
  // version (gitool_core::guard), so it shows as not found or as refused, never as usable.
  checks["ghNotFoundOrRefusedOffline"] =
    (tools.gh.path === null && tools.gh.problem === "not found") ||
    (tools.gh.problem ?? "").includes("offline mode")

  log("reading a repository")
  const repository = await registered(args.repo)
  const overview = await ask("the overview", backend.repoOverview(repository.id))
  report["overview"] = {
    locations: overview.locations.length,
    branches: overview.branches.length,
    gitMs: overview.gitMs,
  }
  checks["overviewReads"] = overview.branches.length > 0 && overview.locations.length > 0

  log("choosing gh")
  // The gh on PATH is refused offline; a gh under the temporary folder works.
  const withGh = await ask("choosing the fake gh", backend.toolPathSet("gh", args.fakeGh.path))
  checks["ghWorks"] =
    withGh.gh.path === args.fakeGh.path &&
    withGh.gh.version === args.fakeGh.version &&
    withGh.gh.problem === null
  // Chosen behind the page's back (Settings' own field updates this itself): the tools are
  // kept until something changes them, so they are put in as the backend answered.
  queryClient.setQueryData(queryKeys.tools(HERE), withGh)

  log("the settings page")
  await within("the navigation to /settings", router.navigate({ to: "/settings" }), UI_MS)
  await shown("Settings to show git", () => gitRow()?.dataset["toolVersion"] !== undefined)
  checks["settingsShowsTheLoginShell"] = one('[data-path-source="loginShell"]') !== null
  checks["settingsShowsGit"] =
    gitRow()?.dataset["toolPath"] === args.expectedGit &&
    gitRow()?.dataset["toolVersion"] === tools.git.version
  // The page may still show what it read before gh was chosen: wait for the new answer.
  checks["settingsShowsGh"] = await pollUntil(
    () =>
      one('[data-tool="gh"] [data-tool-state="ok"]') !== null &&
      one('[data-tool="gh"]')?.dataset["toolVersion"] === args.fakeGh.version,
    UI_MS
  )
  // git's path shown short (with the folders above it), whole on hover, copied on click.
  const gitPath = await checkPathLabel(
    one(`[data-tool="git"] [data-tool-state="ok"] [data-path-label]`),
    args.expectedGit,
    [args.expectedGit]
  )
  report["gitPath"] = gitPath.report
  checks["settingsShowsNoWholePath"] = gitPath.noWholePathOnThePage
  checks["gitPathHoverShowsItWhole"] = gitPath.hoverShowsTheWholePath
  checks["gitPathClickCopiesItWhole"] = gitPath.clickCopiesTheWholePath
  checks["gitPathTooltipShowsItUncut"] = gitPath.tooltipShowsItUncut
  checks["gitPathLabelDoesNotMove"] = gitPath.nothingMovesOnHoverOrCopy

  log("choosing git by hand")
  const missing = await chooseGit("/nonexistent/gitool/git")
  const notExecutable = await chooseGit(args.notExecutable)
  const wrapper = await chooseGit(args.wrapper)
  report["choosing"] = { missing, notExecutable, wrapper }
  checks["refusesAMissingFile"] = /no file/.test(missing.error) && missing.manual === ""
  checks["refusesAFileThatIsNotExecutable"] = /not executable/.test(notExecutable.error)
  checks["acceptsAWorkingGit"] =
    wrapper.manual === args.wrapper &&
    gitRow()?.dataset["toolVersion"] === tools.git.version &&
    gitRow()?.dataset["toolProblem"] === ""
  const after = await ask(
    "the overview through the chosen git",
    backend.repoOverview(repository.id)
  )
  checks["readsThroughTheChosenGit"] = after.branches.length === overview.branches.length
}

async function missingPhase(router: AnyRouter, args: ToolsArgs, checks: Checks, report: Report) {
  log("the chosen git is gone")
  const tools = await ask("the environment", backend.toolsInfo())
  report["tools"] = summary(tools)
  checks["saysTheChosenGitIsGone"] =
    tools.git.manualPath === args.wrapper &&
    tools.git.path === null &&
    /no file/.test(tools.git.problem ?? "")
  const repository = (await ask("the repository list", backend.repoList())).find(
    (candidate) => candidate.path === args.repo
  )
  if (repository === undefined) throw new Error("the first launch did not register the sample")
  const refused = await ask(
    "an overview without git",
    backend.repoOverview(repository.id).then(
      () => "",
      (error: unknown) => String(error)
    )
  )
  report["overviewWithoutGit"] = refused
  checks["gitCallsSayWhy"] = /chosen in Settings/.test(refused)

  log("the repository page without git")
  await within(
    "the navigation to the repository",
    router.navigate({ to: "/repos/$repoId", params: { repoId: String(repository.id) } }),
    UI_MS
  )
  await shown("the git-missing notice", () => one('[data-state="git-missing"]') !== null)
  const notice = one('[data-state="git-missing"]')?.textContent ?? ""
  report["notice"] = notice
  // It names the chosen git short, the whole path in its label.
  checks["onePageExplainsIt"] =
    one(`[data-state="git-missing"] [data-path-label="${CSS.escape(args.wrapper)}"]`) !== null &&
    !notice.includes(args.wrapper) &&
    one('[data-state="error"]') === null &&
    one("[data-branch-row]") === null
  const link = one('[data-action="open-settings"]')
  checks["noticeLinksToSettings"] = link !== null
  link?.click()
  await shown("Settings to open", () => one('[data-page="settings"]') !== null)
  await shown("Settings to show git", () => gitRow() !== null)
  checks["settingsShowsTheProblem"] = /no file/.test(gitRow()?.dataset["toolProblem"] ?? "")

  log("back to git on PATH")
  one('[data-action="tool-use-automatic"]')?.click()
  await shown("git to be found on PATH again", () => gitRow()?.dataset["toolManual"] === "")
  checks["findOnPathRestoresGit"] =
    gitRow()?.dataset["toolPath"] === args.expectedGit && gitRow()?.dataset["toolProblem"] === ""
  await within(
    "the navigation to the repository",
    router.navigate({ to: "/repos/$repoId", params: { repoId: String(repository.id) } }),
    UI_MS
  )
  checks["repositoryPageWorksAgain"] = await pollUntil(
    () => one("[data-branch-row]") !== null && one('[data-state="git-missing"]') === null,
    UI_MS
  )
}

/**
 * Opens the repository's page (registering the sample first if this database does not have
 * it) and waits for its branch list. Returns when the list showed, as epoch milliseconds for
 * the runner, and whether the git-missing notice ever showed on the way.
 */
async function openRepository(router: AnyRouter, repo: string) {
  const listed = (await ask("the repository list", backend.repoList())).find(
    (candidate) => candidate.path === repo
  )
  const repository = listed ?? (await registered(repo))
  await within(
    "the navigation to the repository",
    router.navigate({ to: "/repos/$repoId", params: { repoId: String(repository.id) } }),
    UI_MS
  )
  let noticeSeen = false
  const listShown = await pollUntil(
    () => {
      if (one('[data-state="git-missing"]') !== null) noticeSeen = true
      return one("[data-branch-row]") !== null
    },
    CALL_MS,
    20
  )
  return { id: repository.id, seenAt: Date.now(), shown: listShown, noticeSeen }
}

/** Waits until the backend says where PATH came from is no longer the remembered one being asked again. */
async function answered(what: string, ms: number) {
  let tools: ToolsReport | undefined
  const done = await pollUntil(async () => {
    tools = await backend.toolsInfo()
    return !(tools.pathSource.kind === "remembered" && tools.pathSource.reason === null)
  }, ms)
  if (!done || tools === undefined) throw new Error(`timed out waiting for ${what}`)
  return tools
}

const settingsSource = () => one("[data-path-source]")

async function rememberPhase(
  router: AnyRouter,
  queryClient: QueryClient,
  args: ToolsArgs,
  checks: Checks,
  report: Report
) {
  const slow = args.slowShell
  if (slow === undefined) throw new Error(`the ${args.phase} phase needs slowShell`)
  const shellMs = slow.delayMs + 5000

  log("the repository page")
  const opened = await openRepository(router, args.repo)
  report["overviewSeenAt"] = opened.seenAt
  report["gitMissingNoticeSeen"] = opened.noticeSeen
  checks["overviewShows"] = opened.shown
  const atOverview = await ask("the environment", backend.toolsInfo())
  report["atOverview"] = summary(atOverview)
  const source = atOverview.pathSource

  if (args.phase === "remember") {
    // Nothing remembered: the overview could only come after the shell's answer.
    checks["firstLaunchUsesTheShellsAnswer"] =
      source.kind === "loginShell" && atOverview.git.path === slow.gitA
  } else if (args.phase === "remembered") {
    checks["startsWithTheRememberedPath"] =
      source.kind === "remembered" && source.reason === null && atOverview.git.path === slow.gitA
    log("Settings while the shell is asked")
    await within("the navigation to /settings", router.navigate({ to: "/settings" }), UI_MS)
    await shown("Settings to say where PATH came from", () => settingsSource() !== null)
    report["settingsWhileAsking"] = {
      source: settingsSource()?.dataset["pathSource"],
      asking: settingsSource()?.dataset["pathAsking"],
    }
    checks["settingsSaysRememberedWhileAsking"] =
      settingsSource()?.dataset["pathSource"] === "remembered" &&
      settingsSource()?.dataset["pathAsking"] === "true"
    log("the shell's answer")
    const took = await pollUntil(
      () =>
        settingsSource()?.dataset["pathSource"] === "loginShell" &&
        gitRow()?.dataset["toolPath"] === slow.gitB,
      shellMs
    )
    checks["theShellsNewPathTakesOver"] = took
    const tookAt = Date.now()
    log("the repository page with the new PATH")
    const again = await openRepository(router, args.repo)
    // Read again after the answer, not only shown from what was read before it.
    const reread = await pollUntil(() => {
      const state = queryClient.getQueryState(queryKeys.overview(localRepo(again.id)))
      return state !== undefined && state.dataUpdatedAt > tookAt && state.fetchStatus === "idle"
    }, CALL_MS)
    await sleep(500)
    report["environmentRefreshes"] = liveStats.environments
    checks["everythingIsReadAgainOnce"] = liveStats.environments === 1
    checks["readsWithTheNewPath"] = again.shown && reread
  } else if (args.phase === "confirmed") {
    checks["startsWithTheRememberedPath"] =
      source.kind === "remembered" && source.reason === null && atOverview.git.path === slow.gitB
    log("the shell's answer, the same PATH")
    const after = await answered("the shell's answer", shellMs)
    report["afterAnswer"] = summary(after)
    await sleep(1500)
    report["environmentRefreshes"] = liveStats.environments
    checks["theSameAnswerOnlyConfirms"] =
      after.pathSource.kind === "loginShell" && after.git.path === slow.gitB
    checks["nothingIsReadAgain"] = liveStats.environments === 0
  } else if (args.phase === "remembered-without-git") {
    checks["noGitMissingNoticeWhileWaiting"] = !opened.noticeSeen
    checks["usesTheShellsAnswer"] =
      source.kind === "loginShell" && atOverview.git.path === slow.gitC
  } else {
    log("the shell does not answer")
    const after = await answered("the shell's failure", shellMs)
    report["afterAnswer"] = summary(after)
    checks["keepsTheRememberedPath"] =
      after.pathSource.kind === "remembered" &&
      after.pathSource.reason !== null &&
      after.git.path === slow.gitC
    await within("the navigation to /settings", router.navigate({ to: "/settings" }), UI_MS)
    await shown("Settings to say where PATH came from", () => settingsSource() !== null)
    checks["settingsSaysRememberedAndWhy"] =
      settingsSource()?.dataset["pathSource"] === "remembered" &&
      settingsSource()?.dataset["pathAsking"] === "false"
    report["environmentRefreshes"] = liveStats.environments
    checks["nothingIsReadAgain"] = liveStats.environments === 0
  }
}

async function fallbackPhase(router: AnyRouter, checks: Checks, report: Report) {
  log("the fallback")
  const tools = await ask("the environment", backend.toolsInfo())
  report["tools"] = summary(tools)
  checks["usesTheFallback"] =
    tools.pathSource.kind === "fallback" &&
    tools.pathSource.shell === "/usr/bin/false" &&
    tools.pathSource.reason !== ""
  checks["fallbackStillFindsGit"] = tools.git.path !== null && tools.git.problem === null
  await within("the navigation to /settings", router.navigate({ to: "/settings" }), UI_MS)
  await shown("Settings to show the fallback", () => one("[data-path-source]") !== null)
  checks["settingsSaysItIsTheFallback"] = one('[data-path-source="fallback"]') !== null
}

/**
 * The PATH self-test: run three times by bench/tools-selftest.mjs, each launch started with
 * a bare environment as Finder gives it. Reports every check by name, never PATH's folders.
 */
export async function runToolsCheck(
  router: AnyRouter,
  queryClient: QueryClient,
  args: ToolsArgs
): Promise<Report> {
  const { checks, decidedAt } = trackedChecks()
  const report: Report = { check: "tools", phase: args.phase, checks }
  step = "starting"
  const run = async () => {
    // Settings lists the folders scanned for agent sessions and asks whether each is there;
    // the defaults are this person's own, so point it at none before Settings is opened.
    await backend.sessionRootsSet([])
    return args.phase === "resolve"
      ? resolvePhase(router, queryClient, args, checks, report)
      : args.phase === "missing"
        ? missingPhase(router, args, checks, report)
        : args.phase === "fallback"
          ? fallbackPhase(router, checks, report)
          : rememberPhase(router, queryClient, args, checks, report)
  }
  await judgeRun({
    report,
    checks,
    decidedAt,
    step: () => step,
    run,
    what: `the ${args.phase} phase to finish`,
    limitMs: PHASE_MS,
  })
  return report
}
