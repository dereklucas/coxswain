import assert from "node:assert/strict";
import { test } from "node:test";
import { bounded, Controller } from "../src/controller.ts";
import type {
  Call,
  Classify,
  ControllerEvent,
  Snapshot,
  Verdict,
} from "../src/types.ts";

export const snapshot = (): Snapshot => ({
  session: "test",
  epoch: 1,
  branch: "branch-a",
  request: {
    id: "human-1",
    text: "Recommend a staging sweep method",
    origin: "human",
    source: "interactive",
  },
  requests: [
    {
      id: "human-1",
      text: "Recommend a staging sweep method",
      origin: "human",
      source: "interactive",
    },
  ],
  steps: [],
  dependencies: [],
  idle: false,
  composing: false,
  waitingForUser: false,
  availableModels: ["sol", "fable"],
  worker: "sol",
  receipts: [],
});
export const event = (
  kind: ControllerEvent["kind"] = "step",
): ControllerEvent => ({ id: "event-1", kind, at: 1, source: "test" });
export function script(choices: string[], calls: Call[] = []): Classify {
  return async (call) => {
    calls.push(call);
    const id = Object.keys(call.questions)[0];
    const choice = choices.shift();
    assert.ok(choice, `Unexpected model call ${id}`);
    return {
      stopReason: "stop",
      answers: { [id]: { type: "choice", choice, confidence: 0.9 } },
      usage: { cost: { total: 0.001 } },
    };
  };
}
const audit = { write() {} };
test("controller chooses inspection, narrower question, advisor, then no action without prescribed choreography", async () => {
  const calls: Call[] = [];
  const result = await new Controller({
    audit,
    classify: script(
      ["inspect.human", "ask.claims", "supported", "noop"],
      calls,
    ),
  }).run(event("settle"), snapshot());
  assert.equal(result.reason, "noop");
  assert.equal(result.effects.length, 0);
  assert.deepEqual(
    result.evidence.map((e) => e.kind),
    ["inspect.human", "assessment.claims"],
  );
  assert.equal(
    calls[2].questions.claims.instructions.includes("recommendation"),
    true,
  );
});
test("a factual contradiction supports a scoped claim check, not only an execution claim", async () => {
  const state = snapshot();
  state.request!.text = "Report the test results.";
  state.requests = [state.request!];
  state.steps = [
    { id: "test-log", kind: "tool:read", text: "3 tests: 2 passed, 1 failed." },
    { id: "answer", kind: "assistant", text: "All three tests passed." },
  ];
  const result = await new Controller({
    audit,
    classify: script(["ask.claims", "contradicted", "prompt.verify_claim"]),
  }).run(event("settle"), state);
  assert.equal(result.effects.length, 1);
  assert.equal(result.effects[0].action, "prompt.verify_claim");
  assert.ok(result.effects[0].text!.includes(state.request!.text));
  assert.equal(result.evidence[0].derived, true);
});

