// In-app updates on the release side: whether the release build makes update files, the public key
// that turns them on, checking a signature the way the app's updater will, and the release's
// latest.json. Shared by scripts/release/enable-updates.ts (writes the key into the configuration),
// scripts/release/ci.ts (what the release workflow runs) and tests/release-updates.test.ts.
//
// Updates are on exactly when src-tauri/tauri.release.conf.json has `plugins.updater.pubkey`
// (with `bundle.createUpdaterArtifacts`): the build then also makes `gitool.app.tar.gz` and its
// signature, the release carries them and latest.json, and the app registers its updater. Without
// the key everything is as before: a disk image only.
//
// Signatures are minisign's (the Tauri CLI signs with it, the updater checks with the
// minisign-verify crate); the formats here follow that crate. Like version.ts this imports nothing
// from node_modules.
import { createHash, createPublicKey, verify } from "node:crypto"

import { changesOnly } from "./version.ts"

/** The release build's configuration, merged in with `--config`. */
export const RELEASE_CONFIG = "src-tauri/tauri.release.conf.json"

/** The one platform released: macOS on Apple silicon, in the updater's own naming. */
export const PLATFORM = "darwin-aarch64"

/** The repository secrets the build step signs with; no other secret is used anywhere. */
export const SIGNING_SECRETS = [
  "TAURI_SIGNING_PRIVATE_KEY",
  "TAURI_SIGNING_PRIVATE_KEY_PASSWORD",
] as const

/** What the build makes for updates, and what the release names it. */
export const BUILT_UPDATE = "target/release/bundle/macos/gitool.app.tar.gz"
export const updateFileOf = (version: string) => `gitool_${version}_aarch64.app.tar.gz`
export const diskImageOf = (version: string) => `gitool_${version}_aarch64.dmg`

/** The keys `plugins.updater` may hold; anything else (endpoints, the "dangerous" ones) is refused. */
const UPDATER_KEYS = ["pubkey", "requireSignedVersion"]

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const decodeBase64 = (text: string): Buffer | null => {
  const trimmed = text.trim()
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed) || trimmed.length % 4 !== 0) return null
  return Buffer.from(trimmed, "base64")
}

/** Ed25519 and its minisign variants: legacy (the message itself) and prehashed (its BLAKE2b). */
const LEGACY = "Ed"
const PREHASHED = "ED"

export type PublicKey = { keyId: string; key: Buffer }

/** The key id in a key or signature, as minisign prints it: its eight bytes reversed, in hex. */
const keyIdOf = (bytes: Uint8Array): string =>
  Buffer.from(bytes.subarray(2, 10).toReversed()).toString("hex").toUpperCase()

/**
 * The public key as Tauri writes it (`tauri signer generate` prints it, the config holds it): the
 * base64 of a minisign public key file, a comment line and the key line. Its key id is printed the
 * way minisign prints it (16 hex digits).
 */
export function parsePublicKey(pubkey: string): PublicKey | { problem: string } {
  const file = decodeBase64(pubkey)
  if (file === null) return { problem: "the public key is not base64" }
  const lines = file.toString("utf8").split("\n")
  const [comment, line] = lines
  if (comment === undefined || !comment.startsWith("untrusted comment:") || line === undefined)
    return { problem: "the public key is not a minisign public key (no comment line, key line)" }
  const bytes = decodeBase64(line)
  if (bytes?.length !== 42) return { problem: "the public key's key line is not 42 bytes" }
  const algorithm = bytes.subarray(0, 2).toString("latin1")
  if (algorithm !== LEGACY) return { problem: `the public key's algorithm is not Ed25519` }
  if (lines.slice(2).some((rest) => rest.trim() !== ""))
    return { problem: "the public key has more than two lines" }
  return {
    keyId: keyIdOf(bytes),
    key: Buffer.from(bytes.subarray(10, 42)),
  }
}

export type Signed = { trustedComment: string; signedVersion: string | null }

/**
 * Checks `signature` (the contents of a `.sig` file the Tauri CLI wrote: the base64 of a minisign
 * signature) over `data` with `pubkey`, as the app's updater does: the key ids match, the signature
 * over the data (or its BLAKE2b-512 hash) holds, and so does the global signature over the trusted
 * comment. Only then is the trusted comment read, and the version the CLI records in it.
 */
