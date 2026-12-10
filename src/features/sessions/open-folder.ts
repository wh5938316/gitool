import * as dispatch from "@/features/machines/dispatch"
import type { Here } from "@/features/machines/where"

type Opener = (session: number) => Promise<string>

let override: Opener | undefined

/**
 * Opens a session's folder in Finder, by the session's key on this Mac (the backend looks the
 * folder up), and resolves with the folder.
 */
export function openSessionFolder(here: Here, session: number): Promise<string> {
  return override?.(session) ?? dispatch.sessionOpenFolder(here, session)
}

/**
 * For the self-test only: a Finder window would come up in front of whoever is at the
 * machine, so the check takes the request instead (the backend opens nothing in a self-test
 * either), and the rest of the click runs as usual.
 */
export function replaceOpener(opener: Opener | undefined): void {
  override = opener
}
