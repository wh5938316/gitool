/**
 * Every picture the `shots` self-test takes (src/bench/shots-check.ts), phase by phase, in the
 * order each colour scheme takes them: data only, so that bench/shots.mjs can list and choose
 * pictures without starting the app (`--list`, `--shot`), and bench/shots-compare.mjs can tell
 * which differences are expected.
 *
 * The check takes its pictures' numbers from here and stops when a picture it takes is not the
 * next one listed (and a full walk when one listed was not taken); tests/shots-states.test.ts
 * reads the check's `snap(…)` calls and compares them with this list. A picture is named
 * `<scheme>-<number>-<page>-<state>.png`: the number is the phase's `first` plus its place in
 * the phase, the same in both schemes. The first numbers keep a picture's number when another
 * phase gains one (main has grown past 40, so 41 to 44 are in both main and states: the
 * page and state, not the number, tell a picture apart).
 *
 * `varies`: why the picture differs from one run to the next with nothing changed (a clock, a
 * hash made at the moment, the order of things made in the same millisecond). The comparison
 * lists these apart from other differences.
 */

export type ShotsPhase =
  | "main"
  | "states"
  | "git-missing"
  | "sessions"
  | "operations"
  | "commits"
  | "staging"
  | "machines"

export type ShotScheme = "light" | "dark"

export type ListedShot = { page: string; state: string; varies?: string }

export type ListedPhase = {
  phase: ShotsPhase
  /** The number before the phase's first picture. */
  first: number
  shots: ReadonlyArray<ListedShot>
}

/** Both schemes, in the order a phase takes them. */
export const SHOT_SCHEMES: ReadonlyArray<ShotScheme> = ["light", "dark"]

const CLOCK_SESSIONS =
  "an absolute time: the sample's Codex records take their last activity from their files' mtime, the moment the sample was made"
const CLOCK_AND_HASH_SESSIONS = `${CLOCK_SESSIONS}; and the branch's commit hash (the sample's commits are dated when it is made)`
const COMMIT_HASHES =
  "commit hashes: the sample's commits are dated from the moment it is made (bench/make-commits-sample.mjs)"
const PILL_AFTER_COMMIT =
  "the status pill of the commit just made (its hash, made at the moment), and whether it has faded out yet"

const shot = (page: string, state: string, varies?: string): ListedShot =>
  varies === undefined ? { page, state } : { page, state, varies }

