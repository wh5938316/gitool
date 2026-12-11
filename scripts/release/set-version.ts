// Writes the app's version in every place it is kept (see version.ts), or checks that they agree.
//
//   node scripts/release/set-version.ts <version>    write it, e.g. 0.2.0
//   node scripts/release/set-version.ts --check      print the version; exit 1 when the places
//                                                    disagree or it is not MAJOR.MINOR.PATCH
//
// --root <folder> works on another copy of the repository's files (the tests use one). Run from
// anywhere; without --root the paths are the repository's. Committing the change is up to you:
// pushing it to main releases that version (see "Releases" in docs/development.md).
import { resolve } from "node:path"
import { parseArgs } from "node:util"

import { checkVersions, readVersions, root, setVersion } from "./version.ts"

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { check: { type: "boolean" }, root: { type: "string" } },
})
const at = values.root === undefined ? root : resolve(values.root)

if (values.check === true) {
  if (positionals.length > 0) throw new Error("--check takes no version")
  const checked = checkVersions(at)
  if (checked.version === null) {
    for (const problem of checked.problems) process.stderr.write(`${problem}\n`)
    process.exitCode = 1
  } else {
    process.stdout.write(`${checked.version}\n`)
  }
} else {
  const [version, ...rest] = positionals
  if (version === undefined || rest.length > 0)
    throw new Error("usage: node scripts/release/set-version.ts <version> | --check")
  const before = [...new Set(readVersions(at).map((reading) => reading.version))].join(", ")
  const changed = setVersion(version, at)
  process.stdout.write(
    changed.length === 0
      ? `already ${version} everywhere\n`
      : `${before} -> ${version}: ${changed.join(", ")}\n`
  )
}
