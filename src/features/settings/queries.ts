import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { queryKeys } from "@/features/repos/query"
import { t } from "@/i18n"
import { backend } from "@/lib/backend"
import type { PathSource } from "@/lib/bindings/PathSource"
import type { Tool } from "@/lib/bindings/Tool"
import type { ToolStatus } from "@/lib/bindings/ToolStatus"

/** How often to ask again while the login shell is being asked behind a remembered PATH. */
const WHILE_ASKING_MS = 1000

/** Whether PATH is remembered from an earlier launch and the shell is being asked again. */
export const askingAgain = (source: PathSource) =>
  source.kind === "remembered" && source.reason === null

/**
 * Where PATH came from and which git and gh are used. Resolved at startup (without a
 * remembered PATH the first answer waits for that) and changed only from Settings. The live
 * refresh invalidates it when the shell's answer replaces a remembered PATH; an answer equal
 * to the remembered one changes only where PATH is said to come from, which this picks up by
 * asking again every second until the shell has answered.
 */
export function useTools() {
  return useQuery({
    queryKey: queryKeys.tools,
    queryFn: backend.toolsInfo,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    refetchInterval: (query) => {
      const source = query.state.data?.pathSource
      return source !== undefined && askingAgain(source) ? WHILE_ASKING_MS : false
    },
  })
}

/** What the file watcher covers; refreshed every few seconds while it is shown. */
export function useWatchStatus() {
  return useQuery({
    queryKey: queryKeys.watchStatus,
    queryFn: backend.watchStatus,
    refetchInterval: 5000,
  })
}

/**
 * Chooses the path of a tool (null: look it up on PATH again). Everything read with git is
 * read again, since another git may answer differently.
 */
export function useSetToolPath() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ tool, path }: { tool: Tool; path: string | null }) =>
      backend.toolPathSet(tool, path),
    onSuccess: (report) => {
      client.setQueryData(queryKeys.tools, report)
      void client.invalidateQueries({ queryKey: ["repository"] })
      void client.invalidateQueries({ queryKey: ["location"] })
    },
  })
}

/** Whether a tool can be run. */
export const usable = (tool: ToolStatus) => tool.path !== null && tool.problem === null

/** "No git was found on the PATH from your login shell (/bin/zsh).", by where PATH came from. */
export function noGitOnPath(source: PathSource): string {
  if (source.kind === "loginShell")
    return t("settings.gitMissing.notFoundLoginShell", { shell: source.shell })
  if (source.kind === "remembered")
    return t("settings.gitMissing.notFoundRemembered", { shell: source.shell })
  if (source.kind === "fallback") return t("settings.gitMissing.notFoundFallback")
  return t("settings.gitMissing.notFoundInherited")
}
