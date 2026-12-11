import type { QueryClient } from "@tanstack/react-query"
import type { AnyRouter } from "@tanstack/react-router"

import { judgeRun, trackedChecks } from "@/bench/frames"
import { type CommitCalls, watchCommitReads } from "@/bench/hold-still"
import { inkLeftInContent, leftInContent } from "@/bench/measure"
import { hover, key, leave, press, rightClick } from "@/bench/pointer"
import {
  everyPressHappened,
  fromLeft,
  fromRight,
  holdsFor,
  intoView,
  middleOf,
  named,
  onTheRowWithin,
  pressAt,
  pressSpots,
  pressedWithoutPrimary,
} from "@/bench/row-press-probe"
import { animationsEnded, pollUntil, seconds, sleep, within } from "@/bench/wait"
import { detailDiffView } from "@/features/branches/detail-probe"
import { READ_LIMIT_MS } from "@/features/commits/message-reader"
import { firstPageCount } from "@/features/commits/model"
import { localRepo } from "@/features/machines/where"
import { replaceClipboard } from "@/features/paths/clipboard"
import { queryKeys } from "@/features/repos/query"
import { backend } from "@/lib/backend"

/**
 * The `commits` self-test: a branch's Commits tab on bench/make-commits-sample.mjs. The order,
 * the marks, copying, the hover card and the menu; a press anywhere on a row but its controls
 * opening the commit; the cards and a commit's top starting where
 * the tabs above them do; the history shared with the base a page at
 * a time without rows moving; a commit's own view (a merge against its first parent, the first
 * commit against nothing) and the way back to the same place; the base's own list; the shape
 * kept while answers are held back (`watchCommitReads`); messages as they are written (a
 * Conventional Commit's type as a tag, the faces of its people and a card of who they are, the
 * body drawn from its Markdown with its trailers apart, links that copy, a body too slow to
 * read shown as plain text without holding the page up); and what makes the list read again:
 * a file edited does not, a new commit on the branch does, once per part and as deep as shown.
 * Run by bench/commits-selftest.mjs, which edits a file and makes the commit when asked
 * (`commits-cue`) and checks that nothing in the repository changed before that.
 */
type Part = { branch: string; own: Array<string>; pushed: Array<string> }
export type CommitsArgs = {
  root: string
  app: string
  base: string
  mainCount: number
  mainTip: string
  first: string
  ledger: Part & {
    merge: string
    latin: string
    long: string
    longTitle: string
    paragraphs: string
    message: string
  }
  follows: Part
  noUpstream: Part
  shapes: Part & {
    feat: string
    fix: string
    docs: string
    wip: string
    slow: string
    featMessage: string
    slowBody: string
  }
  empty: { branch: string }
  /** The sample's fake gh, which answers for GitHub (bench/fake-gh.mjs). */
  gh: string
  github: {
    /** Address → login of each person GitHub has an account for. */
    accounts: Record<string, string>
    noAccount: Array<string>
    neverAsked: Array<string>
  }
}

type Checks = Record<string, boolean>
type Report = Record<string, unknown>

const RUN_MS = 300_000
const WAIT_MS = 15_000
/** A commit row's height (CommitBits' ROW_HEIGHT). */
const ROW_PX = 48

let step = "starting"
let timeouts: Array<string> = []
function log(next: string) {
  step = next
  void backend.selftestLog(`commits +${(performance.now() / 1000).toFixed(1)}s: ${next}`)
}

/** Asks bench/commits-selftest.mjs to change the sample from outside the app. */
const cue = (name: string) => backend.selftestLog(`commits-cue ${name}`)

const one = (selector: string) => document.querySelector<HTMLElement>(selector)
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const attr = (value: string) => CSS.escape(value)

async function eventually(what: string, condition: () => boolean, ms = WAIT_MS) {
  const held = await pollUntil(condition, ms)
  if (!held) timeouts.push(`${what} (${seconds(ms)})`)
  return held
}

async function required(what: string, condition: () => boolean, ms = WAIT_MS) {
  if (!(await eventually(what, condition, ms)))
    throw new Error(`timed out after ${seconds(ms)} waiting for ${what}`)
}

async function element(what: string, selector: string): Promise<HTMLElement> {
  await required(what, () => one(selector) !== null)
  const found = one(selector)
  if (found === null) throw new Error(`${what} went away`)
  return found
}

const part = (name: string) => one(`[data-commit-part="${name}"]`)
const partReady = (name: string) => part(name)?.dataset["reading"] === "false"
const rowsOf = (name: string) =>
  all(`[data-commit-part="${name}"] [data-commit-row]`).map((row) => row.dataset["commitRow"] ?? "")
const row = (id: string) => one(`[data-commit-row="${attr(id)}"]`)
const topOf = (target: HTMLElement | null) =>
  target === null ? Number.NaN : Math.round(target.getBoundingClientRect().top * 10) / 10
const marked = (id: string, mark: string) =>
  row(id)?.querySelector(`[data-commit-mark="${mark}"]`) != null
const same = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && a.every((value, index) => value === b[index])
const near = (a: number, b: number) => Number.isFinite(a) && Math.abs(a - b) <= 1
const typeOf = (commit: string) => row(commit)?.querySelector<HTMLElement>("[data-subject-type]")
const openMenu = () => one('[role="menu"][data-open]')
const pill = () => one("[data-status-pill]")?.textContent ?? ""
/** The branch page's search as the router has it (only its two commit fields are read). */
function searchOf(router: AnyRouter): { tab?: unknown; commit?: unknown } {
  const search: unknown = router.state.location.search
  return typeof search === "object" && search !== null ? search : {}
}

async function openBranch(router: AnyRouter, id: number, branch: string, tab?: "commits") {
  await within(
    `the ${branch} branch page`,
    router.navigate({
      to: "/repos/$repoId/branch",
      params: { repoId: String(id) },
      search: tab === undefined ? { branch } : { branch, tab },
    }),
    WAIT_MS
  )
  await required("the branch page", () => one('[data-state="ready"]') !== null)
}

async function openCommits(router: AnyRouter, id: number, branch: string, first: string) {
  await openBranch(router, id, branch, "commits")
  await required(`${branch}'s commits`, () => partReady(first))
}