export const SHOT_LIST: ReadonlyArray<ListedPhase> = [
  {
    phase: "main",
    first: 0,
    shots: [
      shot("home", "empty"),
      shot("branches", "default"),
      shot("branches", "row-menu"),
      shot("branches", "context-menu"),
      shot("branches", "path-tooltip"),
      shot("branches", "path-copied"),
      shot("branches", "hover-card"),
      shot("branches", "drawer"),
      shot("branches", "other-checkouts"),
      shot("branches", "info-tip"),
      shot("branches", "long-hover-card"),
      shot("branches", "long-repository"),
      shot("branches", "scroll-capsule"),
      shot("branches", "empty"),
      shot("sidebar", "row-menu"),
      shot("sidebar", "copied-status"),
      shot("detail", "uncommitted"),
      shot("detail", "uncommitted-tree"),
      shot("detail", "uncommitted-tree-folder-ticked"),
      shot("detail", "uncommitted-tree-folded"),
      shot("detail", "committed"),
      shot("detail", "committed-tree"),
      shot("detail", "sessions-empty"),
      shot("detail", "info"),
      shot("detail", "info-narrow"),
      shot("detail", "menu"),
      shot("detail", "menu-pressed"),
      shot("detail", "info-no-note"),
      shot("detail", "info-detached"),
      shot("detail", "not-found"),
      shot("detail", "conflict"),
      shot("diff", "error"),
      shot("diff", "error-details"),
      shot("settings", "default"),
      shot("settings", "path-folders"),
      shot("settings", "choose-git-refused"),
      shot("settings", "appearance"),
      shot("settings", "appearance-motion-reduced"),
      shot("settings", "about-up-to-date"),
      shot("settings", "about-ready"),
      shot("update", "dialog"),
      shot("settings", "about-local-build"),
      shot("archive", "empty"),
      // Last, so that the numbers of the others stay as they were.
      shot("branches", "row-hover"),
    ],
  },
  {
    phase: "states",
    first: 40,
    shots: [
      shot("branches", "missing"),
      shot("branches", "error"),
      shot("branches", "error-details"),
      shot("archive", "default"),
      shot("archive", "row-menu"),
      shot("archive", "delete-dialog"),
    ],
  },
  {
    phase: "git-missing",
    first: 60,
    shots: [
      shot("git-missing", "default"),
      shot("settings", "git-problem"),
      shot("settings", "watch-problems"),
    ],
  },
  {
    phase: "sessions",
    first: 80,
    shots: [
      shot("sessions", "branch-list"),
      shot("sessions", "count-tooltip", CLOCK_SESSIONS),
      shot("sessions", "branch-row-menu"),
      shot("sessions", "hover-card", CLOCK_AND_HASH_SESSIONS),
      shot("sessions", "drawer"),
      shot("sessions", "resume-tooltip"),
      shot("sessions", "row-menu"),
      shot("sessions", "context-menu"),
      shot("sessions", "move-dialog"),
      shot("sessions", "drawer-moved"),
      shot("sessions", "folder-gone-menu"),
      shot("sessions", "open-tooltip"),
      shot("sessions", "open-menu"),
      shot("sessions", "open-failed"),
      shot("sessions", "terminal-tooltip"),
      shot("sessions", "terminal-handed"),
      shot("sessions", "terminal-menu"),
      shot("sessions", "terminal-refused"),
      shot("sessions", "open-tooltip-codex"),
      shot("sessions", "open-menu-codex"),
      shot("sessions", "branch-page"),
      shot(
        "sessions-page",
        "branches",
        "the order of the main and feat/outside groups: their newest sessions' last activity is their files' mtime, and a tie (the same millisecond) goes to the name"
      ),
      shot("sessions-page", "none"),
      shot("sessions-page", "gone"),
      shot("sessions-page", "locations"),
      shot("settings", "sessions", 'how long the last scan took ("took N ms")'),
      shot("settings", "sessions-terminal-select"),
      shot("settings", "sessions-terminal-missing"),
      shot("settings", "sessions-scan-read"),
      shot("settings", "sessions-add-folder"),
      shot("settings", "sessions-folder-menu"),
      shot("settings", "sessions-defaults"),
      // Last, so that the numbers of the others stay as they were.
      shot("sessions", "drawer-row-hover"),
      shot("sessions-page", "row-hover"),
    ],
  },
  {
    phase: "operations",
    first: 120,
    shots: [
      shot("operations", "app-branches"),
      shot("operations", "fetch-tooltip", "the time of the last fetch, when the sample was made"),
      shot("operations", "menu-checking"),
      shot("operations", "menu-unavailable"),
      shot("operations", "merge-conflicts"),
      shot("operations", "merge-confirm"),
      shot("operations", "first-push"),
      shot("operations", "pull-in-folder"),
      shot("operations", "menu-keep-changes"),
      shot("operations", "pull-keep-changes"),
      shot("operations", "pull-keep-changes-conflict"),
      shot("operations", "running"),
      shot("operations", "running-output"),
      shot("operations", "cancelled"),
      shot("operations", "sign-in-failed"),
      shot("operations", "hub-branches"),
      shot("operations", "pull-request-tooltip"),
      shot("operations", "menu-open-pull-request"),
      shot("operations", "pull-request-form"),
      shot("operations", "fetch-failed"),
      shot("operations", "branch-page"),
      shot("operations", "branch-page-menu"),
      shot("operations", "pull-requests-problem"),
      shot("operations", "merge-reading"),
      shot("operations", "pull-reading"),
      shot("operations", "pull-request-reading"),
    ],
  },
  {
    phase: "commits",
    first: 160,
    shots: [
      shot("commits", "list", COMMIT_HASHES),
      shot("commits", "hover-card", COMMIT_HASHES),
      shot("commits", "row-menu", COMMIT_HASHES),
      shot("commits", "earlier-history", COMMIT_HASHES),
      shot("commits", "merge-diff", COMMIT_HASHES),
      shot("commits", "message-open", COMMIT_HASHES),
      shot("commits", "first-commit", COMMIT_HASHES),
      shot("commits", "base-list", COMMIT_HASHES),
      shot("commits", "no-own-commits"),
      shot("commits", "list-reading"),
      shot("commits", "commit-reading"),
      shot("commits", "conventional-list", COMMIT_HASHES),
      shot("commits", "people-card", COMMIT_HASHES),
      shot("commits", "markdown-message", COMMIT_HASHES),
      // Last, so that the numbers of the others stay as they were.
      shot("commits", "row-hover", COMMIT_HASHES),
    ],
  },
  {
    phase: "staging",
    first: 200,
    shots: [
      shot("staging", "list"),
      shot("staging", "run-and-line-ticked"),
      shot("staging", "drag-preview"),
      shot("staging", "mode-row"),
      shot("staging", "no-lines-unticked"),
      shot("staging", "range-ticked"),
      shot("staging", "no-lines-ticked"),
      shot("staging", "whole-files"),
      shot("staging", "hidden-change"),
      shot("staging", "commit-reading"),
      shot("staging", "commit"),
      shot("staging", "commit-long-summary"),
      shot("staging", "committed", PILL_AFTER_COMMIT),
      shot("staging", "blocked", PILL_AFTER_COMMIT),
      shot("staging", "detached-commit", PILL_AFTER_COMMIT),
      shot(
        "staging",
        "detached-info",
        "the detached checkout's commit (hash and time, the sample's commits are dated from the moment it is made), and the pill of the commit before"
      ),
    ],
  },
  {
    // Other machines (bench/machines-place.mjs, bench/make-machines-sample.mjs): alpha and beta
    // with a helper each, gamma with none.
    phase: "machines",
    first: 220,
    shots: [
      shot("machines", "sidebar"),
      shot("machines", "switcher-open"),
      shot("machines", "home"),
      shot("machines", "machine-menu"),
      shot("machines", "add-repository"),
      shot("machines", "branches"),
      shot("machines", "uncommitted"),
      shot("machines", "sessions-menu"),
      shot("machines", "not-reached"),
      shot(
        "machines",
        "details",
        'alpha\'s session scan in the drawer: how long it took ("took N ms") and when'
      ),
      shot("machines", "settings"),
      shot("machines", "settings-form-error"),
      shot("machines", "settings-remove"),
      // Last, so that the numbers of the others stay as they were.
      shot("machines", "add-repository-reading"),
    ],
  },
]

/** The phase's place in the list. Throws for a phase that is not listed. */
export function listedPhase(phase: string): ListedPhase {
  const found = SHOT_LIST.find((entry) => entry.phase === phase)
  if (found === undefined) throw new Error(`no such phase: ${phase}`)
  return found
}

/** A picture's file name, before any language: `light-07-branches-hover-card.png`. */
export function shotFile(scheme: ShotScheme, number: number, page: string, state: string): string {
  return `${scheme}-${String(number).padStart(2, "0")}-${page}-${state}.png`
}
