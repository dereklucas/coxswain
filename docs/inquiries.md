# Assumptions, evidence and conditional delegation

System One can maintain an **inquiry**: a consequential assumption, a question
that could change the plan, exact evidence sources, and optional instructions for
particular answers. These are capabilities of the Pi extension, not Brightbot
Jobs, new OAuth connectors or a separate agent service.

For example:

> We keep a local filter workaround because we believe the upstream API cannot
> do this. Investigate this approved response file while I am away. If the evidence
> refutes that assumption, report the implication—or, if I explicitly delegate
> it, prepare a replacement patch. Do not deploy.

The worker proposes an inquiry with the `inquiry` tool. The decision controller
can choose source collection, assumption assessment, a conditional outcome,
another installed inspection or no action. There is no mandatory model-question
chain. Gathering and acting are different capabilities; a successful read alone
never launches the conditional work.

## One contract, three uses

- **Assumption challenger:** keep the assumption, its consequence and a
  discriminating question together. A classifier assessment is recorded as
  derived, not as an observed fact or a human conclusion.
- **Active information gathering:** choose an approved read because its answer
  could change the next step. The host performs the read; the classifier cannot
  invent a command or execute arbitrary tools.
- **Conditional delegation:** an outcome maps an accepted answer to the exact
  reporting or work instruction the human approved. An unknown answer cannot
  authorize an outcome. Work requires complete, successful source observations.

An inquiry without outcomes can collect and record evidence without waking a
worker. An outcome in `report` mode authorizes reporting, not repairs. An outcome
in `work` mode delegates the named instruction to the ordinary worker; it does
not widen the worker's existing host permissions.

## Propose, review, approve

The worker's tool takes `action: "propose"` and a `spec`. This TypeScript example
shows the shape; fill the real source path and deliberately choose the bounds:

```ts
const spec = {
  assumption: "The upstream API cannot perform the filter.",
  consequence: "If this is false, our local workaround may be unnecessary.",
  question: "What does the observed API response establish about this assumption?",
  criteria: {
    refuted: "The complete response explicitly says filterSupported is true.",
    supported: "The response explicitly rejects this filter.",
    unknown: "The evidence is missing, incomplete or ambiguous.",
  },
  sources: [{ kind: "file", path: "/absolute/path/filter-response.json" }],
  outcomes: {
    refuted: {
      mode: "report",
      instruction: "Explain the source-backed result and its implication. Do not change code.",
    },
  },
  scope: "session",
  investigations: 2,
  evaluations: 8,
  activations: 1,
  intervalSeconds: 300,
  expires: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
};
```

The tool returns an ID and `/s1 approve <id>`. Only that command's interactive
human confirmation approves the exact proposal. The confirmation includes its
sources, resolved file locations, outcomes and finite allowance. A proposal,
source payload, classifier answer or copied human-looking text cannot approve
it. The tool has no approval action.

- `/s1 inquiries` shows the active branch's inquiries, evidence and spent bounds.
- `/s1 approve <id>` reviews and approves one unapproved proposal.
- `/s1 revoke <id>` stops future collection and outcomes and cancels an in-flight
  decision or collection. An upstream request already sent cannot be unsent.
- `inquiry { action: "list" }` gives the worker the durable records.
- `inquiry { action: "retire", id: "…" }` withdraws an unapproved proposal only.

Approval currently requires Pi's interactive confirmation UI. RPC approval needs
a trusted client integration; it is not inferred from a chat message or a model's
claim that the human approved something.

## Scope and foreground priority

`request` scope stops being eligible when a different actual human request
arrives. `session` scope can outlive individual requests, but only collects and
activates while the foreground worker is idle. Neither scope can collect during
composing, a blocking human prompt or the quiet grace. An explicit user-request
boundary never starts an inquiry probe in place of the user's submitted work.

Records survive reload and session resume. Visible proposals follow the active
branch, but allowances and revocation use the full session history: navigating
backward in the tree cannot restore spent permission. A copied **new session**
does not inherit spending authority. Changing workspace also stops eligibility.
The session must still be open; this does not install a daemon or run while Pi
is closed.

## Installed readers and their limits

- `file`: an exact absolute path. Approval resolves its location; retargeting the
  named symlink requires a new proposal. Only ordinary files are read, not
  directories, devices or pipes. This is not a sandbox against a hostile host.
- `https`: an exact HTTPS URL, textual response only. No redirects, cookies,
  ambient authorization headers or credential vending. User-info and known
  credential-bearing query fields are rejected. Authenticated OAuth/MCP reads
  remain worker tools; this feature does not silently acquire their authority.

Each investigation collects at most four sources, up to **6,000 bytes each**,
under a ten-second wait deadline. An uninterruptible file operation may finish later; its late result is not accepted. Content, source identity, capture time, captured-text
digest and truncation are recorded. The digest is of the captured observation,
not a claim to hash an entire truncated resource. A failed read is an error, not
negative evidence. A partial read cannot trigger a `work` outcome.

Classifier projections are bounded too. Missing or truncated evidence must remain
unknown rather than proving absence. Source contents go to the configured
classifier and private session/trace storage: approve sources suitable for that
provider, not credential files or data you cannot release to it. Redaction is
not a guarantee against secrets embedded in arbitrary prose.

Observations can authorize an outcome only within the shorter of the approved
interval and **60 seconds**. This is a freshness bound, not an atomic transaction
with the upstream system. Name the relevant object/revision in the question and
instruction. The worker must recheck consequential preconditions before a real
mutation; this extension is not a replacement for the target's authorization or
concurrency controls.

## Finite effort, including doing nothing

An approval bounds investigations (at most 24), controller evaluations (at most
96), worker activations (at most 5), minimum investigation interval (30 seconds to
one day), and expiry (within seven days). Up to 24 live proposals fit on a branch.
Each controller evaluation retains the ordinary seven-call, twelve-second and
$0.04 **reported-cost** limits. Single-call cost overshoot and unreported cost
remain possible; worker token/cost limits remain the ordinary host's concern.

An evaluation allowance is reserved before model work. Noop, failure and shadow
evaluations consume it when that inquiry was an actionable candidate. A shared
root decision can consider several candidates; this is a count of opportunities,
not an attribution of the whole classifier bill to each candidate. Quiet timer
checks with no ready inquiry do not keep calling a model. The timer is normally
45 seconds; an interval is a minimum spacing, not a delivery-time guarantee.

Source attempts and conditional activations are also reserved durably before IO
or delivery. A crash can lose an attempt or a worker prompt; it cannot replay that
same observation's activation or restore the allowance by navigating the tree. Successful observation identity follows source content, not the poll attempt: re-reading unchanged bytes cannot launch the same conditional work again.
No code renews its own approval. A new allowance needs a new reviewed proposal.
Shadow mode records proposed collection/actions but does not collect or activate;
its actual model decisions still spend evaluation allowance.

## Evidence, tests and nonclaims

Traces capture proposals, explicit approvals, observations, assessments, rejected
and attempted effects, source/worker activity and the exact implementation.
Replay uses the recorded evaluation clock: freshness decisions must not silently
change when replay runs next week. Replay performs no source IO, network calls or
worker actions. Read-only effects are not counted as worker wakes in reports.

Tests exercise actual bounded local reads, HTTP stream bounds, errors, symlink
retargeting, denial, shadow mode, stale/unknown evidence, foreground priority,
finite noop effort, revocation during evaluation, session/tree restoration, and
the complete collection → assessment → conditional-worker-delivery path. Live
classifier scenarios remain synthetic fixtures, not measurements of usefulness.
Normal-use human labels, missed opportunities, costs and scope mistakes still
need field evaluation.