/** The changed files of the diff on screen once it has loaded, sorted. */
async function diffFiles(what: string): Promise<Array<string>> {
  await required(`${what}'s diff`, () => detailDiffView.get() !== null)
  const view = detailDiffView.get()
  if (view === null) return []
  await within(`${what}'s diff to load`, view.probe.loaded(), WAIT_MS)
  return view.probe
    .items()
    .map((item) => item.path)
    .toSorted()
}

/**
 * Brings `target` to the middle of its view as a person's wheel would, as far as the page can
 * tell: a wheel event first (the keeper takes other scrolls for the page's own), then the scroll.
 */
async function scrollTo(target: HTMLElement | null) {
  const view = target?.closest<HTMLElement>("[data-page-view]")
  if (target === null || view === null || view === undefined) return
  const box = view.getBoundingClientRect()
  const by =
    target.getBoundingClientRect().top - box.top - (view.clientHeight - target.offsetHeight) / 2
  view.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: by }))
  // The view alone: scrollIntoView would scroll every box around it too.
  view.scrollTop += by
  await sleep(300)
}

/** Leaves the branch page, so that nothing reads the commits while their cache is emptied. */
async function leaveBranch(router: AnyRouter, queryClient: QueryClient, id: number) {
  await within(
    "the repository's page",
    router.navigate({ to: "/repos/$repoId", params: { repoId: String(id) } }),
    WAIT_MS
  )
  await required("the branch list", () => one("[data-branch-row]") !== null)
  queryClient.removeQueries({ queryKey: queryKeys.commits(localRepo(id)) })
}

async function closePopups() {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const open = one("[role=menu][data-open], [data-slot=hover-card-content]")
    if (open === null) return
    key("Escape", open)
    await sleep(150)
  }
}

/** Opens `id` from its row, and waits for its view. */
async function openCommit(router: AnyRouter, id: string) {
  press(await element(`the link of ${id}`, `[data-commit-link="${attr(id)}"]`))
  await required(`the view of ${id}`, () => one(`[data-commit-subject="${attr(id)}"]`) !== null)
  return searchOf(router).commit === id
}

async function back(router: AnyRouter) {
  press(await element("the way back to the list", '[data-action="commit-back"]'))
  await required("the list again", () => searchOf(router).commit === undefined)
}

const sinceCalls = (before: CommitCalls, after: CommitCalls) => ({
  listKey: after.listKey - before.listKey,
  page: after.page - before.page,
  details: after.details - before.details,
  pages: after.pages.slice(before.pages.length),
})

/** Where a box starts, from the content area's left edge; NaN (never near anything) when gone. */
const leftOf = (target: Element | null) => leftInContent(target) ?? Number.NaN

/**
 * The branch's own commits start where the tabs above them do (12px in, the branch page's line;
 * the window narrower than a page's widest content). The control moves the tabs to a page's
 * 16px, and the same measurement must see the two apart.
 */
async function cardsOnTheTabsLine(checks: Checks, report: Report) {
  log("the cards start on the tabs' line")
  // The list settles in from below (`mp-view`); only its left edge is read, but at rest.
  await animationsEnded()
  const tabs = () => leftOf(one('[data-slot="tabs-list"]'))
  const card = leftOf(one('[data-commit-card-list="own"]'))
  const shown = tabs()
  const tabsRow = one("[data-branch-tabs]")
  let moved = Number.NaN
  try {
    tabsRow?.style.setProperty("padding-left", "16px")
    moved = tabs()
  } finally {
    tabsRow?.style.removeProperty("padding-left")
  }
  report["cardsOnTheTabsLine"] = { tabs: shown, card, control: { tabs: moved, card } }
  checks["theCommitCardsStartOnTheTabsLine"] = Math.abs(shown - card) <= 0.5
  checks["cardsLineControlSeesThemApart"] = Math.abs(moved - card) >= 3.5
}

async function ledgerList(
  router: AnyRouter,
  id: number,
  args: CommitsArgs,
  checks: Checks,
  report: Report,
  copied: Array<string>
) {
  const ledger = args.ledger
  log("a branch opens on its changes, with a Commits tab")
  await openBranch(router, id, ledger.branch)
  await required("the tabs", () => one('[data-tab="commits"]') !== null)
  checks["aBranchStillOpensOnItsChanges"] =
    one('[data-tab="committed"]')?.getAttribute("aria-selected") === "true"
  press(await element("the Commits tab", '[data-tab="commits"]'))
  await required("the branch's own commits", () => partReady("own"))
  checks["theTabIsInTheUrl"] = searchOf(router).tab === "commits"
  await cardsOnTheTabsLine(checks, report)

  log("order and marks")
  const own = rowsOf("own")
  report["ownRows"] = own.length
  checks["ownCommitsComeNewestFirst"] = same(own, ledger.own)
  checks["notPushedIsMarkedOnWhatAPushWouldSend"] = ledger.own.every(
    (commit) => marked(commit, "unpushed") === !ledger.pushed.includes(commit)
  )
  checks["onlyTheMergeIsMarkedAMerge"] = ledger.own.every(
    (commit) => marked(commit, "merge") === (commit === ledger.merge)
  )
  checks["aNameThatIsNotUtf8IsReadWithReplacements"] =
    row(ledger.latin)?.querySelector("[data-commit-author]")?.textContent.includes("�") === true
  const longLink = one(`[data-commit-link="${attr(ledger.long)}"]`)
  checks["aLongTitleStaysOnOneLine"] =
    longLink !== null &&
    longLink.scrollWidth > longLink.clientWidth &&
    row(ledger.long)?.offsetHeight === ROW_PX
  checks["everyRowHasItsMenuAndAPlace"] = ledger.own.every(
    (commit) =>
      row(commit)?.querySelector("[data-row-menu]") != null &&
      row(commit)?.dataset["scrollKey"] === `commit:${commit}`
  )

  log("copying the hash")
  press(await element("the short hash", `[data-commit-hash="${attr(ledger.latin)}"]`))
  checks["theShortHashCopiesTheWholeOne"] = await eventually(
    "the hash to be copied",
    () => copied.at(-1) === ledger.latin && pill().includes("Copied the commit hash")
  )

  log("the row's menu")
  const paragraphs = row(ledger.paragraphs)
  if (paragraphs === null) throw new Error("no row for the commit with paragraphs")
  rightClick(paragraphs)
  await required("the row's menu", () => openMenu() !== null)
  const actions = all('[role="menu"][data-open] [role="menuitem"]').map(
    (item) => item.dataset["action"] ?? ""
  )
  report["menuActions"] = actions
  checks["theMenuOnlyReadsAndCopies"] =
    actions.includes("copy-commit-hash") &&
    actions.includes("copy-commit-message") &&
    actions.every((action) =>
      ["commit-open", "copy-commit-hash", "copy-commit-message"].includes(action)
    )
  press(
    await element("Copy message", '[role="menu"][data-open] [data-action="copy-commit-message"]')
  )
  checks["copyMessageCopiesTheWholeMessage"] = await eventually(
    "the message to be copied",
    () => copied.at(-1) === ledger.message
  )
  await closePopups()

  log("the hover card")
  const link = await element("the link", `[data-commit-link="${attr(ledger.paragraphs)}"]`)
  hover(link)
  const card = await element("the hover card", `[data-commit-card="${attr(ledger.paragraphs)}"]`)
  checks["theHoverCardHasTheMessageAndTheAddress"] =
    card.textContent.includes("Months without entries") &&
    card.textContent.includes("ada@example.invalid") &&
    card.textContent.includes(ledger.paragraphs)
  leave(link)
  await closePopups()
}

