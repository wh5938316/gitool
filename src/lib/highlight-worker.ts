// The diff highlighter's worker: the library's own worker script, after the watch that tells
// the page of content security policy violations in it (worker-policy-watch.ts). Modules are
// run in the order they are imported, so the watch listens before the library's code runs.
// oxlint-disable-next-line import/no-unassigned-import -- run for its listener, first
import "@/lib/worker-policy-watch"
// oxlint-disable-next-line import/no-unassigned-import -- the library's worker sets itself up when run
import "@pierre/diffs/worker/worker.js"
