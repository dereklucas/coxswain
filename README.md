# Coxswain: a harness whose controller is a decision model

Today's harnesses are System Two all the way down. The generative model is
the controller: it picks the next tool, decides it's done, and decides when
to ask you. Every one of those control decisions costs a full generation and
comes back as prose, with no probability, no threshold, and no record you
can learn from. So harnesses only judge at a few checkpoints.

Decision models (Mammoth, Clef, Elephant; the gateway endpoint is literally
`/v1/systemone`) answer typed questions with calibrated probabilities in
about 0.3 s, for close to $0. That inverts the design. **The harness is a
layer of judgment that runs on every event, and generative models are
subroutines it calls to produce work.**

```
            ┌───────────────── Coxswain (decision models) ─────────────────┐
 message ──►│ which model? tier? kind? steps? clear? (ensemble)    │──► route the judges' model pick, cache-priced; log the ladder's
            │                                                              │    + "ask first" steer
 tool step ►│ stuck? drifting?            (single fast judge, async)       │──► escalate tier / refocus steer
 stopping  ►│ done? verified? waiting on user?   (ensemble)                │──► send back once
            └──────────────────────────────────────────────────────────────┘
                  every judgment + probabilities → judgments.jsonl
```

## What each judgment does

| When | Questions | Action |
|---|---|---|
| Every turn | — | The worker's system prompt gets a *work without waiting* section: assume, state it, keep going; ask only consequential, genuinely unclear questions. An ambiguous request is steered to proceed on the likely reading. |
| Each message | `tier`, `kind`, `model`, `correction`, `steps`, `clear` (Mammoth, Clef and Luna), given the task summary, the conversation, and `previous_model` | The judges' own `model` pick routes the work: the likeliest model in the catalog (mirrored from brightbot's `config/system_one/models.yml`) that the gateway serves and the thinking level allows. The tier-and-kind ladder is worked out beside it and logged on every route as `ladder`, next to `picked` and the `model` that did the work, so outcomes can compare the two; brightbot does the reverse. The ladder takes the highest tier the judges give at least 40% (brightbot uses 25% for unattended Jobs) and the first served model in that tier's list for the kind, then its general list. It stands in when the judges give no usable pick. A correction moves to the ladder's model one tier above the previous one (deep work stays deep), unless the pick is already there. A drop to a cheaper tier waits while the current model's cache is warm and staying costs less over the expected `steps` than rewriting the context into the cheaper model's cache (cache state comes from when each model's cache was last actually read or written, per the provider's usage). An unclear request is steered to proceed on the likely reading. |
| After each tool step | `stuck`, `drifting`, `steps_left` (the gateway's `decision` alias, off the critical path) | Stuck: the next request moves to the ladder's model one tier up, once per turn. Drifting: a `[Coxswain]` note on the next step. `steps_left` prices trimming. |
| Each request | `needed` per aged tool output over 2k chars (Mammoth, in parallel, off the critical path) | Outputs unlikely to be needed are sent as a stub. `session.jsonl` keeps the full output; the elision is a `coxswain-memory` custom entry, so it follows `/tree`. Applied when the cache is cold (the model's cache unused for longer than its TTL), the provider-reported context passes half the window, or the per-request saving over the watcher's `steps_left` beats the one-time cache rewrite. |
| Open `ask_user_question` | `pick` per question, `consequential` (ensemble) | Predictable, low-stakes answers are submitted after 30 s unless you answer first, through rpiv-ask-user-question's `rpiv:ask-user:answer` channel. |
| Each burst of a watched command's output, and its exit | `relevant`, `urgent`, `actionable` (Mammoth) | The `watch` tool runs a command in the background (CI checks, dev server, log tail, deploy). Output is grouped into bursts (2 s quiet, 30 s max), deduplicated (digits ignored, 10 min), and judged against the conversation. Noise is dropped; relevant events arrive with the next turn; urgent ones interrupt a running agent; an idle agent is woken for urgent or actionable events (6 per hour max). A relevant exit is always delivered now. |
| Standing feeds and delegated jobs | same as watched output | `~/.pi/agent/coxswain/sources/coxswain-source` prints one line per new event and nothing else. each Coxswain session starts `github` (notifications since start, plus check, review, and open/closed changes on your open PRs, every 60 s) and, in projects with `.beads/`, `beads` (issues changing status, assignee, or priority). For a delegated Brightbot job the agent watches `coxswain-source brightbot <job-id>` (events every 10 s, ends at terminal). The first poll is a baseline, so no backlog is replayed; source failures go to `sources.log`, not to the judge. |
| Idle 30 s after settling | `obvious_next`, `needs_user`, `consequential` (ensemble) | Useful work that needs no user and isn't consequential is started with a `[Coxswain]` message; at most three autonomous turns per real user message. |
| Before the agent stops | `done`, `verified`, `waiting_on_user` (ensemble), given the task summary, the evidence, and the running watchers | Not done, or claims without observed evidence: sent back. Ending on a question for the user, or stopping to wait on a watched process, is allowed; the idle tick picks up work that does not depend on the answer. Once per turn. Afterwards the snippets are refreshed. |
| When the agent stops, and at your next message | `right` per Coxswain action (ensemble), given the action, the steps before and after it, the task, and your reply if any | Labels every action for the track record (right at 65% or more, wrong at 35% or less, otherwise unsure and left out of the rates; a follow-up request is not evidence against an action): routes, escalations, steers, ticks, auto-answers, delivered events, letting the agent stop, and staying quiet on a drift reading of 30% or more. Labels made when the agent stops cover unattended runs (shutdown waits up to 10 s for them); your reply re-labels the same actions and supersedes them. `/coxswain` shows the latest label per action and counts by source (hindsight, reply, re-runs of elided output). |

All questions, thresholds, tiers and note texts live in **`policy.ts`**. The
agent is that file.

## Use it

```bash
pi --model coxswain/auto        # or /model → "Coxswain (decision-model harness)"
```

- The footer shows the latest judgment, for example
  `🧠 sol 61% · ladder fable → sol (732ms)`, or `ladder agrees` when both pick the same model.
- `[Coxswain]` notes appear in the transcript whenever a judgment steers
  the worker.
- `/coxswain` shows this session's judgments, routes, steers, escalations, and cost
  compared with an all-opus estimate, and how often the ladder agreed with the
  model that was routed.
- Every judgment is logged to `~/.pi/agent/coxswain/judgments.jsonl`.
- Every judgment's full inputs and answers go to `~/.pi/agent/coxswain/inputs.jsonl`, so a changed question or threshold can be replayed against real history. It holds conversation excerpts and commands; it stays local and is not rotated yet.
- Every decision-model call, failures included, is a `call` row in `judgments.jsonl` (kind, model, tokens, billed cost, ms) and is tagged for LiteLLM with `x-litellm-session-id` and `x-litellm-tags: coxswain,kind:<kind>`, so `/spend/logs` rows carry `session_id`. Each settled turn writes a `coxswain-usage` entry to the session: decision-model usage, plus worker cost actual and repriced at the top tier. `~/.pi/agent/coxswain/coxswain cost <sessionId>` prints decision cost by model and kind, and the routing saving.
- `/coxswain-replay <question> [--at 0.5] [--last 200]` re-runs the logged inputs that asked `<question>` against the current `policy.ts` (edit, `/reload`, replay) with the same models, 16 at a time. It reports how far probabilities moved, how many decisions flip across the threshold, and each flip with its ledger label (right, wrong, unlabeled).
- **Snippets** are short texts Coxswain keeps current for each session: `goal` (60 words), `summary` (aim under 100 words of natural prose), `waiting_for` (50: what outcomes would change what the agent does) and `status` (fewer than 10 words). They are stored as `coxswain-snippet` custom entries, so they follow `/tree` and restarts, and are never sent to the worker as turns. They are table entries in `policy.ts` (`SNIPPETS`): a gate question, a word cap and an update prompt. To add one, add an entry and a reader.
  - **Gate:** after each real user message, every 30 s during a run of tool steps, when the agent stops, when a watcher exits, and when an event is delivered to an idle agent (the event text counts as new activity), one Mammoth call asks every snippet "does this need an update?" against the current texts and only the new activity. Each yes fires a background Luna rewrite. Nothing waits on it except the done check, which waits for an in-flight update, and shutdown, which waits up to 15 s so a `pi -p` run or subagent leaves its snippets on disk.
  - **Readers:** every judge receives `task` (goal, summary, and waiting_for unless it says "Nothing."), plus the user's latest message verbatim. The event judge uses `waiting_for` to decide whether an event could change what the session does. `status` shows in the footer during a run and clears when the agent stops. `/summary` prints only the `summary` snippet; it also appears after 3 minutes of idle. `goal` and `waiting_for` stay internal for their readers.
  - Coxswain's own notes stay out of the conversation the judges and rewriters see, so a steer can't reinforce itself.
- The thinking level sets the budget: `low` never routes to a deep-tier model
  (opus, fable, astra), `medium`/`high` are balanced, and `xhigh` never routes
  to luna. A pick outside the budget is skipped for the next likeliest.
- Every hook is inactive unless `coxswain/auto` is the selected model.

## What testing showed (2026-10-28)

| Case | Judgment | Effect |
|---|---|---|
| "make it better" | clear 3%, judges split on work | luna asked "what should I improve?" for about $0.001 (before the fix, opus did it) |
| "add farewell(name)… don't run anything" | small_change 95% | luna; settle: done 97%, verified 83% |
| stuck loop (synthetic trail) / normal test iteration | stuck 0.67 / 0.15 | escalation only on the loop |

Decision-model context limits: Mammoth rejects prompts over 16k tokens
(`MAX_STATE_CHARS` keeps under it). Clef handles 64k but took 5 s at 39k
tokens. Luna-decisions handles 922k and took 0.7 s at 41k tokens. Confidence
fell as context grew, so states stay focused.

## Not done yet

- **Context curation.** Have Coxswain score transcript chunks for relevance,
  so the expensive model reads less. The natural place is compaction, which
  already invalidates the cache.
- **Threshold tuning from outcomes.** Every action gets a hindsight label, but
  nothing tunes thresholds from them yet (bead-i13y).
- **Runtime state is per process.** The turn id comes from the branch, but
  pending notes and the escalation flag don't survive a restart mid-turn.

## In Brightbot

[brightbot#541](https://github.com/brightsidehealth/brightbot/pull/541) adds
the same idea server-side: `Supervision::SystemOne` plus a durable
`system_one_judgments` record, used first as an opt-in screen in front of
proactive-channel evaluation Jobs. See `docs/system-one.md` there for the
roadmap: model per turn, done/verified for brain Jobs, standing-responsibility
triage, and ask-before-acting.