/** "Copy hash" in the menu open now. */
const copyHashItem = () => one('[role="menu"][data-open] [data-action="copy-commit-hash"]')
/**
 * No commit's view over the list. The list stays under an opened commit (inert), so its rows are
 * always found: back from one, the router says so a render before the view, its diff and all,
 * leaves the list.
 */
const listShown = () => one("[data-commit-view]") === null

/**
 * A press anywhere on a commit's row but its controls opens the commit, as its subject does
 * (row-press.ts): the merge's padding at both ends, the room after its subject and between its
 * hash and "…", its time and the dot before it, its "merge" and "not pushed" marks (they only
 * have tooltips). Its controls do their own thing and open nothing: the hash copies, the people
 * (only a hover card), the "…" (its menu, whose "Copy hash" copies), a press in the subject's
 * hover card. The control: the same presses with the subject not marked as the row's primary
 * open nothing.
 */
async function rowPresses(
  router: AnyRouter,
  args: CommitsArgs,
  checks: Checks,
  report: Report,
  copied: Array<string>
) {
  const merge = args.ledger.merge
  const mergeRow = () => row(merge)
  const stays = () => searchOf(router).commit === undefined
  log("a press on a commit's row, beside its controls, opens it")
  const presses = await pressSpots({
    ready: listShown,
    row: mergeRow,
    spots: (found) => ({
      leftPadding: fromLeft(found, 4),
      rightPadding: fromRight(found, 4),
      afterTheSubject: fromRight(found.querySelector("[data-commit-link]")?.parentElement, 4),
      // 6px to the right of the hash: in the 12px between it and the "…".
      afterTheHash: fromRight(found.querySelector("[data-commit-hash]"), -6),
      time: middleOf(found.querySelector("[data-time]")),
      dot: middleOf(found.querySelector("[data-commit-people]")?.nextElementSibling),
      mergeMark: middleOf(found.querySelector('[data-commit-mark="merge"]')),
      unpushedMark: middleOf(found.querySelector('[data-commit-mark="unpushed"]')),
    }),
    happened: () =>
      searchOf(router).commit === merge && one(`[data-commit-subject="${attr(merge)}"]`) !== null,
    restore: () => back(router),
  })
  report["rowPresses"] = presses
  checks["aPressOnACommitRowBesideItsControlsOpensIt"] = everyPressHappened(presses)

  log("a commit row's controls do their own thing, and do not open it")
  await eventually("the last commit opened to go", listShown, 5000)
  await intoView(mergeRow())
  let before = copied.length
  const hash = mergeRow()?.querySelector<HTMLElement>("[data-commit-hash]") ?? null
  if (hash !== null) press(hash)
  const hashCopies = await eventually(
    "the hash copied",
    () => copied.length > before && copied.at(-1) === merge,
    3000
  )
  const hashStays = await holdsFor(stays)
  const facesSeen = await onTheRowWithin({
    row: mergeRow,
    points: (found) => [middleOf(found.querySelector("[data-faces]"))],
    ready: listShown,
  })
  const facesAt = facesSeen.points[0]
  const faces = facesSeen.onTheRow && facesAt !== undefined ? pressAt(facesAt) : null
  const peopleStay = faces?.closest("[data-commit-people]") != null && (await holdsFor(stays))
  await closePopups()
  const menuButton = mergeRow()?.querySelector<HTMLElement>("[data-row-menu]") ?? null
  if (menuButton !== null) press(menuButton)
  const menuOpens = await eventually("the merge's menu", () => copyHashItem() !== null, 3000)
  const menuStays = await holdsFor(stays)
  before = copied.length
  const item = copyHashItem()
  if (item !== null) press(item)
  const itemCopies = await eventually(
    "the hash copied from the menu",
    () => copied.length > before && copied.at(-1) === merge,
    3000
  )
  const itemStays = await holdsFor(stays)
  await closePopups()
  const link = mergeRow()?.querySelector<HTMLElement>("[data-commit-link]") ?? null
  const card = () => one(`[data-commit-card="${attr(merge)}"]`)
  if (link !== null) hover(link)
  const cardShown = await eventually("the merge's hover card", () => card() !== null)
  const inCard = card()?.querySelector<HTMLElement>("[data-commit-card-message]") ?? null
  if (inCard !== null) press(inCard)
  const cardStays = inCard !== null && (await holdsFor(stays))
  if (link !== null) leave(link)
  await closePopups()
  report["rowOwnControls"] = {
    hash: { hashCopies, hashStays },
    people: { hit: named(faces), peopleStay },
    menu: { menuOpens, menuStays, itemCopies, itemStays },
    card: { cardShown, cardStays },
  }
  checks["aCommitRowsHashCopiesAndDoesNotOpenIt"] = hashCopies && hashStays
  checks["aCommitRowsPeopleDoNotOpenIt"] = peopleStay
  checks["aCommitRowsMenuAndItsItemDoTheirOwnThingNotTheRows"] =
    menuOpens && menuStays && itemCopies && itemStays
  checks["aPressInACommitsHoverCardDoesNotOpenIt"] = cardShown && cardStays

  log("the control: the same presses on a row with no primary open nothing")
  // The hover card just closed may still be leaving over the row: its spots are waited for.
  const control = await pressedWithoutPrimary({
    row: mergeRow,
    points: (found) => [fromLeft(found, 4), middleOf(found.querySelector("[data-time]"))],
    stays,
    ready: listShown,
  })
  report["rowPressControl"] = control ?? "no primary to unmark"
  checks["rowPressControlWithoutAPrimaryOpensNothing"] =
    control !== undefined && control.onTheRow && control.stays
  if (!stays()) await back(router)
}

