// What the release workflow (.github/workflows/release.yml) runs. Needs only Node and git, and a
// checkout with every tag (`fetch-depth: 0`).
//
//   node scripts/release/ci.ts decide [--expect <version>]
//       Whether this commit is released (see `decide` in version.ts): reads the version from the
//       repository's files (all five places must agree) and the tags from `git tag`, prints the
//       answer and, under GitHub Actions, writes it as the step's outputs `action` (release or
//       skip), `version`, `tag` and `previous` (empty when nothing is released yet). Exits 1 on an
//       error, and when run by Actions on any ref but main. With --expect it also exits 1 unless
//       the answer is still "release <version>": a re-run of a later job uses the first decision,
//       and the tags may have moved since.
//       Also writes `updates` (true or false): whether the release configuration turns in-app
//       updates on (see updates.ts).
//   node scripts/release/ci.ts notes [<previous tag>]
//       The release's description, from the subjects of the commits since that tag (all of them
//       without one), then how to install it, to standard output.
//   node scripts/release/ci.ts stage --version <version> --out <folder>
//       After the build: copies the release's files into the folder under the names the release
//       gives them, the disk image and, when updates are on, the update file and its signature.
//       The signature is checked first, with the configured public key, as the app will check it,
//       and must carry this version: a build signed with another key than the one the app has
//       could never update anyone.
//   node scripts/release/ci.ts latest-json --version <version> --tag <tag> --notes-file <file>
//       --dir <folder>
//       Checks the update file's signature in the folder again and writes latest.json there, for
//       the repository GITHUB_REPOSITORY names; its notes are the file's without the install steps.
//   node scripts/release/ci.ts check-assets --dir <folder>
//       Reads a release (as the GitHub API returns it) from standard input and exits 1 unless
//       every file in the folder is in it, uploaded and of the same size.
//
// Runs locally too: without GITHUB_OUTPUT it only prints.
import { execFileSync } from "node:child_process"
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"

import {
  BUILT_UPDATE,
  RELEASE_CONFIG,
  assetProblems,
  assetUrl,
  diskImageOf,
  isRepository,
  latestJson,
  updateFileOf,
  updatesOf,
  verifySignature,
} from "./updates.ts"
import { checkVersions, decide, isReleaseVersion, releaseNotes, root } from "./version.ts"

const MAIN = "refs/heads/main"

function git(args: Array<string>): Array<string> {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter((line) => line !== "")
}

/** Ends the run with an error that Actions shows on the run's page. */
function fail(reason: string): never {
  process.stderr.write(`::error::${reason}\n`)
  process.exit(1)
}

/** Whether the release configuration turns updates on, and with which key. */
function updates() {
  const checked = updatesOf(JSON.parse(readFileSync(join(root, RELEASE_CONFIG), "utf8")))
  if ("problem" in checked) fail(`${RELEASE_CONFIG}: ${checked.problem}`)
  return checked.updates
}

function runDecide(expect: string | undefined) {
  const updatesOn = updates().enabled
  const checked = checkVersions(root)
  if (checked.version === null) fail(checked.problems.join("; "))
  const ref = process.env["GITHUB_REF"]
  if (ref !== undefined && ref !== MAIN) fail(`releases are made from main only, not ${ref}`)
  const decision = decide(checked.version, git(["tag", "--list"]))
  if (decision.action === "error") fail(decision.reason)
  if (expect !== undefined && (decision.action !== "release" || decision.version !== expect))
    fail(
      decision.action === "release"
        ? `this run was to release ${expect}, but the version is now ${decision.version}`
        : `this run was to release ${expect}, but now: ${decision.reason}`
    )
  process.stdout.write(
    decision.action === "release"
      ? `release ${decision.tag} (previous: ${decision.previous ?? "none"}; updates ${updatesOn ? "on" : "off"})\n`
      : `skip: ${decision.reason}\n`
  )
  const outputs = process.env["GITHUB_OUTPUT"]
  if (outputs !== undefined && outputs !== "")
    appendFileSync(
      outputs,
      [
        `action=${decision.action}`,
        `version=${decision.version}`,
        `tag=${decision.tag}`,
        `previous=${decision.action === "release" ? (decision.previous ?? "") : ""}`,
        `updates=${String(updatesOn)}`,
        "",
      ].join("\n")
    )
}

