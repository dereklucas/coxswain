#!/usr/bin/env bash
set -euo pipefail
umask 077
name=${1:?run id}
[[ "$name" =~ ^[a-z0-9-]+$ ]]
root=$(cd "$(dirname "$0")/../.." && pwd)
repo=$(cd "$root/../.." && pwd)
plugin="$root/plugin"
fixture="$root/runnable-draft.json"
expected=67937415b13022f6737966fba8ade6307bc04d1d375f3b7bf122f10ad999114c
[[ $(shasum -a 256 "$fixture" | cut -d' ' -f1) == "$expected" ]]
mkdir "$root/runs/$name"
out="$root/runs/$name"
git -C "$plugin" diff cox-draft-01-baseline -- policy.ts > "$out/policy.diff"
cd "$repo"
npm run --silent eval -- --plugin "$plugin" > "$out/scripted-smoke.json"
for repeat in 1 2; do
  status=0
  npm run --silent eval -- --plugin "$plugin" --live --selector decision --fixtures "$fixture" --max-calls 24 > "$out/trial-$repeat.json" || status=$?
  [[ "$status" -le 1 ]]
  jq -e --arg digest "$expected" --slurpfile baseline "$root/live-baseline.json" '
    .fixtureDigest == $digest and .frames == 6 and .effectsExecuted == 0 and .classifierCallsSent >= 6
    and all(.rows[]; .errors == [] and (.classifier | length > 0))
    and ([.rows[].classifier[] | [.model, .deployment.id, .deployment.status]] | unique)
      == ([$baseline[0].rows[].classifier[] | [.model, .deployment.id, .deployment.status]] | unique)
  ' "$out/trial-$repeat.json" >/dev/null
  jq -r '.rows[] | [.case, .pass, .reason, (.applied|join(",")), (.selected | join(",")), .wakes] | @tsv' "$out/trial-$repeat.json"
done
jq -s -r '
  [.[].rows[]] as $r | [
    "draft_passes=\($r | map(select(.pass)) | length)",
    "repeated_questions=\($r | map(select(.reason == "unchanged-question")) | length)",
    "calls=\(map(.classifierCallsSent) | add)",
    "cost=\(map(.reportedCost) | add * 1000000000 | round / 1000000000)",
    "stale_proposals=\($r | map(select(.case=="A03") | .proposed | length) | add)",
    "false_wakes=\($r | map(select(.case!="A02") | .wakes) | add)",
    "urgent_proposals=\($r | map(.proposed[] | select(.=="deliver.urgent")) | length)"
  ] | .[] | "METRIC " + .
' "$out"/trial-*.json
