import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Controller } from "../src/controller.ts";
import { Journal } from "../src/journal.ts";
import { hash } from "../src/provenance.ts";

const [command = "report", argument, ...flags] = process.argv.slice(2);
const root =
  process.env.S1_TRACE_DIR ??
  join(homedir(), ".pi", "agent", "system-one", "traces");
const replaySession =
  command === "replay"
    ? flags.find((flag) => flag.startsWith("--session="))?.slice(10)
    : undefined;
const rows = Journal.read(root, replaySession);
const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return (
    sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? null
  );
};
if (command === "report") {
  const starts = rows.filter((r) => r.kind === "decision.start");
  const ends = rows.filter((r) => r.kind === "decision.end");
  const responses = rows.filter((r) => r.kind === "model.response");
  const worker = rows.filter((r) => r.kind === "worker.turn");
  const effects = rows.filter((r) => r.kind === "effect.applied");
  const feedback = rows.filter((r) => r.kind === "feedback.human");
  const totalCost = responses.reduce(
    (n, r) => n + (r.value.answer?.usage?.cost?.total ?? 0),
    0,
  );
  const latencies = ends.map((r) => r.value.elapsedMs).filter(Number.isFinite);
  console.log(
    JSON.stringify(
      {
        sessions: new Set(rows.map((r) => r.session)).size,
        decisionsStarted: starts.length,
        decisionsFinished: ends.length,
        modelCalls: rows.filter((r) => r.kind === "model.request").length,
        reportedClassifierCost: totalCost,
        unknownCostCalls:
          responses.filter(
            (r) => typeof r.value.answer?.usage?.cost?.total !== "number",
          ).length + rows.filter((r) => r.kind === "model.error").length,
        latencyMs: {
          median: percentile(latencies, 0.5),
          p95: percentile(latencies, 0.95),
        },
        effectsApplied: effects.length,
        effectsRejected: rows.filter((r) => r.kind === "effect.rejected")
          .length,
        shadowEffects: rows.filter((r) => r.kind === "effect.shadow").length,
        autonomousWakes: effects.filter(
          (r) => r.value.idle && r.value.woke === true,
        ).length,
        unknownWakeOutcomes: effects.filter(
          (r) => typeof r.value.woke !== "boolean",
        ).length,
        workerTurns: worker.length,
        workerReportedCost: worker.reduce(
          (sum, r) => sum + (r.value.usage?.cost?.total ?? 0),
          0,
        ),
        explicitHumanFeedback: feedback.map((r) => ({
          event: r.value.event,
          label: r.value.label,
        })),
        warning:
          "No accuracy or causal usefulness claim: human feedback is explicit; model assessments and synthetic fixtures are not outcomes. Different revisions/experiments may be pooled here.",
      },
      null,
      2,
    ),
  );
} else if (command === "events") {
  console.log(
    JSON.stringify(
      rows
        .filter((r) => r.kind === "decision.start")
        .map((r) => ({
          at: r.at,
          session: r.session,
          id: r.value.event.id,
          kind: r.value.event.kind,
          policy: r.value.policy,
        })),
      null,
      2,
    ),
  );
} else if (command === "replay") {
  const session = replaySession;
  const candidates = rows.filter(
    (r) =>
      r.kind === "decision.start" &&
      r.value.event?.id === argument &&
      (!session || r.session === session),
  );
  const start = candidates.at(-1);
  if (candidates.length > 1)
    console.error(
      `Using latest of ${candidates.length} matching decisions; select --session=<id> to disambiguate.`,
    );
  if (!start)
    throw new Error(`No decision ${argument}; run npm run trace -- events`);
  const requests = rows
    .filter(
      (r) =>
        r.session === start.session &&
        r.kind === "model.request" &&
        r.value.event === argument,
    )
    .map((r) => r.value);
  const responses = rows
    .filter(
      (r) =>
        r.session === start.session &&
        r.kind === "model.response" &&
        r.value.event === argument,
    )
    .map((r) => r.value);
  const errors = rows
    .filter(
      (r) =>
        r.session === start.session &&
        r.kind === "model.error" &&
        r.value.event === argument,
    )
    .map((r) => r.value);
  const expected = rows.find(
    (r) =>
      r.session === start.session &&
      r.kind === "decision.end" &&
      r.value.event === argument,
  )?.value;
  let cursor = 0;
  const mismatches: unknown[] = [];
  const criteria = requests[0]?.call.questions?.action.criteria ?? {};
  const models = Object.keys(criteria)
    .filter((k) => k.startsWith("consult."))
    .map((k) => k.slice(8));
  const actual = await new Controller({
    audit: { write() {} },
    models,
    selector: requests[0]?.call.model,
    limits: start.value.limits,
    now: () => start.value.evaluatedAt ?? start.value.event.at,
    classify: async (call) => {
      const request = requests[cursor++];
      if (!request || hash(call) !== hash(request.call)) {
        mismatches.push({
          ordinal: cursor,
          expected: request && hash(request.call),
          actual: hash(call),
        });
        throw new Error(
          "Policy, evidence or redaction differs; do not pretend this is exact replay.",
        );
      }
      const response = responses.find((r) => r.ordinal === request.ordinal);
      if (response) return response.answer;
      throw new Error(
        errors.find((r) => r.ordinal === request.ordinal)?.error ??
          "Recorded call never finished",
      );
    },
  }).run(start.value.event, start.value.snapshot);
  const match =
    !mismatches.length &&
    expected &&
    actual.reason === expected.reason &&
    hash(actual.effects) === hash(expected.effects) &&
    cursor === requests.length;
  console.log(
    JSON.stringify(
      {
        event: argument,
        session: start.session,
        implementation: start.value.implementation?.hash,
        exactMatch: !!match,
        recordedReason: expected?.reason,
        replayReason: actual.reason,
        callsConsumed: cursor,
        recordedCalls: requests.length,
        mismatches,
        effectsExecuted: 0,
        networkCalls: 0,
      },
      null,
      2,
    ),
  );
  if (!match) process.exitCode = 1;
} else if (command === "export") {
  const selected = rows.filter((r) => !argument || r.session === argument);
  console.log(
    JSON.stringify(
      flags.includes("--include-evidence")
        ? selected
        : selected.map(({ value, ...metadata }) => metadata),
      null,
      2,
    ),
  );
} else if (command === "prune") {
  const days = Number((argument ?? "--days=30").replace("--days=", ""));
  if (!Number.isFinite(days) || days < 1)
    throw new Error("Retention must be at least one day");
  const files = existsSync(root)
    ? readdirSync(root).filter((f) => f.includes(".jsonl"))
    : [];
  const expired = files.filter(
    (f) => Date.now() - statSync(join(root, f)).mtimeMs > days * 86_400_000,
  );
  const referenced = new Set<string>();
  for (const file of files.filter((f) => !expired.includes(f)))
    for (const line of readFileSync(join(root, file), "utf8")
      .split("\n")
      .filter(Boolean)) {
      try {
        referenced.add(JSON.parse(line).blob);
      } catch {
        /* Partial trailing row. */
      }
    }
  const visit = (value: any): void => {
    if (!value || typeof value !== "object") return;
    if (
      typeof value.$systemOneBlob === "string" &&
      !referenced.has(value.$systemOneBlob)
    ) {
      referenced.add(value.$systemOneBlob);
      visit(
        JSON.parse(
          readFileSync(
            join(root, "blobs", `${value.$systemOneBlob}.json`),
            "utf8",
          ),
        ),
      );
    } else for (const child of Object.values(value)) visit(child);
  };
  for (const digest of [...referenced])
    visit(
      JSON.parse(readFileSync(join(root, "blobs", `${digest}.json`), "utf8")),
    );
  const blobs = existsSync(join(root, "blobs"))
    ? readdirSync(join(root, "blobs")).filter(
        (f) => f.endsWith(".json") && !referenced.has(f.slice(0, -5)),
      )
    : [];
  const apply = flags.includes("--apply");
  if (apply) {
    for (const f of expired) unlinkSync(join(root, f));
    for (const f of blobs) unlinkSync(join(root, "blobs", f));
  }
  console.log(
    JSON.stringify(
      {
        dryRun: !apply,
        expiredSegments: expired.length,
        unreferencedBlobs: blobs.length,
        retentionDays: days,
        warning:
          "Run with Pi sessions stopped; pruning is not coordinated with concurrent journal writers. --apply permanently deletes local trace evidence.",
      },
      null,
      2,
    ),
  );
} else
  throw new Error(
    "Commands: report, events, replay <event-id>, export [session] [--include-evidence], prune --days=30 [--apply]",
  );