function runNotes(previous: string | undefined) {
  const since = previous === undefined || previous === "" ? null : previous
  if (since !== null && !(since.startsWith("v") && isReleaseVersion(since.slice(1))))
    fail(`${since} is not a release tag`)
  const range = since === null ? "HEAD" : `refs/tags/${since}..HEAD`
  process.stdout.write(releaseNotes(git(["log", "--no-merges", "--format=%s", range]), since))
}

/** Checks the update file at `file` against its `.sig` beside it; fails unless it is `version`'s. */
function checkSigned(file: string, version: string, pubkey: string) {
  for (const needed of [file, `${file}.sig`])
    if (!existsSync(needed)) fail(`${needed} is missing; updates are on, so the build makes it`)
  const signed = verifySignature(readFileSync(file), readFileSync(`${file}.sig`, "utf8"), pubkey)
  if ("problem" in signed) fail(`${file}: ${signed.problem}`)
  if (signed.signedVersion !== version)
    fail(`${file} is signed for version ${signed.signedVersion ?? "(none)"}, not ${version}`)
}

function runStage(version: string, out: string) {
  const config = updates()
  const image = join(root, "target/release/bundle/dmg", diskImageOf(version))
  if (!existsSync(image)) fail(`${image} is missing`)
  copyFileSync(image, join(out, diskImageOf(version)))
  if (config.enabled) {
    const built = join(root, BUILT_UPDATE)
    checkSigned(built, version, config.pubkey)
    copyFileSync(built, join(out, updateFileOf(version)))
    copyFileSync(`${built}.sig`, join(out, `${updateFileOf(version)}.sig`))
  }
  process.stdout.write(`${readdirSync(out).join("\n")}\n`)
}

function runLatestJson(version: string, tag: string, notesFile: string, dir: string) {
  const config = updates()
  if (!config.enabled) fail("updates are off; there is no latest.json to write")
  const repository = process.env["GITHUB_REPOSITORY"] ?? ""
  if (!isRepository(repository)) fail(`GITHUB_REPOSITORY is not owner/name: "${repository}"`)
  const file = join(dir, updateFileOf(version))
  checkSigned(file, version, config.pubkey)
  const manifest = latestJson({
    version,
    notes: readFileSync(notesFile, "utf8"),
    pubDate: new Date(),
    signature: readFileSync(`${file}.sig`, "utf8"),
    url: assetUrl(repository, tag, updateFileOf(version)),
  })
  process.stdout.write(manifest)
  writeFileSync(join(dir, "latest.json"), manifest, { flag: "wx" })
}

function runCheckAssets(dir: string) {
  const files = readdirSync(dir).map((name) => ({ name, size: statSync(join(dir, name)).size }))
  const problems = assetProblems(JSON.parse(readFileSync(0, "utf8")), files)
  if (problems.length > 0) fail(problems.join("; "))
  process.stdout.write(`all ${files.length} files are up\n`)
}

const USAGE =
  "usage: node scripts/release/ci.ts decide [--expect <version>] | notes [<previous tag>] | stage --version <version> --out <folder> | latest-json --version <version> --tag <tag> --notes-file <file> --dir <folder> | check-assets --dir <folder>"

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    expect: { type: "string" },
    version: { type: "string" },
    out: { type: "string" },
    tag: { type: "string" },
    "notes-file": { type: "string" },
    dir: { type: "string" },
  },
})
const [command, ...rest] = positionals
const given = Object.keys(values).toSorted().join(",")
const version = values.version ?? ""
if (command === "decide" && rest.length === 0 && (given === "" || given === "expect"))
  runDecide(values.expect)
else if (command === "notes" && rest.length <= 1 && given === "") runNotes(rest[0])
else if (command === "stage" && rest.length === 0 && given === "out,version")
  runStage(isReleaseVersion(version) ? version : fail(USAGE), values.out ?? fail(USAGE))
else if (command === "latest-json" && rest.length === 0 && given === "dir,notes-file,tag,version")
  runLatestJson(
    isReleaseVersion(version) ? version : fail(USAGE),
    values.tag ?? fail(USAGE),
    values["notes-file"] ?? fail(USAGE),
    values.dir ?? fail(USAGE)
  )
else if (command === "check-assets" && rest.length === 0 && given === "dir")
  runCheckAssets(values.dir ?? fail(USAGE))
else fail(USAGE)
