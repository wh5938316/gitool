// Turns in-app updates on for the releases: writes the public key of the update signing key into
// src-tauri/tauri.release.conf.json (see "Releases" in docs/development.md for the whole procedure: the key
// pair, the two repository secrets, backing the private key up).
//
//   node scripts/release/enable-updates.ts <public key>
//       The key as `pnpm tauri signer generate` prints it (one line of base64). Checks that it is a
//       minisign public key, writes it with `requireSignedVersion` and
//       `bundle.createUpdaterArtifacts`, and prints its key id. Run again with another key to
//       replace it.
//   node scripts/release/enable-updates.ts --check
//       Says whether updates are on, and with which key id; exits 1 on a configuration that is
//       neither off nor validly on.
//
// `--root <folder>` reads and writes the configuration under another folder (for tests).
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"

import { RELEASE_CONFIG, enableUpdates, updatesOf } from "./updates.ts"
import { root as repositoryRoot } from "./version.ts"

const USAGE = "usage: node scripts/release/enable-updates.ts <public key> | --check"

function fail(message: string): never {
  process.stderr.write(`${message}\n`)
  process.exit(1)
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { check: { type: "boolean" }, root: { type: "string" } },
})
const file = join(values.root ?? repositoryRoot, RELEASE_CONFIG)
const text = readFileSync(file, "utf8")

if (values.check === true) {
  if (positionals.length > 0) fail(USAGE)
  const checked = updatesOf(JSON.parse(text))
  if ("problem" in checked) fail(`${RELEASE_CONFIG}: ${checked.problem}`)
  process.stdout.write(
    checked.updates.enabled
      ? `updates are on, key ${checked.updates.keyId}\n`
      : "updates are off (no public key)\n"
  )
} else {
  const [pubkey, ...rest] = positionals
  if (pubkey === undefined || rest.length > 0) fail(USAGE)
  let next: string
  try {
    next = enableUpdates(text, pubkey)
  } catch (error) {
    fail(`not changed: ${error instanceof Error ? error.message : String(error)}`)
  }
  writeFileSync(file, next)
  const checked = updatesOf(JSON.parse(next))
  const keyId = "updates" in checked && checked.updates.enabled ? checked.updates.keyId : "?"
  process.stdout.write(`updates are on in ${RELEASE_CONFIG}, key ${keyId}\n`)
}
