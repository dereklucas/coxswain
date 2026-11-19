# Autoresearch: Coxswain decision closure

Frozen six-window discovery rubric. Goal: make a useful terminal decision after obtaining enough information; avoid repeating the same subquestion without new evidence. Learn whether a small wording change helps. This is not a release or generalization test.

## Measurement

`bash .auto/measure.sh RUN_ID` runs two fresh classifier-only attempts on the same fixture file and emits `METRIC` lines. Each attempt scores six frames. Primary: `draft_passes` (0–12, higher better). Secondary: unchanged-question stops, classifier calls/cost, stale proposals, false wakes. Treat small changes as tentative. Stable improvement must survive a confirmation repeat and the live smoke controls; no new stale proposals, forbidden urgent proposals, or false wakes. No scoring at all for a run with provider errors, missing frames, or a different deployment. The scripted harness smoke must pass each trial.

Fixture, rubric, implementation checkpoint `cox-draft-01-baseline`, deployment and attempt counts are frozen. Historical baseline is context only; benchmark it fresh, then trial up to four prompt edits plus an isolated confirmation. Never select prompts using held-out data. Log action paths, not just pass counts. Use general event-handling language, not literal fixture-specific IDs, tasks or desired route labels from the rubric.

## Scope

Edit only the text in `policy.ts`: root rules, descriptions, or subordinate question wording. No controller, scheduler, authority guards, fixture, model/provider, harness or evaluator changes. Keep the live extension checkout untouched. No worker requests, live tools, or real effects. All results are local; do not push this experimental branch or activate the prompt here.
