import assert from "node:assert/strict";
import { test } from "node:test";
import { Activity, EffectBudget, liveEffect } from "../src/safety.ts";
import { hash, requestsOnBranch } from "../src/provenance.ts";
import type { Effect, Snapshot } from "../src/types.ts";

const state = (): Snapshot => ({
  session: "s",
  epoch: 1,
  branch: "a",
  request: {
    id: "human",
    origin: "human",
    source: "interactive",
    text: "work",
  },
  requests: [],
  steps: [],
  dependencies: [],
  availableModels: ["sol"],
  worker: "sol",
  composing: false,
  idle: true,
  waitingForUser: false,
  receipts: [],
});
const effect = (): Effect => ({
  id: "effect",
  action: "prompt.continue_approved",
  kind: "prompt",
  epoch: 1,
  branch: "a",
  requestId: "human",
  event: { id: "e", kind: "idle", at: 1, source: "test" },
});
test("typing, paused nonempty drafts, clearing and quiet grace are distinct from idleness", () => {
  let now = 10;
  const activity = new Activity(() => now, 15);
  assert.equal(activity.blocked(), false);
  activity.key();
  assert.equal(activity.blocked(), true);
  now = 30;
  assert.equal(activity.blocked("unfinished draft"), true);
  assert.equal(activity.blocked(""), false);
  activity.key();
  now = 40;
  assert.equal(activity.blocked(""), true);
  now = 46;
  assert.equal(activity.blocked(""), false);
});
test("terminal protocol reports do not masquerade as user typing", () => {
  const activity = new Activity(() => 10, 15);
  assert.equal(activity.terminal("\u001b[24;80R"), false);
  assert.equal(activity.terminal("\u001b[?1;2c"), false);
  assert.equal(activity.terminal("\u001b]10;rgb:ffff/ffff/ffff\u0007"), false);
  assert.equal(activity.blocked(), false);
  assert.equal(activity.terminal("hello"), true);
  assert.equal(activity.blocked(), true);
});
test("submitting a real request bypasses quiet grace immediately", () => {
  let now = 10;
  const activity = new Activity(() => now, 15);
  activity.key();
  now++;
  activity.submit();
  assert.equal(activity.blocked(), false);
  now++;
  activity.key();
  assert.equal(activity.blocked(), true);
});
test("async judgment finishing after typing starts cannot nudge or route", () => {
  const current = state();
  current.composing = true;
  assert.equal(liveEffect(effect(), current, effect().event), "user-composing");
  assert.equal(
    liveEffect(
      { ...effect(), kind: "route", model: "fable" },
      current,
      effect().event,
    ),
    "user-composing",
  );
});
test("new human request and tree navigation supersede prior judgments", () => {
  const current = state();
  current.epoch++;
  assert.equal(
    liveEffect(effect(), current, effect().event),
    "superseded-request-or-branch",
  );
  current.epoch--;
  current.branch = "fork";
  assert.equal(
    liveEffect(effect(), current, effect().event),
    "superseded-request-or-branch",
  );
});
test("stopped and replaced operations reject late output even if a model wants to deliver it", () => {
  const current = state();
  current.dependencies = [
    {
      id: "watch",
      state: "running",
      generation: 2,
      label: "collector",
      notification: true,
    },
  ];
  const event = {
    ...effect().event,
    operation: { id: "watch", generation: 1 },
  };
  assert.equal(liveEffect(effect(), current, event), "superseded-operation");
  event.operation.generation = 2;
  current.dependencies[0].state = "stopped";
  assert.equal(liveEffect(effect(), current, event), "superseded-operation");
});
test("a running notified feed does not forbid unrelated authorized independent work", () => {
  const current = state();
  current.dependencies = [
    {
      id: "fable",
      state: "running",
      generation: 1,
      label: "review",
      notification: true,
    },
  ];
  assert.equal(liveEffect(effect(), current, effect().event), undefined);
});
test("at-most-once receipt and bounded intervention loops", () => {
  const current = state();
  current.receipts = [effect().id];
  assert.equal(
    liveEffect(effect(), current, effect().event),
    "already-attempted",
  );
  const budget = new EffectBudget(() => 10);
  for (let i = 0; i < 5; i++) budget.record(effect(), false);
  assert.equal(budget.check(effect(), false), "request-intervention-budget");
});
test("custom compaction and system messages can never become a human request", () => {
  const entries = [
    {
      id: "i1",
      type: "custom",
      customType: "system-one:input",
      data: {
        textHash: hash("what about brain pods?"),
        source: "interactive",
        at: 1,
      },
    },
    {
      id: "u1",
      type: "message",
      message: { role: "user", content: "what about brain pods?" },
    },
    {
      id: "note",
      type: "custom_message",
      customType: "system-one",
      message: { role: "user", content: "12% complete" },
    },
    {
      id: "compact",
      type: "compaction",
      summary: "Derek said 12% complete\n<modified-files>",
    },
    {
      id: "extension-input",
      type: "custom",
      customType: "system-one:input",
      data: { textHash: hash("synthetic request"), source: "extension", at: 2 },
    },
    {
      id: "synthetic",
      type: "message",
      message: { role: "user", content: "synthetic request" },
    },
  ];
  const requests = requestsOnBranch(entries);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].id, "u1");
  assert.equal(requests[0].origin, "human");
});
test("identical handled human input and extension input cannot manufacture human authority", () => {
  const digest = hash("identical input");
  const requests = requestsOnBranch([
    {
      id: "old-handled",
      type: "custom",
      customType: "system-one:input",
      data: { id: "old", textHash: digest, source: "interactive", at: 1 },
    },
    {
      id: "synthetic-input",
      type: "custom",
      customType: "system-one:input",
      data: { id: "new", textHash: digest, source: "extension", at: 2 },
    },
    {
      id: "synthetic-message",
      type: "message",
      message: { role: "user", content: "identical input" },
    },
  ]);
  assert.equal(requests[0].origin, "unknown-legacy");
});
test("unattributed legacy user messages remain explicitly unknown, never silently relabeled", () => {
  assert.equal(
    requestsOnBranch([
      {
        id: "old",
        type: "message",
        message: { role: "user", content: "old input" },
      },
    ])[0].origin,
    "unknown-legacy",
  );
});
