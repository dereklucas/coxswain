# System One

An event-driven decision-model supervisor for Pi. Select **`s1/auto`**; a fast classifier decides where supervisory attention is useful, while generative workers do the work.

The unmodified original plugin is preserved at **`checkpoint/pre-event-controller`** (`8f717a8`). The experiment replaces fixed turn/watch/settle/idle question chains with a bounded decision loop. It is experimental, not a claim of improved real-world accuracy.

## What controls what

Pi emits a request, worker step, completion boundary, background event, or idle event. The decision model selects an installed capability:

- inspect direct human history, expanded steps, a selected output page, dependencies, receipts, or the event;
- ask a narrower progress, completion, claim, authority, ambiguity, next-step, or event question;
- select a question for an independent advisor, preserving disagreement rather than averaging it away;
- collect approved file/HTTPS evidence to test a consequential assumption, assess it, and select a human-approved conditional outcome;
- route the next worker request to an available catalog model;
- choose a bounded worker suggestion or deliver a background result;
- wait, hold for the next real turn, or do nothing.

There is **no mandatory inspect → assess → intervene sequence**. The same controller handles all events; capabilities are a library, not a workflow. Recursive calls must change evidence, question, or advisor. Repeated unchanged questions stop the evaluation. Models never get arbitrary shell execution, new permissions, or a way to answer as the human.

Code owns identity, actual input provenance, operation generations, cancellation, branch scope, at-most-once attempt receipts, and budgets. Models decide relevance and whether work can usefully proceed. A running feed does not mechanically forbid unrelated authorized work. A command exit is not inherently urgent, a proposal is not an execution claim, and an unfinished project is not permission to start something new.

## Assumptions, active investigation and conditional delegation

The worker can propose an `inquiry`: an assumption, why it matters, a question, exact evidence sources, finite effort, and optional answer-dependent instructions. `/s1 approve <id>` requires human confirmation of that exact scope. The controller then chooses when gathering is worth doing and whether the resulting evidence supports an approved outcome. It performs real bounded reads, not another generic “go investigate” nudge.

Request-scoped inquiries stop on a new human request; session-scoped inquiries can continue while the foreground worker is idle. Neither overrides composing. Allowances, observations, conditional attempts and revocation survive reload; tree navigation cannot rewind them, and a copied new session does not inherit spending permission. Noop evaluations spend a finite allowance too. This works while Pi is open, not as a daemon.

See [inquiry contracts, approval, examples and limits](docs/inquiries.md). Ordinary worker tools/permissions remain unchanged; conditional work is not a new sandbox.

## Typing is not idleness

Terminal input, nonempty editor drafts, blocking UI prompts, and a **15-second quiet grace period** suppress System One interventions and autonomous activation. Terminal device reports are not treated as keystrokes. Draft text and keystrokes are never recorded. Actual submission bypasses the quiet grace immediately.

Input changes cancel in-flight judgments. Every effect is checked again immediately before dispatch, including judgments that finished after typing began. Background output continues to be collected; bounded held output is reconsidered after activity subsides or supplied on the next real turn. System One also suppresses its urgent worker delivery while composing: **watch is not a safety-paging service**.

RPC clients must emit `system-one:user-activity` with `{ composing: true | false }` on Pi's extension event bus to expose *unsent* composing state. A server cannot discover an RPC client's unsent draft. Other extensions own their own notifications; System One does not intercept their delivery APIs.

## Install and operate

Requires Node 22+, Pi **1.5.2+**, and the configured LiteLLM provider with a classifier named `decision` and workers from `policy.ts`. Advisor models are used only if the controller selects one and it is installed. The gateway alias `decision` is not assumed to identify any particular underlying model.

```sh
npm ci --ignore-scripts
npm run check
```

Use the repository as the extension directory, **instead of loading it alongside the original plugin**:

```sh
# Preserve the existing live directory outside extensions first.
mkdir -p ~/.pi/agent/system-one/backups
mv ~/.pi/agent/extensions/system-one ~/.pi/agent/system-one/backups/pre-event-controller
ln -s /absolute/path/to/pi-system-one ~/.pi/agent/extensions/system-one
```

The backup destination must not already exist. Reload Pi or start a new session after changing the link. Source adapters stay at `~/.pi/agent/system-one/sources/s1-source`; the checkpoint contains their source in `companions/sources/`. The optional observed-cost CLI is `companions/system-one`. Runtime credentials, model catalogs, settings and transcripts do not belong in this repository.

- `/s1`: current mode, worker preference, activity state, dependencies, inquiries, latest decision and trace location.
- `inquiry { action: "propose", spec: ... }`: propose assumption-led fact-finding and optional conditional work; no collection or activation before approval.
- `/s1 inquiries`, `/s1 approve <id>`, `/s1 revoke <id>`: inspect, explicitly approve or stop an inquiry. Approval currently needs interactive Pi, not an unverified RPC assertion.
- `/s1 mode shadow`: record proposed controller effects without applying them. **Not a worker/tool sandbox.** Existing worker tool calls still run.
- `/s1 mode live`: normal operation; this is the default on a fresh branch. Mode choices persist on the active session branch across reloads.
- `/s1 feedback good|bad|neutral <reason>`: explicitly label the most recent intervention, or latest decision if none. Intervention identity survives reload. This is human feedback, not a model's inferred verdict.
- `watch { action: "start", command: "…", purpose: "…" }`: run an already-authorized background command. `stop` rejects late output; `list` exposes actual watcher state. Reusing an ID advances its generation.