/**
 * "Show older commits": its box (its hover ground, not its label) starts where a row's content
 * does, as every fold and button set on a line has since 2026-12-10. The control sets it off
 * 6px, as it was before: the same reading must see it off the line.
 */
function moreOnTheRowsLine(checks: Checks, report: Report) {
  const button = one('[data-action="commits-more-shared"]')
  const moreRow = button?.closest<HTMLElement>("[data-more-row]") ?? null
  if (button === null || moreRow === null) {
    checks["theMoreButtonsBoxStandsOnTheRowsLine"] = false
    return
  }
  const line = () => leftOf(moreRow) + Number.parseFloat(getComputedStyle(moreRow).paddingLeft)
  const box = leftOf(button)
  let setOff = Number.NaN
  const before = button.style.marginLeft
  try {
    button.style.marginLeft = "-6px"
    setOff = leftOf(button)
  } finally {
    button.style.marginLeft = before
  }
  report["moreOnTheRowsLine"] = { line: line(), box, control: setOff }
  checks["theMoreButtonsBoxStandsOnTheRowsLine"] = Math.abs(box - line()) <= 0.5
  checks["moreLineControlSeesTheOldSetOff"] = Math.abs(setOff - line()) >= 3.5
}

async function sharedHistory(router: AnyRouter, args: CommitsArgs, checks: Checks, report: Report) {
  log("the history shared with the base")
  const ledger = args.ledger
  const lastOwn = row(ledger.own.at(-1) ?? "")
  const lastOwnTop = topOf(lastOwn)
  press(await element("Show earlier history", '[data-action="commits-earlier"]'))
  await required("the shared history", () => partReady("shared"))
  let shared = rowsOf("shared")
  checks["earlierHistoryStartsAtTheBase"] = shared[0] === args.mainTip && shared.length === 50
  checks["earlierHistoryMovesNoRowAboveIt"] = near(topOf(row(ledger.own.at(-1) ?? "")), lastOwnTop)

  log("more of it, a page at a time")
  moreOnTheRowsLine(checks, report)
  const moves: Array<number> = []
  for (const expected of [100, args.mainCount]) {
    const last = row(shared.at(-1) ?? "")
    const before = topOf(last)
    press(await element("Show older commits", '[data-action="commits-more-shared"]'))
    await required(`${expected} shared commits`, () => rowsOf("shared").length === expected)
    moves.push(Math.abs(topOf(last) - before))
    shared = rowsOf("shared")
  }
  report["moreMoved"] = moves
  checks["loadingMoreMovesNoRow"] = moves.every((moved) => moved <= 1)
  checks["theHistoryEndsAtTheFirstCommit"] =
    shared.at(-1) === args.first && one('[data-action="commits-more-shared"]') === null

  log("the first commit")
  await scrollTo(row(args.first))
  const rootTop = topOf(row(args.first))
  checks["aCommitIsInTheUrl"] = await openCommit(router, args.first)
  const files = await diffFiles("the first commit")
  report["firstCommitFiles"] = files
  checks["theFirstCommitIsComparedWithNothing"] =
    same(files, ["README.md", "ledger.txt"]) &&
    one("[data-commit-header]")?.textContent.includes("the first commit") === true
  log("Escape goes back to the list, to the same place")
  key("Escape", document.body)
  checks["escapeGoesBackToTheList"] = await eventually(
    "the list after Escape",
    () => searchOf(router).commit === undefined && one("[data-commits]") !== null
  )
  await sleep(100)
  report["rootRowTop"] = { before: rootTop, after: topOf(row(args.first)) }
  checks["backFindsTheRowWhereItWas"] = near(topOf(row(args.first)), rootTop)
}

async function oneCommit(router: AnyRouter, args: CommitsArgs, checks: Checks, report: Report) {
  const ledger = args.ledger
  log("a merge")
  await scrollTo(row(ledger.merge))
  await openCommit(router, ledger.merge)
  const files = await diffFiles("the merge")
  report["mergeFiles"] = files
  // The commit's top starts on the branch page's line too: its byline where the tabs above start.
  const lefts = {
    tabs: leftOf(one('[data-slot="tabs-list"]')),
    author: leftOf(one("[data-commit-header] [data-commit-author]")),
  }
  // The way back's box on that line too (the owner, 2026-12-09); where its arrow's box and ink
  // start is only reported. The control pulls it out by 8px again (the -ml-2 it had), and the
  // same measure must see it off the line.
  const wayBack = '[data-commit-header] [data-action="commit-back"]'
  const button = one(wayBack)
  const author = leftInContent(one("[data-commit-header] [data-commit-author]"))
  const backButton = leftInContent(button)
  let pulledOut: number | null = null
  if (button !== null) {
    const kept = button.style.marginLeft
    button.style.marginLeft = "-8px"
    pulledOut = leftInContent(button)
    button.style.marginLeft = kept
  }
  // The message's fold too: its box on the line, the chevron inside (the owner, 2026-12-10).
  // The control sets it off by the 6px every fold had before, and must be seen off the line.
  const messageFold = one('[data-fold-toggle="commit-message"]')
  const messageToggle = leftInContent(messageFold)
  let messageSetOff: number | null = null
  if (messageFold !== null) {
    const kept = messageFold.style.marginLeft
    messageFold.style.marginLeft = "-6px"
    messageSetOff = leftInContent(messageFold)
    messageFold.style.marginLeft = kept
  }
  report["commitTopLefts"] = {
    ...lefts,
    authorInContent: author,
    backButton,
    backButtonControl: pulledOut,
    messageToggle,
    messageToggleControl: messageSetOff,
    arrowBox: leftInContent(one(`${wayBack} svg`)),
    arrowInk: inkLeftInContent(document.querySelector<SVGSVGElement>(`${wayBack} svg`)),
  }
  checks["theCommitsTopStartsOnTheTabsLine"] = Math.abs(lefts.tabs - lefts.author) <= 0.5
  checks["theWayBacksBoxStandsOnTheLine"] =
    backButton !== null && author !== null && Math.abs(backButton - author) <= 0.5
  checks["wayBackControlSeesTheOldPullOffTheLine"] =
    pulledOut !== null && author !== null && Math.abs(pulledOut - author) > 0.5
  checks["theMessageFoldsBoxStandsOnTheLine"] =
    messageToggle !== null && author !== null && Math.abs(messageToggle - author) <= 0.5
  checks["messageFoldControlSeesTheOldSetOffOffTheLine"] =
    messageSetOff !== null && author !== null && Math.abs(messageSetOff - author) > 0.5
  checks["aMergeShowsWhatItBroughtAgainstItsFirstParent"] =
    same(files, ["rates.txt"]) &&
    one('[data-commit-header] [data-commit-mark="merge"]') !== null &&
    one('[data-commit-header] [data-commit-mark="unpushed"]') !== null
  await back(router)

  log("a message of several paragraphs, unfolded")
  await openCommit(router, ledger.paragraphs)
  press(await element("the message's fold", '[data-fold-toggle="commit-message"]'))
  // Its subject, its paragraphs as Markdown draws them, its trailer apart (keys as written).
  const [subject, ...rest] = ledger.message.split("\n\n")
  const trailer = rest.pop() ?? ""
  const unfolded = () => ({
    subject: one("[data-commit-message-subject]")?.textContent,
    markdown: one("[data-commit-message] [data-message-markdown]")?.dataset["messageMarkdown"],
    paragraphs: all("[data-commit-message] [data-message-markdown] p").map((p) => p.textContent),
    trailers: all("[data-commit-trailers] dt, [data-commit-trailers] dd").map(
      (cell) => cell.textContent
    ),
  })
  const expected = {
    subject,
    markdown: "read",
    paragraphs: rest,
    trailers: trailer.split(": "),
  }
  checks["theWholeMessageUnfolds"] = await eventually(
    "the whole message",
    () => JSON.stringify(unfolded()) === JSON.stringify(expected)
  )
  report["unfolded"] = { shown: unfolded(), expected }
  await back(router)
}

