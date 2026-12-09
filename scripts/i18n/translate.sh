#!/bin/bash
# Has Codex (gpt-6.2-astra, high effort) translate one batch from export.ts, in a read-only
# sandbox whose working folder is a fresh `mktemp -d` (no name of a person or project in its
# path), without the user's Codex config, web search or a saved session. Audits the event
# stream, keeps a copy of everything sent and received in <keep-dir>, deletes the temporary
# folder.
#
#   scripts/i18n/translate.sh <batch.json> <keep-dir>
#
# Exit 0: <keep-dir>/out.json holds the answer, to be checked and merged by merge.ts.
# Exit 1: the run failed or is void (see <keep-dir>/audit.txt).
set -u
batch=$1
keep=$2
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$keep"

T=$(mktemp -d)
mkdir "$T/work"
node "$here/prompt.ts" "$batch" "$T" >/dev/null || exit 1

# The model and its effort, kept as written on the command line for the record (audit.txt): the
# model's own default effort is low, so the setting must not be lost.
model=(-m gpt-6.2-astra -c 'model_reasoning_effort="high"')
version=$(codex --version 2>&1)
start=$(date +%s)
cat "$T/prompt.md" "$T/source.json" | codex exec \
  "${model[@]}" \
  -c approval_policy='"never"' -c web_search='"disabled"' \
  -s read-only -C "$T/work" --skip-git-repo-check \
  --ephemeral --ignore-user-config --color never \
  --output-schema "$T/schema.json" -o "$T/out.json" \
  --json - >"$T/events.jsonl" 2>"$T/stderr.txt"
status=$?
end=$(date +%s)

for file in prompt.md source.json schema.json events.jsonl stderr.txt out.json; do
  [ -f "$T/$file" ] && cp "$T/$file" "$keep/$file"
done
{
  echo "codex: $version"
  printf 'model arguments:'
  printf ' %s' "${model[@]}"
  echo
  echo "codex exit: $status, seconds: $((end - start))"
  echo "turn.completed: $(grep '"type":"turn.completed"' "$T/events.jsonl" 2>/dev/null)"
  node "$here/audit.ts" "$T/events.jsonl"
} >"$keep/audit.txt" 2>&1
audited=$?
leftover=$(find "$T/work" -mindepth 1 | head -5)
[ -n "$leftover" ] && echo "VOID: the working folder is not empty" >>"$keep/audit.txt" && audited=1
rm -rf "$T"
cat "$keep/audit.txt"
[ "$status" = 0 ] && [ "$audited" = 0 ] && [ -s "$keep/out.json" ]