GitHub and, in Beads workspaces, Beads feeds start with the selected virtual model. Native subagent lifecycle events update dependency state, but the native subagent owner retains its result delivery and wake. The controller does not send duplicate completion notifications.

Worker selection is cost-sensitive. Sol is the default for engineering, investigation and design. Fable is reserved for an explicit request to use it as the worker or a concrete reasoning problem Sol could not resolve. On a new request, the controller should return routine follow-up work to a cheaper worker rather than preserve an inherited Fable selection for its warm cache alone. This is model guidance, not a hard spending cap. Run `/reload` in each open session to load policy changes; already-running sessions keep their loaded policy until reloaded.

Routing receives a separate bounded `cache` summary from the active branch: latest usage and age per inventory model, totals for its last eight worker/cache-warming observations, approximate current context tokens, model context limits, catalog retention options and catalog USD rates per million tokens (including declared tiers). It is rebuilt from session entries, so reload and tree navigation do not mix abandoned branches or lose recorded warming. Prompt/context edits since a model's last use are flagged. Missing usage or prices remain unknown. These are observed costs and reuse signals, not a cache-residency query, an expiry timer, a next-request price quote or guaranteed savings. Collection makes no extra network or model calls.

Human request identity comes from actual input hooks and accepted-run receipts on the active session branch, not from compacted LLM-context user roles. Pi persists a triggering user message *after* `before_agent_start`, so that boundary binds its accepted input explicitly. Legacy unattributed user entries stay marked unknown and cannot authorize autonomous prompts. Summaries cannot become human messages merely because their projection uses the user role.

## Evidence and evaluation

Private local traces live under `~/.pi/agent/system-one/traces/` (directory `0700`, files `0600`). They include:

- actual events, operation identities, source-provenanced snapshots and the exact controller implementation;
- full questions and criteria, actual bounded model inputs, raw answers, model IDs, available provider metadata, failures, usage, latency, budgets and selected capabilities;
- inspections with source IDs and explicit truncation markers;
- proposed, rejected, shadowed and applied effects, stable attempt IDs, worker usage/settling, subsequent input links and explicit human labels.

Immutable source records, policies and implementation snapshots use content-addressed blobs rather than copying every old output into each log row. Segments rotate at 16 MiB. There is **no automatic deletion**: retention is an explicit operator action. Known credential formats and credential-named fields are redacted, but arbitrary prose can still contain secrets. Treat all traces as private conversation data. They are not uploaded by these tools. Classifier inputs still go to the configured model provider, as in the original plugin.

```sh
npm run trace -- report
npm run trace -- events
npm run trace -- replay <event-id> [--session=<session-id>]
npm run trace -- export <session-id>                  # metadata only
npm run trace -- export <session-id> --include-evidence # private full evidence
npm run trace -- prune --days=30                      # dry run
npm run trace -- prune --days=30 --apply               # sessions stopped first
```

Replay makes **zero network calls and executes zero worker effects**. It requires the current controller to issue the exact recorded questions and inputs; a changed policy, implementation behavior or redaction can make it fail. The captured implementation allows checking out/reconstructing the matching revision. Trace contents are never executed automatically. Interrupted network calls and incomplete trailing records are not fabricated as complete replays.

```sh
# Real classifier tokens, synthetic scenarios; never starts workers or applies effects.
npm run evaluate -- --live
npm run evaluate -- --live --selector=cloudflare/clef
npm run evaluate -- --live --selector=baseten/decision-models/baseten-mammoth-27b-latest
npm run evaluate -- --live --case=notified-async-wait
```

The evaluator loads only the LiteLLM provider extension through Pi's SDK, with no tools, no worker prompting, and explicit aggregate call/spend limits. `--provider-extension=/path/to/index.ts` selects a different installation path. Reports go to ignored `artifacts/`; exact evidence stays in private traces. Scenarios are **sanitized reconstructions**, not raw historical transcripts or human outcome measurements. See [the evaluation notes](docs/evaluation.md).

## Limits and intentional changes

- Normal evaluations have a 7-call / 7-depth / 12-second / $0.04 **reported** spend ceiling. A single call can overshoot the dollar ceiling; missing provider cost is explicitly unknown and the call/deadline limits remain authoritative.
- Self-activation loops are bounded to 5 interventions per human request and 8 idle wakes/hour. Ordinary non-waking event delivery does not consume wake budget. Attempt receipts survive the session branch and restart. A crash between receipt and delivery can lose a suggestion; delivery is not exactly once.
- Queues and held events are bounded and routine steps coalesce. This is a supervisor, not a lossless monitoring transport. Backpressure and repeated output can discard observations.
- Output inspections are bounded. Large tool results expose distributed selectable pages; this is not arbitrary file access or a guarantee that every byte fits in a classifier request. Missing content is marked, never reported as an absent fact.
- Old generated task snippets, automatic memory elision, synthetic human answers, probability progress meters, and model-as-ground-truth hindsight labels are not carried forward. Durable direct requests and auditable evidence replace them. Worker-context reduction is deliberately not mixed into this controller experiment; compare actual worker token/cost telemetry before reintroducing it.
- `/summary` and the old fixed-checkpoint replay command are not registered. The original implementation and comparison viewer remain available from the checkpoint tag; the viewer's third-party `marked.min.js` was never included.

## Development

```sh
npm run check          # types + controller, race, watcher, replay, adapter and real Pi SDK tests
npm run format:check
```

Tests do not use live credentials. Live evaluation is opt-in and never runs in CI. CI owns the clean-install gate. See [architecture and failure boundaries](docs/architecture.md), [the source checkpoint](docs/checkpoint.json), and [the original research](docs/research-2026-11-13.md).