/** The longest wait between two frames while `until` is false (at most `ms`). */
async function longestFrameGap(until: () => boolean, ms: number) {
  let longest = 0
  let last = performance.now()
  const started = last
  while (!until() && performance.now() - started < ms) {
    const now = await new Promise<number>((resolve) => requestAnimationFrame(resolve))
    longest = Math.max(longest, now - last)
    last = now
  }
  return { longest: Math.round(longest), waited: Math.round(performance.now() - started) }
}

async function messageShapes(
  router: AnyRouter,
  id: number,
  args: CommitsArgs,
  checks: Checks,
  report: Report,
  copied: Array<string>
) {
  const shapes = args.shapes
  log("messages as they are written: the list")
  await openCommits(router, id, shapes.branch, "own")
  const tags = Object.fromEntries(
    shapes.own.map((commit) => {
      const tag = typeOf(commit)
      return [
        commit,
        {
          type: tag?.dataset["subjectType"],
          tone: tag?.dataset["subjectTone"],
          breaking: tag?.dataset["subjectBreaking"] !== undefined,
          scope: row(commit)?.querySelector("[data-subject-scope]")?.textContent,
          height: tag?.offsetHeight,
        },
      ]
    })
  )
  report["subjectTags"] = tags
  checks["conventionalTitlesAreTagged"] =
    same(rowsOf("own"), shapes.own) &&
    tags[shapes.feat]?.type === "feat" &&
    tags[shapes.feat]?.tone === "ok" &&
    tags[shapes.feat]?.breaking === true &&
    tags[shapes.feat]?.scope === "ledger" &&
    tags[shapes.fix]?.type === "fix" &&
    tags[shapes.fix]?.scope === "rates" &&
    tags[shapes.docs]?.scope === undefined &&
    tags[shapes.wip]?.tone === "plain" &&
    shapes.own.every((commit) => row(commit)?.offsetHeight === ROW_PX)
  // A tag is one line (16px), never wrapped.
  checks["aTagStaysOnOneLine"] = shapes.own.every((commit) => (tags[commit]?.height ?? 99) <= 16)

  const faces = (commit: string) =>
    all(`[data-commit-row="${attr(commit)}"] [data-faces] [data-face]`).map(
      (face) => face.dataset["faceAgent"] ?? face.dataset["face"] ?? ""
    )
  const more = (commit: string) =>
    one(`[data-commit-row="${attr(commit)}"] [data-faces-more]`)?.textContent ?? ""
  report["rowFaces"] = {
    feat: faces(shapes.feat),
    fix: [faces(shapes.fix), more(shapes.fix)],
    docs: faces(shapes.docs),
    wip: faces(shapes.wip),
  }
  checks["aRowShowsUpToThreeFacesAndTheRest"] =
    same(faces(shapes.feat), ["initials", "initials", "claude"]) &&
    more(shapes.feat) === "" &&
    faces(shapes.fix).length === 3 &&
    more(shapes.fix) === "+2" &&
    faces(shapes.docs).length === 2 &&
    faces(shapes.wip).length === 1
  // The answers are held back so far (`watchAvatarCalls`): each face is its own drawing, marked
  // as waiting for its picture, and nothing is loaded.
  const rowFaces = () => all("[data-commit-row] [data-faces] [data-face]")
  checks["aFaceIsItsOwnDrawingUntilItsPictureComes"] =
    rowFaces().length > 0 &&
    rowFaces().every((face) => face.dataset["faceWaiting"] !== undefined) &&
    one("[data-face-picture]") === null
  // The faces on screen (the first three of each row: 张三 but not Edsger, who is behind the
  // fix's "+2") are asked for in one call, each address once.
  await eventually("the faces to be asked for", () => avatarCalls.length > 0)
  report["firstAvatarCall"] = avatarCalls[0]
  checks["thePeopleOfOneScreenAreAskedForTogether"] = same((avatarCalls[0] ?? []).toSorted(), [
    "ada@example.invalid",
    "grace@example.invalid",
    "noreply@anthropic.com",
    "zhang@example.invalid",
  ])
  log("the faces of people GitHub has an account for are its pictures")
  avatarGate.release()
  await eventually(
    "the pictures to be asked for and drawn",
    () =>
      rowFaces().length > 0 && rowFaces().every((face) => face.dataset["faceWaiting"] === undefined)
  )
  report["rowPictures"] = {
    feat: faces(shapes.feat),
    fix: faces(shapes.fix),
    docs: faces(shapes.docs),
    wip: faces(shapes.wip),
  }
  // Ada and Grace have accounts (found through main's commits: none of these is pushed); the
  // agent and Edsger have none, so the agent keeps its mark; 张三 is named by no pushed commit.
  checks["facesAreGitHubsPicturesWhenItHasThem"] =
    same(faces(shapes.feat), ["picture", "picture", "claude"]) &&
    same(faces(shapes.fix), ["picture", "initials", "picture"]) &&
    same(faces(shapes.docs), ["picture", "picture"]) &&
    same(faces(shapes.wip), ["picture"])
  // A picture takes the face's own box: nothing in the row moved or grew for it.
  checks["aPictureTakesTheFacesOwnBox"] =
    rowFaces().every((face) => face.offsetWidth === 14 && face.offsetHeight === 14) &&
    shapes.own.every((commit) => row(commit)?.offsetHeight === ROW_PX)
  const pictures = all("[data-face-picture]").map((picture) => picture.getAttribute("src") ?? "")
  const shownPictures = all('[data-commit-row] [data-face="picture"] [data-face-picture]')
  report["pictures"] = { count: pictures.length, distinct: new Set(pictures).size }
  checks["picturesInTheSelfTestAreItsOwn"] =
    pictures.length > 0 && pictures.every((src) => src.startsWith("data:image/svg+xml,"))
  checks["eachAccountHasItsPicture"] =
    new Set(shownPictures.map((picture) => picture.getAttribute("src"))).size === 2
  checks["nothingIsLoadedFromOutside"] = loadedFromOutside(report)
  report["avatarCalls"] = avatarCalls.map((emails) => emails.length)

  log("the subject's card previews the body without the trailers")
  const subjectCard = async (commit: string) => {
    const link = await element("a subject", `[data-commit-link="${attr(commit)}"]`)
    hover(link)
    const card = await element("its card", `[data-commit-card="${attr(commit)}"]`)
    const text = card.querySelector("[data-commit-card-message]")?.textContent ?? ""
    leave(link)
    await closePopups()
    return text
  }
  const featCard = await subjectCard(shapes.feat)
  const docsCard = await subjectCard(shapes.docs)
  report["subjectCards"] = { feat: featCard, docs: docsCard }
  checks["theSubjectsCardLeavesTheTrailersOut"] =
    featCard.startsWith("feat(ledger)!: keep amounts in whole cents\n\nAmounts were floats") &&
    !featCard.includes("Co-authored-by") &&
    !featCard.includes("Signed-off-by") &&
    docsCard === "docs: describe the export"

  log("the card of a commit's people")
  const people = await element(
    "the fix's people",
    `[data-commit-row="${attr(shapes.fix)}"] [data-commit-people]`
  )
  hover(people)
  const card = await element("their card", `[data-commit-people-card="${attr(shapes.fix)}"]`)
  const names = [...card.querySelectorAll("[data-person-name]")].map((name) => name.textContent)
  report["peopleCard"] = names
  const logins = [...card.querySelectorAll<HTMLElement>("[data-person-card-row]")].map(
    (person) => person.querySelector<HTMLElement>("[data-person-login]")?.textContent ?? ""
  )
  report["peopleCardLogins"] = logins
  checks["theCardNamesTheirGitHubAccounts"] = same(logins, [
    "@ada-lovelace",
    "",
    "@grace-hopper",
    "",
    "",
  ])
  checks["theCardNamesEveryoneTheAuthorFirst"] = same(names, [
    "Ada Lovelace",
    "张三",
    "Grace Hopper",
    "Edsger Dijkstra",
    "Claude Opus 5.5",
  ])
  press(await element("an address", '[data-person-address="grace@example.invalid"]'))
  checks["anAddressInTheCardCopiesItself"] = await eventually(
    "the address to be copied",
    () => copied.at(-1) === "grace@example.invalid" && pill().includes("Copied the address")
  )
  leave(people)
  await closePopups()

  log("one commit's message drawn from its Markdown")
  await openCommit(router, shapes.feat)
  const top = (selector: string) => one(`[data-commit-header] ${selector}`)
  const topPeople = all("[data-commit-header] [data-commit-person]").map(
    (chip) => chip.dataset["commitPerson"] ?? ""
  )
  report["topPeople"] = topPeople
  const chip = await element(
    "the author at the top",
    '[data-commit-header] [data-commit-person="ada@example.invalid"]'
  )
  hover(chip)
  checks["theTipSaysWhoseGitHubPictureItIs"] = await eventually(
    "the tip on the author",
    () => one('[data-person-picture-from="ada-lovelace"]') !== null
  )
  leave(chip)
  await closePopups()
  checks["theTopShowsTheirPictures"] = same(
    all("[data-commit-header] [data-commit-person] [data-face]").map(
      (face) => face.dataset["faceAgent"] ?? face.dataset["face"] ?? ""
    ),
    ["picture", "picture", "claude"]
  )
  checks["theTopNamesTheAuthorAndCoAuthors"] =
    top('[data-subject-type="feat"][data-subject-breaking]') !== null &&
    same(topPeople, ["ada@example.invalid", "grace@example.invalid", "noreply@anthropic.com"]) &&
    top("[data-commit-byline]")?.offsetHeight === 20
  press(await element("the message's fold", '[data-fold-toggle="commit-message"]'))
  const markdown = () => one("[data-commit-message] [data-message-markdown]")
  await required("the message read", () => markdown()?.dataset["messageMarkdown"] === "read")
  const message = one("[data-commit-message]")
  const inMessage = (selector: string) => [...(message?.querySelectorAll(selector) ?? [])]
  const drawn = {
    lists: inMessage("ul, ol").length,
    code: inMessage("pre code").length,
    tables: inMessage("table").length,
    tasks: inMessage("[data-message-task]").map((task) => task.getAttribute("data-message-task")),
    links: inMessage("[data-message-link]").map((link) => link.getAttribute("data-message-link")),
    images: inMessage("[data-message-image]").length,
    elementsThatLoadOrRun: inMessage("img, script, a, iframe, b").length,
    trailers: inMessage("[data-trailer-key]").map((cell) => cell.textContent),
    coAuthorsInText: message?.textContent.includes("Co-authored-by") ?? true,
  }
  report["markdown"] = drawn
  checks["theBodyIsDrawnFromItsMarkdown"] =
    drawn.lists === 2 &&
    drawn.code === 1 &&
    drawn.tables === 1 &&
    same(drawn.tasks.map(String), ["done", "open"]) &&
    drawn.images === 1 &&
    drawn.elementsThatLoadOrRun === 0
  checks["onlyWebAndMailAddressesAreLinks"] = same(drawn.links.map(String), [
    "https://example.com/ledger/format",
    "ledger@example.com",
    "https://example.com/rates",
  ])
  checks["trailersAreApartAndCoAuthorsAreNotAmongThem"] =
    same(drawn.trailers.map(String), ["Refs", "Signed-off-by"]) && !drawn.coAuthorsInText
  press(await element("a link", '[data-message-link="https://example.com/ledger/format"]'))
  checks["aLinkCopiesItsAddress"] = await eventually(
    "the link to be copied",
    () =>
      copied.at(-1) === "https://example.com/ledger/format" && pill().includes("Copied the link")
  )
  await back(router)

  log("a body too slow to read: plain text in time, the page not held up")
  const opened = performance.now()
  await openCommit(router, shapes.slow)
  press(await element("the message's fold", '[data-fold-toggle="commit-message"]'))
  const state = () => markdown()?.dataset["messageMarkdown"]
  const gaps = await longestFrameGap(
    () => state() !== undefined && state() !== "reading",
    READ_LIMIT_MS + 5000
  )
  const settled = Math.round(performance.now() - opened)
  const plain = markdown()?.textContent ?? ""
  report["slowBody"] = { state: state(), settledMs: settled, ...gaps, limitMs: READ_LIMIT_MS }
  checks["aBodyTooSlowToReadIsShownAsPlainText"] =
    state() === "plain" && plain === shapes.slowBody && settled < READ_LIMIT_MS + 3000
  // Reading on the page's thread would hold it up for seconds; a busy machine, for a frame or
  // a few. The longest gap is reported as it was.
  checks["readingItNeverHoldsThePageUp"] = gaps.longest < 1000
  await back(router)
}

