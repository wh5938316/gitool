// A fake `gh` for self-tests and screenshots: a shell script under the system temporary
// folder (gitool refuses any other gh in offline mode, see gitool_core::guard) that answers
// from files next to it and records how it was called. It never touches the network.
//
//   gh --version      prints a version, so Settings shows gh as found and usable
//   gh pr list ...    prints <dir>/list.json
//   gh pr create ...  saves the description it is given on stdin to <dir>/create.body,
//                     copies <dir>/list-after-create.json over list.json when there is one,
//                     prints <dir>/create.out and exits with <dir>/create.code (0 when absent)
//   gh api graphql    (the pictures of commits' people, gitool_core::avatars) appends the
//                     request it is given on stdin as one line of <dir>/graphql.in and answers
//                     for each commit the request names (`c<id>:`) with <dir>/commits/<id>.json,
//                     or null (GitHub has no such commit) when there is none
//
// Every call appends its arguments, NUL-separated, as one line of <dir>/calls. Only /bin/sh and
// the system's own tools: an app launched as from Finder has nothing else on PATH.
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
  "api graphql")
    body="$(cat)"
    printf '%s\n' "$body" >> "$dir/graphql.in"
    printf '{"data":{"repository":{'
    sep=""
    for oid in $(printf '%s' "$body" | grep -oE 'c[0-9a-f]{40}:' | sed -e 's/^c//' -e 's/:$//' | sort -u); do
      if [ -f "$dir/commits/$oid.json" ]; then answer="$(cat "$dir/commits/$oid.json")"; else answer=null; fi
      printf '%s"c%s":%s' "$sep" "$oid" "$answer"
      sep=","
    done
    printf '}}}\n';;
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

/**
 * What GitHub knows of commits, for `gh api graphql`: for each commit (its full id), the people
 * it names (its author first, then its co-authors), each with the account GitHub matched their
 * address to (`login` and a numeric `id`, which makes the picture's address) or `null` for none.
 * Synthetic accounts only.
 */
export function writeGitHubCommits(dir, commits) {
  mkdirSync(join(dir, "commits"), { recursive: true })
  for (const { id, people } of commits) {
    const nodes = people.map(({ email, account }) => ({
      email,
      user:
        account === null
          ? null
          : {
              login: account.login,
              avatarUrl: `https://avatars.githubusercontent.com/u/${account.id}?s=64&v=4`,
            },
    }))
    writeFileSync(join(dir, "commits", `${id}.json`), JSON.stringify({ authors: { nodes } }))
  }
}

/** The GraphQL requests gh was given so far (<dir>/graphql.in), each as sent. */
export function fakeGhRequests(text) {
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line))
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
