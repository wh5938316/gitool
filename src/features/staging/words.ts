/**
 * Every word the staging and commit interface shows a person, in one place, so that the
 * translation work can take them over as they are. Each entry is a whole sentence or label:
 * constants, and for the ones with numbers or names in them a function that gives the whole
 * sentence (a count's singular and plural each written out), never a piece another place joins
 * to something. Words the core sends (blockers, why a file is whole only, refusals) are shown
 * as the core wrote them.
 */

/** A count as the page writes numbers. */
const n = (count: number) => count.toLocaleString("en-US")

export const words = {
  tab: "Uncommitted",

  /** The bar above the diff. */
  nothingStaged: "Nothing staged",
  staged: (staged: number, files: number) => {
    if (files === staged) return files === 1 ? "1 file staged" : `${n(files)} files staged`
    return files === 1
      ? `${n(staged)} of 1 file staged`
      : `${n(staged)} of ${n(files)} files staged`
  },
  hiddenCount: (count: number) =>
    count === 1
      ? "1 staged change not in the files"
      : `${n(count)} staged changes not in the files`,
  hiddenTip:
    "Staged, then changed back in the folder (or added and then deleted): the diff no longer shows it, but a commit includes it as staged. They are listed at the end of the file list.",
  reading: "Reading what is staged…",
  readFailed: (reason: string) => `Could not read what is staged: ${reason}`,
  blocked: "Nothing can be ticked here now",
  commit: "Commit…",
  commitNothing: "Tick what to commit first",
  commitBlocked: "Not possible here now; see the reason above",
  howTitle: "How ticking works",
  how: "A tick is what the next commit takes: ticking stages it in git's index, as git add does, so what an agent or a terminal staged shows ticked here too. In the diff each changed line's number is a switch: the accent with a tick when the line is staged, grey when not. Pressing a number switches that line at once; keep the button down and drag over others to switch them the same way, and back to leave them as they were (the pressed line stays switched). It is staged when you let go. The strip at the left of a run of changed lines switches the whole run. A new, deleted or untracked file is one run: any of its numbers switches the whole file. Whole files are ticked in the list. A file with no lines to click (binary, permissions only, empty) has one row under its title, whose number switches the whole file; a file whose permissions changed along with its lines has a row of its own for the permission change, above its lines. Hold Shift to take everything from the last click to this one: files in the list, runs by their strips (across files), lines of one file by their numbers. A range takes what the last click did: ticked, or unticked.",
  noLineMarks:
    "Runs, lines and permission changes cannot be ticked in the diff with this version of the diff viewer; tick whole files in the list (a permission change then goes with its file).",

  /** The list beside the diff. */
  files: (count: number) => (count === 1 ? "1 file" : `${n(count)} files`),
  filesHeading: "Files",
  listLabel: "Changed files",
  stageFile: (path: string) => `Stage ${path}`,
  unstageFile: (path: string) => `Unstage ${path}`,
  /** The box at the head of the list, for screen readers: what a press on it does. */
  stageAll: "Stage all changes",
  unstageAll: "Unstage all changes",
  mode: (old: string, now: string) => `Permissions ${old} → ${now}`,

  /** The stand-in line of a file with no lines to click, where its code would be. */
  standInBinary: "Binary file",
  standInEmptyAdded: "Empty file, added",
  standInEmptyDeleted: "Empty file, deleted",
  standInNoLines: "No lines changed",
  /** Above the lines of a file whose staged content matches none of its lines as they are now. */
  unreproducible:
    "What is staged here matches none of these lines: a line number stages the whole file as it is now, and unstages it again.",
  /** A file with unresolved conflicts, in the list, in place of its tick. */
  conflicted: (path: string) => `${path} has unresolved conflicts`,
  conflictedTip: "Unresolved conflicts: resolve them in the folder, then the file can be ticked.",
  stageMode: "Stage the permission change",
  unstageMode: "Unstage the permission change",
  hiddenHeading: "Staged, not in the files",
  unstageHidden: (path: string) => `Unstage ${path} (put back what HEAD has)`,

  /** What a tick that did not go through says, in the status pill and the bar. */
  notStaged: (reason: string) => `Not staged: ${reason}`,
  notUnstaged: (reason: string) => `Not unstaged: ${reason}`,
  diffWasOld: "The diff on screen was older than the file; it is read again. Tick again.",
  dragDropped:
    "The diff was read again while the lines were dragged over; nothing was ticked. Drag again.",
  rangeWithoutStart:
    "The click a Shift-click starts from did not go through; click once without Shift first",
  leftOut: (count: number, first: string) => {
    if (count === 1)
      return `${first} was left out of the range: the diff on screen is older than the file; it is read again`
    if (count === 2)
      return `${first} and 1 more file were left out of the range: the diff on screen is older than those files; it is read again`
    return `${first} and ${n(count - 1)} more files were left out of the range: the diff on screen is older than those files; it is read again`
  },
  /** A failure in git's own words: what was tried, then the line git printed about it. */
  gitSaid: (message: string, said: string) => `${message} git said: ${said}`,

  /** The commit dialog. */
  message: "Message",
  messagePlaceholder: "What this commit does: a summary on the first line, details below",
  stagedFiles: (count: number) => (count === 1 ? "File · 1" : `Files · ${n(count)}`),
  notInFolder: "not in the files",
  moreFiles: (count: number) => (count === 1 ? "and 1 more file" : `and ${n(count)} more files`),
}