async function whatReadsAgain(
  queryClient: QueryClient,
  id: number,
  args: CommitsArgs,
  checks: Checks,
  report: Report,
  watch: ReturnType<typeof watchCommitReads>
) {
  const view = await element("the list's view", "[data-commits] [data-page-view]")
  log("a file edited reads no page")
  const stamp = () =>
    queryClient.getQueryState(queryKeys.overview(localRepo(id)))?.dataUpdatedAt ?? 0
  let before = watch.calls()
  const stampBefore = stamp()
  await cue("edit-file")
  const noticed = await eventually("the edit to be noticed", () => stamp() !== stampBefore, 20_000)
  await sleep(1500)
  const afterEdit = sinceCalls(before, watch.calls())
  report["afterAnEdit"] = { noticed, ...afterEdit }
  checks["aFileEditedReadsNoPage"] = noticed && afterEdit.page === 0 && afterEdit.details === 0

  log("a new commit on the branch reads each part again, once, as deep as it was shown")
  const middle = row(rowsOf("shared")[60] ?? "")
  if (middle === null) throw new Error("no 61st shared row")
  await scrollTo(middle)
  const middleTop = topOf(middle)
  const listKey = view.querySelector<HTMLElement>("[data-list-key]")?.dataset["listKey"] ?? ""
  before = watch.calls()
  await cue("new-commit")
  await required(
    "the new commit at the top",
    () => !args.ledger.own.includes(rowsOf("own")[0] ?? args.ledger.own[0] ?? ""),
    20_000
  )
  await required("the shared part to be read again", () => partReady("shared"))
  await sleep(500)
  const afterCommit = sinceCalls(before, watch.calls())
  const newest = rowsOf("own")[0] ?? ""
  report["afterANewCommit"] = {
    ...afterCommit,
    middleTop: { before: middleTop, after: topOf(middle) },
  }
  const kinds = afterCommit.pages.map((page) => page.kind).toSorted()
  const sharedAsk = afterCommit.pages.find((page) => page.kind === "shared")
  checks["aNewCommitChangesTheListKey"] =
    (view.querySelector<HTMLElement>("[data-list-key]")?.dataset["listKey"] ?? "") !== listKey
  checks["aNewCommitReadsEachPartOnceAsDeepAsShown"] =
    same(kinds, ["own", "shared"]) &&
    sharedAsk?.skip === 0 &&
    sharedAsk.count === firstPageCount(args.mainCount)
  checks["aNewCommitComesInNotPushed"] = marked(newest, "unpushed")
  checks["aNewCommitAboveMovesNoRow"] = near(topOf(middle), middleTop)
  checks["theRowsStayTheSameElements"] = document.contains(middle)
}

