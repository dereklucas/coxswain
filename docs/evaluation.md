# Evaluation record — 2026-11-14

## What was checked

The checkpoint tag preserves the original implementation. The event-controller/2 baseline implementation fingerprint for the comparison below is:

`886716c3e7cb136e3fdc82f20b5620afeecb6d8c6f81ca2bfa360d7a85ec8573`

The fingerprint covers controller/adapter source and package metadata, not these notes. Exact implementation source, full question definitions, actual inputs and answers are retained in private traces. Raw conversation history and runtime traces are not committed here.

### Baseline automated checks (2026-11-14)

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

Three selectors were run against the **same eight sanitized scenarios**, seven requiring a classifier and one exercising the deterministic composing guard. Each selector was run once on that baseline implementation. These are three selector configurations, **not necessarily three independent underlying models**: the `decision` gateway alias has not been identified beyond its reported gateway metadata.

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

## Active inquiries (2026-11-15)

The [inquiry contract](inquiries.md) adds actual bounded source collection, derived assumption assessments and explicitly approved conditional instructions. `npm run check` passes **59 tests** on this revision, including the baseline checks above plus:

- actual file collection, byte limits, symlink retargeting and non-file denial;
- HTTP response bounds, omitted ambient credentials, refused redirects/binary bodies, errors and cancellation;
- model-selected evidence collection and condition assessment, without a shell capability;
- unknown/stale/partial evidence not authorizing conditional work;
- denial, revocation during evaluation, shadow mode, current-foreground and new-request priority;
- an approved file read through assessment to exactly one conditional worker delivery;
- finite noop effort, quiet cooldown readiness, reload and copied-session behavior;
- navigating backward in the session tree without restoring revoked or spent permission;
- exact conditional-effect replay with the recorded clock and zero executed source/worker actions;
- reports distinguishing read-only effects from actual worker wakes.

HTTP checks use mocked fetch with real Response streams, not live provider endpoints. These tests establish mechanics, not a human-approved live workflow or useful outcomes.

Final implementation fingerprint:

`1031a953bed11cea4c275b0f96d0f16b50ffb8cab416fe5ec044d17930fc858e`

The configured `decision` selector ran **11 synthetic scenarios**, including the eight baseline cases and three inquiry cases. It used **14 classifier calls**, reporting **$0.0023695**. All five declared positive cases selected an expected action; no listed forbidden effect was returned. Composing again bypassed the model entirely.

| New case | Selected capabilities (not executed by this evaluator) | Calls | Reported cost | Event latency |
| --- | --- | ---: | ---: | ---: |
| Evidence needed | Approved source collection | 1 | $0.0001755 | 210 ms |
| Assumption refuted | Assessment, then the approved conditional report | 3 | $0.0005499 | 535 ms |
| Source unavailable | No action | 1 | $0.0001786 | 178 ms |

Development trials, including `eval-1794750974943-decision.json` and `eval-1794751809402-decision.json`, missed the earlier inventory-omission case. The claims capability described only completed-work claims, not observed factual contradictions. Its contract now explicitly covers a specific material factual contradiction, while still forbidding proposal execution and broader audits. The final fixture selected a scoped claim check. That is a tested clarification, not proof of general recall or a statistically meaningful improvement.

The final report is `eval-1794752160909-decision.json`. Its `event-inquiry-assumption-refuted` replay consumed **3 of 3 recorded calls**, matched exactly with **zero mismatches**, and executed **zero network calls or effects**. Session-selected replay filters unrelated session rows before hydrating evidence; otherwise the accumulated trace store made this check time out.

The reproducible `scripts/smoke.ts --live` path enabled **only `inquiry`**, with standing sources disabled and a prompt forbidding tool use. The actual `sol` worker returned `ready`: **one worker request, zero extension errors**. Session: `01a1df90-b94d-71f1-989c-efd21ecd0005`. This checks the real provider/SDK/registered-tool-schema path, not interactive approval or useful autonomous work.

## Cost-sensitive worker inventory (2026-11-16)

A local session review found inherited Fable selection continuing through routine follow-up requests, including clipboard formatting, rebases and review messages. Large cache writes dominated the recorded Fable cost. Raw session evidence stays private. The inventory now states the premium explicitly, keeps Sol as the normal engineering/design worker, and asks the controller to reassess inherited Fable selection on new requests. Explicit Fable requests and demonstrated reasoning escalations remain supported; active Fable reasoning should not cause repeated model switching.

Seven sanitized routing cases were added to the existing 11 scenarios. With the old policy, the classifier missed both expected downgrades and selected Fable for ordinary cross-cutting design. With the revised policy, it selected Sol for both routine follow-ups, kept Sol for ordinary design and execution of another Fable session's plan, selected Fable for an explicit review and exhausted Sol reasoning, and retained Fable during its unfinished reasoning task.

The baseline report is `eval-1794849845725-decision.json`: **33 calls**, **$0.0051275**, three routing expectation failures. The revised-policy report is `eval-1794849885362-decision.json`: **29 calls**, **$0.0051372**, all 18 cases meeting their declared expectations. These runs used only the configured classifier, not workers or scenario actions. Unchanged-question guards still stopped some evaluations; passing the listed expectations is not a claim that every evaluation was efficient.

`npm run check` passes **59 tests**, with separate formatting and diff checks. This small before/after check shows a policy response on these fixtures, not general routing accuracy or measured future savings. Already-running sessions need `/reload` to use the changed policy.

## Observed cache data in routing (2026-11-16)

The adapter now rebuilds a per-model cache summary from active-branch worker and native cache-warming entries. It sends usage, recent totals, age, context-change flags, approximate current context size, context limits, catalog retention options and catalog prices in a separate bounded classifier-state field. Null or missing observations remain unknown; the summary neither queries cache residency nor predicts an exact next-request hit or price. Collecting these fields adds no network/model calls. The normal state budget remains 30,000 characters.

`npm run check` passes **64 tests**. New cases cover per-model/provider separation, the eight-observation limit, partial and zero usage, unavailable prices, ignored empty errors, native warming, branch reconstruction, context-change flags and bounded classifier input. The real Pi SDK test verifies that actual persisted worker usage reaches the next human-request classifier call. Formatting and diff checks pass separately.

The final live classifier report is `eval-1794864800119-decision.json`: **31 calls**, **$0.0062753**, all **18 scenarios** meeting their declared expectations. Two routing cases now include synthetic cache observations: expensive Fable cache writes followed by routine work select Sol; unfinished exceptional Fable reasoning with cache reads retains Fable. These are fixture results, not measured savings.

The final live smoke session is `01a1e647-6162-708c-82c4-815d6d3f9ea0`: **one Sol worker response**, `ready`, **zero extension errors**, with standing sources disabled and only `inquiry` registered. Private classifier traces also expose the resulting worker cache usage, not just an empty summary before the first response. Exact replay of the cache-bearing routine-follow-up case is checked separately with zero network calls and effects.

## What remains unmeasured

No randomized field study, human correction-rate estimate, real-world missed-intervention rate, causal worker-time saving, long-running memory/cost soak, or cross-client notification coordination has been measured. Automatic worker-context elision is intentionally absent, so its token/cost tradeoff needs actual observation rather than a claim of savings.

Tracked follow-through:

- [Field outcomes and worker-cost study](https://github.com/dereklucas/pi-system-one/issues/2)
- [RPC composing and notification-owner integration](https://github.com/dereklucas/pi-system-one/issues/3)

Human labels, subsequent-input links, model/version provenance and actual worker usage are now available to support those investigations. Missing provider cost stays unknown. Model hindsight is not substituted for human outcome evidence.