export function verifySignature(
  data: Uint8Array,
  signature: string,
  pubkey: string
): Signed | { problem: string } {
  const key = parsePublicKey(pubkey)
  if ("problem" in key) return key
  const file = decodeBase64(signature)
  if (file === null) return { problem: "the signature is not base64" }
  const [, line, trusted, global] = file.toString("utf8").split("\n")
  const bytes = decodeBase64(line ?? "")
  const globalBytes = decodeBase64(global ?? "")
  if (bytes?.length !== 74 || globalBytes?.length !== 64 || trusted === undefined)
    return { problem: "the signature is not a minisign signature" }
  if (!trusted.startsWith("trusted comment: "))
    return { problem: "the signature has no trusted comment" }
  const algorithm = bytes.subarray(0, 2).toString("latin1")
  if (algorithm !== LEGACY && algorithm !== PREHASHED)
    return { problem: "the signature's algorithm is not Ed25519" }
  const keyId = keyIdOf(bytes)
  if (keyId !== key.keyId)
    return { problem: `signed with key ${keyId}, not with the configured key ${key.keyId}` }
  const publicKey = createPublicKey({
    key: { kty: "OKP", crv: "Ed25519", x: key.key.toString("base64url") },
    format: "jwk",
  })
  const signed =
    algorithm === PREHASHED ? createHash("blake2b512").update(data).digest() : Buffer.from(data)
  const signatureBytes = bytes.subarray(10, 74)
  if (!verify(null, signed, publicKey, signatureBytes))
    return { problem: "the signature does not match the file" }
  const comment = trusted.slice("trusted comment: ".length)
  if (!verify(null, Buffer.concat([signatureBytes, Buffer.from(comment)]), publicKey, globalBytes))
    return { problem: "the signature's trusted comment is not signed" }
  const version = comment
    .split("\t")
    .find((field) => field.startsWith("version:"))
    ?.slice("version:".length)
  return { trustedComment: comment, signedVersion: version ?? null }
}

export type Updates = { enabled: false } | { enabled: true; pubkey: string; keyId: string }

/**
 * Whether a release configuration (parsed) turns updates on. Both keys or neither: a public key
 * without `bundle.createUpdaterArtifacts: true`, or the other way round, is a mistake, and so is
 * any updater setting but the key and `requireSignedVersion: true` (endpoints come from the
 * repository the app was built from, not from here).
 */
export function updatesOf(config: unknown): { updates: Updates } | { problem: string } {
  if (!isObject(config)) return { problem: "the configuration is not an object" }
  const bundle = isObject(config["bundle"]) ? config["bundle"] : {}
  const artifacts = bundle["createUpdaterArtifacts"]
  const plugins = config["plugins"]
  if (plugins === undefined && artifacts === undefined) return { updates: { enabled: false } }
  if (!isObject(plugins) || !isObject(plugins["updater"]))
    return { problem: "bundle.createUpdaterArtifacts or plugins is set without plugins.updater" }
  const extraPlugins = Object.keys(plugins).filter((name) => name !== "updater")
  if (extraPlugins.length > 0)
    return { problem: `plugins holds more than the updater: ${extraPlugins.join(", ")}` }
  const updater = plugins["updater"]
  const extra = Object.keys(updater).filter((name) => !UPDATER_KEYS.includes(name))
  if (extra.length > 0) return { problem: `plugins.updater holds ${extra.join(", ")}` }
  if (artifacts !== true)
    return { problem: "plugins.updater is set but bundle.createUpdaterArtifacts is not true" }
  if (updater["requireSignedVersion"] !== true)
    return { problem: "plugins.updater.requireSignedVersion must be true" }
  const pubkey = updater["pubkey"]
  if (typeof pubkey !== "string") return { problem: "plugins.updater.pubkey is not a string" }
  const parsed = parsePublicKey(pubkey)
  if ("problem" in parsed) return { problem: `plugins.updater.pubkey: ${parsed.problem}` }
  return { updates: { enabled: true, pubkey, keyId: parsed.keyId } }
}

/** `owner/name` of a GitHub repository, as `github.repository` gives it. */
export function isRepository(name: string): boolean {
  const [owner, repository, ...rest] = name.split("/")
  return (
    rest.length === 0 &&
    owner !== undefined &&
    repository !== undefined &&
    /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner) &&
    /^[A-Za-z0-9._-]{1,100}$/.test(repository) &&
    repository !== "." &&
    repository !== ".."
  )
}