async function otherLists(
  router: AnyRouter,
  id: number,
  args: CommitsArgs,
  checks: Checks,
  report: Report
) {
  log("the base's own list")
  await openCommits(router, id, "main", "all")
  const base = rowsOf("all")
  checks["theBaseListsItsHistoryAPageAtATime"] =
    base.length === 50 &&
    base[0] === args.mainTip &&
    one('[data-action="commits-more-all"]') !== null &&
    one('[data-action="commits-earlier"]') === null &&
    one('[data-commit-mark="unpushed"]') === null

  log("a branch without commits of its own")
  await openCommits(router, id, args.empty.branch, "own")
  const empty = one('[data-commit-part="own"] [data-commit-empty]') !== null
  press(await element("Show earlier history", '[data-action="commits-earlier"]'))
  await required("the shared history", () => partReady("shared"))
  checks["aBranchWithoutCommitsSaysSoAndStillReachesHistory"] =
    empty && rowsOf("shared")[0] === args.mainTip

  for (const [name, sample] of [
    ["aBranchFollowingAnotherMarksAgainstItsRemote", args.follows],
    ["aBranchWithoutUpstreamMarksEverything", args.noUpstream],
  ] as const) {
    log(`marks on ${sample.branch}`)
    await openCommits(router, id, sample.branch, "own")
    const rows = rowsOf("own")
    report[sample.branch] = rows.map((commit) => ({ commit, unpushed: marked(commit, "unpushed") }))
    checks[name] =
      same(rows, sample.own) &&
      sample.own.every((commit) => marked(commit, "unpushed") === !sample.pushed.includes(commit))
  }
}