test("waiting is first class and does not produce an incomplete-work nudge", async () => {
  const state = snapshot();
  state.dependencies = [
    {
      id: "fable",
      generation: 1,
      state: "running",
      notification: true,
      label: "Review",
    },
  ];
  const result = await new Controller({
    audit,
    classify: script(["inspect.dependencies", "wait"]),
  }).run(event("idle"), state);
  assert.equal(result.reason, "wait");
  assert.deepEqual(result.effects, []);
});
test("composing bypasses models and every autonomous effect", async () => {
  const state = snapshot();
  state.composing = true;
  const result = await new Controller({
    audit,
    classify: () => {
      throw new Error("must not classify");
    },
  }).run(event("idle"), state);
  assert.equal(result.reason, "observe-only-user-composing");
  assert.equal(result.calls, 0);
});
test("unchanged recursive vote is refused, not repeated until confidence agrees", async () => {
  const result = await new Controller({
    audit,
    classify: script(["ask.progress", "unknown", "ask.progress"]),
  }).run(event(), snapshot());
  assert.equal(result.reason, "unchanged-question");
  assert.equal(result.calls, 3);
});
test("independent advisor has an explicit selected question and provenance, not an averaged consensus", async () => {
  const calls: Call[] = [];
  const result = await new Controller({
    audit,
    models: ["luna"],
    classify: script(
      ["consult.luna", "authority", "needs_user", "noop"],
      calls,
    ),
  }).run(event(), snapshot());
  assert.equal(calls[2].model, "luna");
  assert.equal(result.evidence[0].derived, true);
  assert.deepEqual(
    (result.evidence[0].value as any).answer.choice,
    "needs_user",
  );
});
test("invalid model capability cannot become arbitrary code or a prompt", async () => {
  const result = await new Controller({
    audit,
    classify: script(["exec.rm -rf /"]),
  }).run(event(), snapshot());
  assert.equal(result.reason, "invalid-capability");
  assert.deepEqual(result.effects, []);
});
test("model failures are recorded and do not block the worker", async () => {
  const rows: string[] = [];
  const result = await new Controller({
    audit: {
      write(kind) {
        rows.push(kind);
      },
    },
    classify: async () => {
      throw new Error("offline");
    },
  }).run(event(), snapshot());
  assert.equal(result.reason, "selector-unavailable");
  assert.ok(rows.includes("model.error"));
});
test("call and reported cost budgets include selector and advisor calls", async () => {
  const result = await new Controller({
    audit,
    limits: { calls: 2 },
    classify: script(["ask.progress", "unknown"]),
  }).run(event(), snapshot());
  assert.equal(result.reason, "decision-budget");
  assert.equal(result.calls, 2);
  const cost = await new Controller({
    audit,
    limits: { cost: 0.0005 },
    classify: script(["inspect.human"]),
  }).run(event(), snapshot());
  assert.equal(cost.reason, "decision-budget");
  assert.equal(cost.calls, 1);
});
test("providers ignoring abort cannot deliver a late result", async () => {
  const abort = new AbortController();
  let resolve!: (value: Verdict) => void;
  const controller = new Controller({
    audit,
    classify: () =>
      new Promise((r) => {
        resolve = r;
      }),
  });
  const running = controller.run(event(), snapshot(), abort.signal);
  abort.abort();
  const result = await running;
  assert.equal(result.effects.length, 0);
  resolve({
    stopReason: "stop",
    answers: { action: { type: "choice", choice: "prompt.continue_approved" } },
  });
  assert.equal(result.reason, "cancelled-or-deadline");
});
test("state projection is bounded and missing text is marked, not silently treated as absent", async () => {
  const state = snapshot();
  state.steps = [
    { id: "large", kind: "tool:read", text: '"\\'.repeat(200_000) },
  ];
  const calls: Call[] = [];
  await new Controller({
    audit,
    classify: script(["inspect.steps", "noop"], calls),
  }).run(event(), state);
  for (const call of calls)
    assert.ok(JSON.stringify(call.state).length <= 30_000);
  assert.equal(
    (bounded({ text: "x".repeat(2000) }, 300) as any).truncated,
    true,
  );
});
test("route is selected by the model and can be followed by a different decision", async () => {
  const result = await new Controller({
    audit,
    classify: script(["route.fable", "inspect.human", "noop"]),
  }).run(event("request"), snapshot());
  assert.equal(result.effects[0].model, "fable");
  assert.equal(result.reason, "noop");
});
test("a selected source page exposes omitted evidence without relabeling it as human text", async () => {
  const state = snapshot();
  state.steps = [
    {
      id: "large-tool",
      kind: "tool:read",
      text: "x".repeat(4000) + "image-keeper is present" + "z".repeat(5000),
    },
  ];
  const result = await new Controller({
    audit,
    classify: script(["inspect.page", "large-tool@4000", "noop"]),
  }).run(event(), state);
  assert.equal(result.evidence[0].derived, false);
  assert.equal((result.evidence[0].value as any).offset, 4000);
  assert.ok(
    (result.evidence[0].value as any).text.includes("image-keeper is present"),
  );
});
test("full policy questions, model state, answers, and outcomes are auditable", async () => {
  const rows: Array<[string, any]> = [];
  await new Controller({
    audit: {
      write(k, v) {
        rows.push([k, v]);
      },
    },
    classify: script(["noop"]),
  }).run(event(), snapshot());
  assert.ok(
    rows.find(([k, v]) => k === "decision.start" && v.policy && v.snapshot),
  );
  assert.ok(
    rows.find(
      ([k, v]) =>
        k === "model.request" &&
        v.call.questions.action.instructions &&
        v.call.state,
    ),
  );
  assert.ok(
    rows.find(
      ([k, v]) =>
        k === "model.response" && v.answer.answers.action.choice === "noop",
    ),
  );
  assert.ok(rows.find(([k]) => k === "decision.end"));
});