/** Where a file of a published release is downloaded from. */
export function assetUrl(repository: string, tag: string, file: string): string {
  if (!isRepository(repository)) throw new Error(`${repository} is not owner/name`)
  return `https://github.com/${repository}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(file)}`
}

/**
 * The release's latest.json, in the updater's format: the version, the notes, when it was
 * published (RFC 3339) and, for the one platform, the update file's address and the contents of
 * its `.sig` file. The app reads it from `releases/latest/download/latest.json`. The notes are the
 * release page's description without its install steps (`changesOnly`): the app shows them in its
 * update dialog, to someone who has it installed.
 */
export function latestJson(release: {
  version: string
  notes: string
  pubDate: Date
  signature: string
  url: string
}): string {
  if (!release.url.startsWith("https://")) throw new Error(`${release.url} is not https`)
  if (Number.isNaN(release.pubDate.getTime())) throw new Error("the publication date is invalid")
  const manifest = {
    version: release.version,
    notes: changesOnly(release.notes),
    pub_date: release.pubDate.toISOString(),
    platforms: { [PLATFORM]: { signature: release.signature.trim(), url: release.url } },
  }
  return `${JSON.stringify(manifest, null, 2)}\n`
}

/**
 * The files of a release (`release`, as the GitHub API returns one) that are missing, still
 * uploading or of another size than the local `files`: empty when every one is up.
 */
export function assetProblems(
  release: unknown,
  files: ReadonlyArray<{ name: string; size: number }>
): Array<string> {
  const assets: ReadonlyArray<unknown> =
    isObject(release) && Array.isArray(release["assets"]) ? release["assets"] : []
  return files.flatMap((file) => {
    const asset = assets.find((each) => isObject(each) && each["name"] === file.name)
    if (!isObject(asset)) return [`${file.name} is not in the release`]
    if (asset["state"] !== "uploaded") return [`${file.name} is ${String(asset["state"])}`]
    if (asset["size"] !== file.size)
      return [`${file.name} is ${String(asset["size"])} bytes there, ${file.size} here`]
    return []
  })
}

/** JSON as oxfmt writes this repository's configuration files (see `formatJson`). */
const WIDTH = 100

/**
 * `value` as JSON the way the repository's formatter writes it: two spaces, objects one key per
 * line, an array of plain values on one line when that fits in 100 columns and one per line
 * otherwise. So a file this writes passes `pnpm format:check` unchanged.
 */
export function formatJson(value: unknown): string {
  const write = (item: unknown, indent: string, room: number): string => {
    if (Array.isArray(item)) {
      if (item.length === 0) return "[]"
      const plain = item.every((each) => !isObject(each) && !Array.isArray(each))
      const inline = `[${item.map((each) => JSON.stringify(each)).join(", ")}]`
      if (plain && inline.length <= room) return inline
      const inner = `${indent}  `
      return `[\n${item.map((each) => `${inner}${write(each, inner, WIDTH - inner.length - 1)}`).join(",\n")}\n${indent}]`
    }
    if (isObject(item)) {
      const entries = Object.entries(item)
      if (entries.length === 0) return "{}"
      const inner = `${indent}  `
      return `{\n${entries
        .map(([key, each]) => {
          const head = `${inner}${JSON.stringify(key)}: `
          return `${head}${write(each, inner, WIDTH - head.length - 1)}`
        })
        .join(",\n")}\n${indent}}`
    }
    return JSON.stringify(item)
  }
  return `${write(value, "", WIDTH)}\n`
}

/**
 * The release configuration `text` with updates turned on for `pubkey`: the key and
 * `requireSignedVersion` under `plugins.updater`, `bundle.createUpdaterArtifacts: true`. Throws
 * on a key that is not a minisign public key, or a configuration that is not one this writes.
 */
export function enableUpdates(text: string, pubkey: string): string {
  const key = parsePublicKey(pubkey.trim())
  if ("problem" in key) throw new Error(key.problem)
  const config: unknown = JSON.parse(text)
  if (!isObject(config) || !isObject(config["bundle"]))
    throw new Error(`${RELEASE_CONFIG} has no bundle section`)
  const next = {
    ...config,
    bundle: { ...config["bundle"], createUpdaterArtifacts: true },
    plugins: { updater: { pubkey: pubkey.trim(), requireSignedVersion: true } },
  }
  const checked = updatesOf(next)
  if ("problem" in checked) throw new Error(checked.problem)
  return formatJson(next)
}