async function heldBack(
  router: AnyRouter,
  queryClient: QueryClient,
  id: number,
  args: CommitsArgs,
  checks: Checks,
  report: Report
) {
  log("the list's shape while it is read")
  await leaveBranch(router, queryClient, id)
  let held = watchCommitReads(true)
  let shape: Record<string, unknown> = {}
  try {
    await openBranch(router, id, args.noUpstream.branch, "commits")
    await required("the list while it is read", () => part("own")?.dataset["reading"] === "true")
    await sleep(300)
    const placeholders = all('[data-commit-part="own"] [data-commit-placeholder]')
    shape = {
      placeholders: placeholders.length,
      heights: placeholders.map((placeholder) => placeholder.offsetHeight),
      earlierTop: topOf(one('[data-action="commits-earlier"]')),
    }
  } finally {
    held.release()
    held.stop()
  }
  await required("the list after it was read", () => partReady("own"))
  const rows = rowsOf("own").map((commit) => row(commit))
  const after = {
    heights: rows.map((shown) => shown?.offsetHeight ?? 0),
    earlierTop: topOf(one('[data-action="commits-earlier"]')),
  }
  report["listWhileRead"] = { held: shape, after }
  checks["whileReadTheListKeepsItsShape"] =
    shape["placeholders"] === args.noUpstream.own.length &&
    JSON.stringify(shape["heights"]) === JSON.stringify(after.heights) &&
    near(after.earlierTop, Number(shape["earlierTop"]))

  log("a commit's shape while it is read")
  await leaveBranch(router, queryClient, id)
  held = watchCommitReads(true)
  let header: Record<string, unknown> = {}
  try {
    await within(
      "the commit's page",
      router.navigate({
        to: "/repos/$repoId/branch",
        params: { repoId: String(id) },
        search: { branch: args.noUpstream.branch, tab: "commits", commit: args.mainTip },
      }),
      WAIT_MS
    )
    await required(
      "the commit while it is read",
      () => one("[data-commit-header]")?.dataset["reading"] === "true"
    )
    await sleep(300)
    const top = one("[data-commit-header]")
    header = { height: top?.offsetHeight ?? 0, bottom: top?.getBoundingClientRect().bottom ?? 0 }
  } finally {
    held.release()
    held.stop()
  }
  await required(
    "the commit after it was read",
    () => one(`[data-commit-subject="${attr(args.mainTip)}"]`) !== null
  )
  await sleep(100)
  const top = one("[data-commit-header]")
  const afterHeader = {
    height: top?.offsetHeight ?? 0,
    bottom: top?.getBoundingClientRect().bottom ?? 0,
  }
  report["commitWhileRead"] = { held: header, after: afterHeader }
  checks["whileReadTheCommitKeepsItsShape"] =
    header["height"] === afterHeader.height && near(afterHeader.bottom, Number(header["bottom"]))
}

/** The addresses of each call for pictures, in order (`watchAvatarCalls`). */
let avatarCalls: Array<Array<string>> = []
/** Lets the answers for pictures through (`watchAvatarCalls`). */
let avatarGate = { release: () => {}, stop: () => {} }

/**
 * Records the calls for pictures and holds their answers back until `avatarGate.release()`
 * (then lets every answer through), so that the faces can be seen before their pictures come.
 */
function watchAvatarCalls() {
  const { commitAvatars } = backend
  avatarCalls = []
  let open: (() => void) | undefined
  const released = new Promise<void>((resolve) => {
    open = resolve
  })
  backend.commitAvatars = async (repositoryId, asks) => {
    avatarCalls.push(asks.map((ask) => ask.email))
    const [answer] = await Promise.all([commitAvatars(repositoryId, asks), released])
    return answer
  }
  avatarGate = {
    release: () => {
      open?.()
    },
    stop: () => {
      open?.()
      backend.commitAvatars = commitAvatars
    },
  }
}

/** An address on another machine (the app's own pages are on localhost). */
const fromOutside = (address: string) =>
  /^https?:/i.test(address) && !/^https?:\/\/(localhost|tauri\.localhost)[:/]/i.test(address)

/**
 * Whether nothing on the page came from another machine: every image's address, and every
 * resource the page loaded, is the app's own or a `data:` one. Puts what did into the report.
 */
function loadedFromOutside(report: Report): boolean {
  const images = [...document.querySelectorAll("img")]
    .map((image) => image.currentSrc || image.src)
    .filter(fromOutside)
  const resources = performance
    .getEntriesByType("resource")
    .map((entry) => entry.name)
    .filter(fromOutside)
  report["fromOutside"] = { images, resources }
  return images.length === 0 && resources.length === 0
}

export async function runCommitsCheck(
  router: AnyRouter,
  queryClient: QueryClient,
  args: CommitsArgs
): Promise<Report> {
  const { checks, decidedAt } = trackedChecks()
  const report: Report = { check: "commits", visibility: document.visibilityState, checks }
  step = "starting"
  timeouts = []
  // Never the person's clipboard.
  const copied: Array<string> = []
  replaceClipboard(async (text) => {
    copied.push(text)
  })
  const watch = watchCommitReads(false)
  watchAvatarCalls()
  const run = async () => {
    log("choosing the fake gh")
    const tools = await within("choosing gh", backend.toolPathSet("gh", args.gh), WAIT_MS)
    checks["theFakeGhIsUsable"] = tools.gh.path === args.gh && tools.gh.problem === null
    const id = (await within("adding the sample", backend.repoAdd(args.app), WAIT_MS)).repository.id
    await messageShapes(router, id, args, checks, report, copied)
    await ledgerList(router, id, args, checks, report, copied)
    await rowPresses(router, args, checks, report, copied)
    await sharedHistory(router, args, checks, report)
    await oneCommit(router, args, checks, report)
    // Everything above only read: the runner compares the repository with how it was built.
    await cue("read-only")
    await whatReadsAgain(queryClient, id, args, checks, report, watch)
    await otherLists(router, id, args, checks, report)
    await heldBack(router, queryClient, id, args, checks, report)
    report["calls"] = { ...watch.calls(), pages: watch.calls().pages.length }
    // To the end, through every list and commit: no picture from anywhere but the app.
    checks["nothingWasLoadedFromOutsideToTheEnd"] = loadedFromOutside(report)
    report["avatarCallsAtTheEnd"] = avatarCalls.map((emails) => emails.length)
  }
  try {
    await judgeRun({
      report,
      checks,
      decidedAt,
      step: () => step,
      run,
      what: "the commits check to finish",
      limitMs: RUN_MS,
    })
  } finally {
    watch.stop()
    avatarGate.stop()
    replaceClipboard(undefined)
  }
  if (timeouts.length > 0) report["timeouts"] = timeouts
  return report
}
