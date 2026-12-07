// A fake `gh` for self-tests and screenshots: a shell script under the system temporary
// folder (gitool refuses any other gh in offline mode, see gitool_core::guard) that answers
// from files next to it and records how it was called. It never touches the network.
//
//   gh --version      prints a version, so Settings shows gh as found and usable
//   gh pr list ...    prints <dir>/list.json
//   gh pr create ...  saves the description it is given on stdin to <dir>/create.body,
//                     copies <dir>/list-after-create.json over list.json when there is one,
//                     prints <dir>/create.out and exits with <dir>/create.code (0 when absent)
//
// Every call appends its arguments, NUL-separated, as one line of <dir>/calls.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export const FAKE_GH_VERSION = "2.99.0"

const SCRIPT = `#!/bin/sh
dir="$(cd "$(dirname "$0")" && pwd)"
{ for a in "$@"; do printf '%s\\0' "$a"; done; printf '\\n'; } >> "$dir/calls"
case "$1 $2" in
  "--version "*) echo "gh version ${FAKE_GH_VERSION} (2026-01-01)"; echo "https://github.com/cli/cli/releases/tag/v${FAKE_GH_VERSION}";;
  "pr list") cat "$dir/list.json";;
  "pr create")
    cat > "$dir/create.body"
    if [ -f "$dir/list-after-create.json" ]; then cp "$dir/list-after-create.json" "$dir/list.json"; fi
    cat "$dir/create.out" 2>/dev/null
    exit "$(cat "$dir/create.code" 2>/dev/null || echo 0)";;
  *) echo "fake gh: not answered: $*" >&2; exit 1;;
esac
`

/**
 * Writes the fake gh into `dir` and returns its path. `list` and `listAfterCreate` are what
 * `gh pr list --json` prints (GitHub's field names), `createOut` what `gh pr create` prints.
 */
export function writeFakeGh(dir, { list = [], listAfterCreate, createOut = "" } = {}) {
  mkdirSync(dir, { recursive: true })
  const program = join(dir, "gh")
  writeFileSync(program, SCRIPT)
  chmodSync(program, 0o755)
  writeFileSync(join(dir, "list.json"), JSON.stringify(list, null, 2))
  if (listAfterCreate !== undefined)
    writeFileSync(join(dir, "list-after-create.json"), JSON.stringify(listAfterCreate, null, 2))
  writeFileSync(join(dir, "create.out"), createOut)
  writeFileSync(join(dir, "calls"), "")
  return program
}

/** The calls recorded so far, each as its list of arguments. */
export function fakeGhCalls(text) {
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => line.split("\0").filter((arg) => arg !== ""))
}

/** A pull request as `gh pr list --json` prints it. */
export function pullRequest({ number, state, head, headOid, title, draft = false, repo }) {
  return {
    number,
    state,
    isDraft: draft,
    title,
    headRefName: head,
    headRefOid: headOid,
    baseRefName: "main",
    url: `https://github.com/${repo}/pull/${number}`,
    isCrossRepository: false,
    updatedAt: `2026-11-${String(10 + (number % 18)).padStart(2, "0")}T10:00:00Z`,
  }
}
