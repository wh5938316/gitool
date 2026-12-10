import * as dispatch from "@/features/machines/dispatch"
import type { Here } from "@/features/machines/where"
import type { SessionOpened } from "@/lib/bindings/SessionOpened"

type Opener = (session: number) => Promise<SessionOpened>

let override: Opener | undefined

/**
 * "Open session": opens a session of this Mac where it was started, by the session's key (the
 * backend decides where, and makes the link or the terminal's command), and resolves with where
 * it went once it is handed over.
 */
export function openSession(here: Here, session: number): Promise<SessionOpened> {
  return override?.(session) ?? dispatch.sessionOpen(here, session)
}

/**
 * For the self-tests only: an app or a terminal would come up in front of whoever is at the
 * machine, so a check takes the request instead (the backend opens nothing in a self-test
 * either), or answers with a failure to picture it, and the rest of the click runs as usual.
 */
export function replaceSessionOpener(opener: Opener | undefined): void {
  override = opener
}
