# Evaluation record — 2026-11-14

## What was checked

The checkpoint tag preserves the original implementation. The final event-controller implementation fingerprint for this run is:

`886716c3e7cb136e3fdc82f20b5620afeecb6d8c6f81ca2bfa360d7a85ec8573`

The fingerprint covers controller/adapter source and package metadata, not these notes. Exact implementation source, full question definitions, actual inputs and answers are retained in private traces. Raw conversation history and runtime traces are not committed here.

### Automated checks

`npm run check`: **37 tests pass**, including:

- normal file-based TypeScript extension loading, actual Pi SDK routing and input persistence ordering, not only mocked callbacks;
- a completion suggestion causing exactly one real SDK continuation;
- no human-authority promotion from custom compaction, extension messages, or ambiguous identical input;
- typing/draft/quiet-period behavior, immediate submission and terminal protocol reports;
- a classifier finishing after typing starts;
- request/branch supersession, stopped/replaced operations and attempted-effect deduplication;
- a legitimate running feed not forbidding unrelated authorized independent work;
- repeated-vote, depth/call/reported-cost bounds, failed and abort-ignoring providers;
- private journal permissions, redaction, content-addressed evidence and zero-network replay;
- a real background process result with operation identity and nonurgent exit;
- shadow mode not leaking held output through an unguarded delivery path, with mode and feedback identity preserved across reload;
- bounded state projections and a selected source page exposing omitted evidence.

`npm run format:check`, `git diff --check`, and Python compilation of the companion scripts are separate gates. CI repeats clean installation and automated checks without live credentials.

## Live classifier comparison

Three selectors were run against the **same eight sanitized scenarios**, seven requiring a classifier and one exercising the deterministic composing guard. Each selector was run once on the final implementation. These are three selector configurations, **not necessarily three independent underlying models**: the `decision` gateway alias has not been identified beyond its reported gateway metadata.

| Selector | Classifier calls | Reported cost | Median event latency, excluding composing bypass | Slowest event |
| --- | ---: | ---: | ---: | ---: |
| `decision` | 7 | $0.00115510 | 172 ms | 389 ms |
| `cloudflare/clef` | 9 | $0.00367584 | 614 ms | 1,651 ms |
| `baseten/decision-models/baseten-mammoth-27b-latest` | 7 | $0.00115510 | 182 ms | 390 ms |

All three selected one of the declared useful suggestions in the three positive cases: latest-request refocus, omitted image-keeper inventory, and a specific authorized pagination fix/test next step. No listed forbidden intervention was proposed in the five negative/guard cases: proposal-not-execution, notified waiting, finished work, composing, and nonurgent command exit.

The composing case made **zero model calls**. That is a harness result, not classifier accuracy. Clef selected an unchanged subordinate question on the proposal case; the recursion guard stopped it after three calls without intervening. This is additional cost and a concrete guard exercise, not a clean one-call model success. Nonurgent exit produced ordinary next-turn evidence, never an urgent interruption.

Private report names:

- `eval-1794674697821-decision.json`
- `eval-1794674701077-cloudflare-clef.json`
- `eval-1794674708186-baseten-decision-models-baseten-mammoth-27b-latest.json`

These small, deliberately clear fixtures do **not** establish general accuracy, correct authorization on arbitrary work, or reduced worker cost. They reconstruct distinctions from the historical review; they do not reproduce the original full historical prompts, which were not recorded then. Earlier development trials also exist locally, but the table uses only this final implementation run.

## Live worker smoke

An isolated SDK session loaded **only** the LiteLLM provider and the new System One extension. Tools and standing feeds were disabled. The actual classifier and a real generative worker were used.

- Session: `01a1daf2-dc80-7173-a522-f4e650124280`
- Actual dispatched worker: `sol`
- Requested output: the single word `ready`
- Observed output: `ready`
- Worker requests: **1**
- Extension errors: **0**
- Active tools: **0**

This proves the real provider/virtual-model/lifecycle path boots and settles for a small request. It does not prove a complex human workflow or physical-terminal composing behavior. The SDK test and activity/race tests cover separate mechanics; no claim is made that a human UI was driven here.

## Replay evidence

The final recorded `event-latest-request-not-stale-task` in session `eval-1794674708186-baseten-decision-models-baseten-mammoth-27b-latest` replayed with an exact question/input/effect match:

- recorded calls consumed: **1 of 1**;
- input/policy mismatches: **0**;
- network calls: **0**;
- effects executed: **0**.

An earlier trace made before a policy change correctly failed the exact-input check. Replay does not silently treat changed prompts as the old experiment. Use `--session=<id>` when synthetic event IDs recur in multiple evaluator runs.

## What remains unmeasured

No randomized field study, human correction-rate estimate, real-world missed-intervention rate, causal worker-time saving, long-running memory/cost soak, or cross-client notification coordination has been measured. Automatic worker-context elision is intentionally absent, so its token/cost tradeoff needs actual observation rather than a claim of savings.

Tracked follow-through:

- [Field outcomes and worker-cost study](https://github.com/dereklucas/pi-system-one/issues/2)
- [RPC composing and notification-owner integration](https://github.com/dereklucas/pi-system-one/issues/3)

Human labels, subsequent-input links, model/version provenance and actual worker usage are now available to support those investigations. Missing provider cost stays unknown. Model hindsight is not substituted for human outcome evidence.
