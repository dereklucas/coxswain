# Architecture and failure boundaries

## The decision loop

`Controller` accepts an immutable event/snapshot and returns proposed effects. Its only external capability is an injected classifier function; it cannot execute worker tools or call Pi. Every actual model call records its exact question definitions, projected state and raw result. Advisors see observations without prior model assessments so a second opinion is not merely a vote anchored on the first. The root controller sees all returned assessments, including disagreement.

Installed inspections and questions are selected from one action catalog. Selection is repeated after each observation. There is no special completion checker that must run at settle, no three-model vote that must run on a user turn, and no threshold that turns project incompleteness into autonomous work. Route choices can be followed by more inspection; a worker suggestion or event delivery ends that evaluation. Depth, call, time and reported-spend limits bound recursion. Repeating a question/model against unchanged independent evidence stops it even if another assessment changed.

The source snapshot is richer than the bounded classifier projection. Truncation is explicit and carries a digest; a tool result is not treated as empty because its middle was omitted. `inspect.page` selects a real source page. Very large output uses a bounded distributed page menu; the worker remains responsible for actual file/tool investigation when the needed bytes are not exposed by that menu.

## Host integration

`index.ts` is the Pi adapter. It obtains human requests and worker history from `getBranch()`, not projected user-role LLM messages or a different branch. Inquiry allowance and revocation read the full session history so tree navigation cannot rewind permission. Input hooks capture source and identity. An accepted-run receipt binds the actual user input before the triggering durable message exists: the real SDK test caught this lifecycle ordering, which a mock alone missed. Raw direct input remains the authority source even when Pi expands a prompt template. Extension input cannot be promoted into human authority, and ambiguous legacy attribution stays unknown.

A serial scheduler bounds pending work and coalesces routine steps. Input, activity, model selection, session switching and shutdown cancel superseded work. Worker-step changes advance the observation epoch so an older evaluation cannot apply a suggestion to newer work. Tree/session changes replace the controller owner and branch identity; asynchronous results and journals remain attached to their original owner. Stop and replacement generations reject late watcher output.

Every proposed effect is checked against current request identity, branch, epoch, activity, operation generation, attempted receipts and intervention budget immediately before delivery. A controller response never supplies fresh authority. Its installed worker suggestion explicitly preserves the actual human request and labels assessments as fallible. There is no synthetic answer on a user's behalf.

The virtual model routes actual requests. Continuations and retries stay on the physical model unless the controller chose a different worker. This avoids losing prompt caches just because a tool completed. Direct non-agent calls use the standard worker. Classifier failure does not prevent the worker from answering; it produces no new intervention and retains the existing/default worker.

## Delivery and process ownership

Ordinary event delivery is `nextTurn`, not a wake. A relevant actionable result can be selected for a follow-up/wake; urgent delivery can steer a running worker but still cannot override composing state. `hold` uses the same guarded, receipted, shadow-aware delivery path as ordinary delivery. There are no special-case unguarded `sendMessage` paths for held data.

Watcher commands come from the worker's normal authorized tool call, never from classifier text. Output is bounded and burst-grouped. Exit is an observation, not an urgency flag. A stopped watch cannot deliver, and an exited watch's reused OS PID is never signaled. Completed-watch retention is bounded; operation generations remain monotonic. A watch is not durable infrastructure: session shutdown stops its process group. The source adapters recover standing feeds on the next session.

Native subagents own their completion delivery and wake. This adapter records their state and restart projection but does not add a second completion notification. It cannot suppress another extension's independent delivery while the human types. Headless/RPC composing awareness requires host cooperation; no unsent text is available to infer it from.

## Receipts, crashes and budgets

An attempt receipt is appended to Pi before dispatch. Stable IDs bind the action to request/source progress; a repeated idle event with unchanged work does not create a different action ID. This offers at-most-once *attempts*, not atomic or exactly-once delivery. A crash after the receipt and before `sendMessage` can lose a suggestion. A dispatch error is logged and does not turn an optional supervisor suggestion into a failed human run.

The per-request intervention budget bounds unproductive self-activation, while an hourly idle-wake budget spans new requests. Ordinary non-waking evidence delivery does not consume these budgets. Receipts restore counts on the current branch. Forks intentionally inherit their branch's prior attempt history. Real provider cost can be unknown or delayed; dollar caps are best-effort after each response, with hard call/deadline bounds as the fallback, not invented zero-cost calls.

## Durable inquiries

`src/inquiries.ts` owns the assumption/question/source/outcome contract, approval-bound read locations, finite allowance and eligibility. The worker proposes; an explicit human command confirms. `gather`, `assess` and `act` are independently selected capabilities. The adapter performs bounded source IO, stores observed evidence separately from fallible classifier assessments, and dispatches only the exact approved conditional instruction. Inquiry-generated events cannot take the generic route/prompt/wake path around that instruction.

Visible proposals follow the active branch. Full-session custom-entry history determines their latest allowance and revocation. New sessions cannot inherit a grant. Reservations precede IO/model/delivery work; quiet cooldown checks do not repeatedly invoke a classifier without a ready candidate. Reload can resume an eligible plan, but no external daemon is installed.

The ordinary host remains the worker's enforcement boundary, not a prompt-shaped sandbox. [The full contract](inquiries.md) names readers, consent, expiry, freshness, foreground priority, unknown/partial evidence, crash semantics and what remains unverified.

## Instrumentation contract

`Journal` writes private content-addressed evidence and rotating index segments. Exact implementation source, exact installed and dynamically selected questions, actual model inputs, responses, errors, decisions, inspections, effects and usage are reproducible evidence. Known credentials are redacted before storage. This makes some secret-bearing histories deliberately non-exact for replay; the replay checker must report the mismatch, not claim success.

Stored trace source is data, never automatically evaluated. Replay executes the checked-out controller against recorded answers and rejects changed questions or inputs. It never starts workers or calls the network. Human feedback is an explicit label linked to an intervention. Subsequent user messages are linked observations, not automatically labeled corrections. Synthetic expected behavior and a model's opinion are not accuracy measurements.

Retention/garbage collection is explicit and dry-run by default. Stop sessions before applying it: pruning does not coordinate with live writers. Directory/file modes protect traces from ordinary other-user access, not from another process running as the same OS user. Redaction is not a guarantee that arbitrary prose contains no secrets.

## What the experiments can establish

Synthetic scenarios establish protocol compatibility, obvious behavioral distinctions and selected regression cases. Scripted tests establish race, provenance, budget and delivery mechanics. The actual Pi SDK test establishes real lifecycle ordering, routing and exactly one requested continuation. None establishes end-to-end usefulness on unseen human work.

A field evaluation must measure actual worker time/tokens/cost, human corrections, unnecessary activations, missed useful activations, authority/scope mistakes, and dependency waiting loops. Existing trace links support those analyses, but a causal claim needs a predeclared comparison and explicit human outcomes. Shadow proposals are counterfactual suggestions, not observed worker outcomes.
