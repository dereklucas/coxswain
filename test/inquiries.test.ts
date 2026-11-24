import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm, symlink, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { Journal } from "../src/journal.ts";
import { Controller } from "../src/controller.ts";
import {
  INQUIRY,
  actionable,
  approve,
  eligible,
  gather,
  gatherable,
  inquiryReady,
  inquiriesOnBranch,
  proposal,
  validateInquiry,
  type InquirySpec,
  type Inquiry,
} from "../src/inquiries.ts";
import { hash } from "../src/provenance.ts";
import type { Call, Snapshot } from "../src/types.ts";

const now = 1800000000000;
const spec = (path = "/tmp/result.json"): InquirySpec => ({
  assumption: "The upstream API cannot represent the required filter.",
  consequence: "If it now supports the filter, the workaround can be removed.",
  question: "Does the observed response demonstrate filter support?",
  criteria: {
    supported: "Explicit support in the source",
    absent: "Explicit unsupported response",
    unknown: "Missing or ambiguous evidence",
  },
  sources: [{ kind: "file", path }],
  outcomes: {
    supported: {
      mode: "work",
      instruction:
        "Prepare a minimal replacement patch in the approved repository; do not deploy it.",
    },
  },
  scope: "request",
  investigations: 2,
  evaluations: 8,
  activations: 1,
  intervalSeconds: 60,
  expires: new Date(now + 86400000).toISOString(),
});
const state = (inquiry: Inquiry): Snapshot => ({
  session: "test",
  epoch: 1,
  branch: "branch",
  workspace: "/work",
  worker: "sol",
  idle: true,
  composing: false,
  waitingForUser: false,
  request: {
    id: "human",
    text: "Investigate whether this workaround is still necessary.",
    origin: "human",
    source: "interactive",
  },
  requests: [],
  steps: [],
  dependencies: [],
  availableModels: ["sol"],
  receipts: [],
  inquiries: [inquiry],
});
const record = (): Inquiry => ({
  ...proposal(spec(), "human", "/work", "test"),
  approved: now - 1,
});
const observed = (): Inquiry => ({
  ...record(),
  attempts: [{ id: "attempt", at: now - 10 }],
  observation: {
    id: "observation",
    at: now - 10,
    sources: [
      {
        source: "/tmp/result.json",
        text: '{"filterSupported":true}',
        digest: "digest",
        truncated: false,
      },
    ],
  },
});
function controller(choices: string[], calls: Call[] = []) {
  return new Controller({
    now: () => now,
    audit: { write() {} },
    classify: async (call) => {
      calls.push(call);
      const key = Object.keys(call.questions)[0];
      const choice = choices.shift();
      assert.ok(choice, "unexpected classifier request");
      return {
        stopReason: "stop",
        answers: { [key]: { type: "choice", choice } },
        usage: { cost: { total: 0.001 } },
      };
    },
  });
}
const event = { id: "event", kind: "idle" as const, at: now, source: "idle" };

test("an inquiry is a bounded explicit contract, not a generated permission", () => {
  assert.deepEqual(validateInquiry(spec(), now), spec());
  for (const change of [
    { criteria: { supported: "yes", absent: "no" } },
    { outcomes: { unknown: { mode: "work", instruction: "guess" } } },
    { outcomes: { invented: { mode: "work", instruction: "act" } } },
    { sources: [{ kind: "file", path: "../auth.json" }] },
    { sources: [{ kind: "https", url: "http://example.com" }] },
    { sources: [{ kind: "https", url: "https://user:password@example.com" }] },
    {
      sources: [
        { kind: "https", url: "https://example.com?access_token=private" },
      ],
    },
    { investigations: Infinity },
    { approved: now },
    { expires: new Date(now - 1).toISOString() },
    { criteria: { unknown: "missing", constructor: "inherited" } },
  ])
    assert.throws(() => validateInquiry({ ...spec(), ...change }, now));
});
test("source collection is a real bounded file observation; symlink relocation and special files fail", async () => {
  const root = await mkdtemp(join(tmpdir(), "s1-inquiry-"));
  try {
    const path = join(root, "source.txt");
    const link = join(root, "link.txt");
    const other = join(root, "other.txt");
    await writeFile(path, "new discriminating evidence");
    await writeFile(other, "different audience");
    await symlink(path, link);
    const inquiry = await approve(
      proposal(spec(link), "human", "/work", "test"),
      now,
    );
    inquiry.attempts.push({ id: "read", at: now });
    const observation = await gather(
      inquiry,
      new AbortController().signal,
      now,
    );
    assert.equal(observation.sources[0].text, "new discriminating evidence");
    assert.equal(observation.error, undefined);
    inquiry.attempts.push({ id: "second-read", at: now + 60001 });
    const unchanged = await gather(
      inquiry,
      new AbortController().signal,
      now + 60001,
    );
    assert.equal(
      unchanged.id,
      observation.id,
      "freshness alone cannot authorize the same conditional work again",
    );
    await writeFile(path, "x".repeat(10000));
    const large = await gather(inquiry, new AbortController().signal, now);
    assert.equal(large.sources[0].text.length, 6000);
    assert.equal(large.sources[0].truncated, true);
    assert.notEqual(large.id, observation.id);
    await unlink(link);
    await symlink(other, link);
    assert.match(
      (await gather(inquiry, new AbortController().signal, now)).error!,
      /identity changed/,
    );
    const directory = await approve(
      proposal(spec(root), "human", "/work", "test"),
      now,
    );
    assert.match(
      (await gather(directory, new AbortController().signal, now)).error!,
      /ordinary file/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("network investigation uses exactly the approved URL, bounded text and no ambient credentials or redirects", async (t) => {
  const inquiry = record();
  inquiry.spec.sources = [
    { kind: "https", url: "https://example.test/filter" },
  ];
  t.mock.method(
    globalThis,
    "fetch",
    async (url: string, options: RequestInit) => {
      assert.equal(url, "https://example.test/filter");
      assert.equal(options.credentials, "omit");
      assert.equal(options.redirect, "error");
      assert.deepEqual(Object.keys(options.headers!), ["Accept"]);
      return new Response("explicit support", {
        headers: { "Content-Type": "application/json" },
      });
    },
  );
  assert.equal(
    (await gather(inquiry, new AbortController().signal, now)).sources[0].text,
    "explicit support",
  );
});
test("network reads stop at the byte limit and reject binary bodies", async (t) => {
  const inquiry = record();
  inquiry.spec.sources = [
    { kind: "https", url: "https://example.test/filter" },
  ];
  let contentType = "text/plain";
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response("x".repeat(10000), {
        headers: { "Content-Type": contentType },
      }),
  );
  const observation = await gather(inquiry, new AbortController().signal, now);
  assert.equal(observation.sources[0].text.length, 6000);
  assert.equal(observation.sources[0].truncated, true);
  for (contentType of ["application/octet-stream", "application/json-binary"]) {
    const binary = await gather(inquiry, new AbortController().signal, now);
    assert.match(binary.error!, /textual data/);
    assert.equal(binary.sources.length, 0);
  }
});

test("a missing network source and cancelled collection remain errors, not negative evidence", async (t) => {
  const inquiry = record();
  inquiry.spec.sources = [
    { kind: "https", url: "https://example.test/filter" },
  ];
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("missing", { status: 404 }),
  );
  const failed = await gather(inquiry, new AbortController().signal, now);
  assert.match(failed.error!, /HTTP 404/);
  assert.equal(failed.sources.length, 0);
  const abort = new AbortController();
  abort.abort();
  assert.ok((await gather(inquiry, abort.signal, now)).error);
});
test("collection stops waiting even when an IO implementation ignores cancellation", async (t) => {
  const inquiry = record();
  inquiry.spec.sources = [
    { kind: "https", url: "https://example.test/filter" },
  ];
  let entered!: () => void;
  const started = new Promise<void>((done) => {
    entered = done;
  });
  t.mock.method(globalThis, "fetch", () => {
    entered();
    return new Promise<Response>(() => {});
  });
  const abort = new AbortController();
  const pending = gather(inquiry, abort.signal, now);
  await started;
  abort.abort("source deadline or user activity");
  const observation = await pending;
  assert.match(observation.error!, /deadline or user activity/);
  assert.equal(observation.sources.length, 0);
});

test("only approved, current, idle inquiry scope can collect; allowance and pause survive branch replay", () => {
  const inquiry = record();
  assert.equal(gatherable(inquiry, state(inquiry), now), true);
  for (const patch of [
    { idle: false },
    { composing: true },
    { waitingForUser: true },
    { workspace: "/other" },
    { session: "fork" },
    { collecting: "another" },
    { request: { ...state(inquiry).request!, id: "new" } },
  ])
    assert.equal(
      gatherable(inquiry, { ...state(inquiry), ...patch }, now),
      false,
    );
  assert.equal(
    eligible({ ...inquiry, approved: undefined }, state(inquiry), now),
    "not-approved-or-revoked",
  );
  assert.equal(
    eligible({ ...inquiry, revoked: now }, state(inquiry), now),
    "not-approved-or-revoked",
  );
  inquiry.attempts = [
    { id: "first", at: now - 1 },
    { id: "second", at: now },
  ];
  const entries = [
    { id: "receipt", type: "custom", customType: INQUIRY, data: inquiry },
  ];
  const restored = inquiriesOnBranch(JSON.parse(JSON.stringify(entries)))[0];
  assert.equal(gatherable(restored, state(restored), now + 100000), false);
  assert.equal(
    eligible(
      { ...record(), spec: { ...spec(), scope: "session" } },
      { ...state(inquiry), request: { ...state(inquiry).request!, id: "new" } },
      now,
    ),
    undefined,
  );
});
test("conditional evidence and effects replay exactly with the recorded clock and zero executed actions", async () => {
  const root = await mkdtemp(join(tmpdir(), "s1-inquiry-replay-"));
  try {
    const inquiry = observed();
    const journal = new Journal(root, "inquiry-replay");
    const choices = [`assess.${inquiry.id}`, "supported", `act.${inquiry.id}`];
    await new Controller({
      now: () => now,
      audit: journal,
      classify: async (call) => {
        const key = Object.keys(call.questions)[0];
        return {
          stopReason: "stop",
          answers: { [key]: { type: "choice", choice: choices.shift()! } },
        };
      },
    }).run(event, state(inquiry));
    const child = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/trace.ts", "replay", event.id],
      {
        cwd: new URL("..", import.meta.url),
        env: { ...process.env, S1_TRACE_DIR: root },
        encoding: "utf8",
      },
    );
    assert.equal(child.status, 0, child.stdout + child.stderr);
    const result = JSON.parse(child.stdout);
    assert.equal(result.exactMatch, true);
    assert.equal(result.networkCalls, 0);
    assert.equal(result.effectsExecuted, 0);
    for (const kind of ["gather", "assessment"])
      journal.write("effect.applied", {
        effect: { kind },
        idle: true,
        woke: false,
      });
    journal.write("effect.applied", {
      effect: { kind: "prompt" },
      idle: true,
      woke: true,
    });
    journal.write("effect.applied", {
      effect: { kind: "prompt" },
      idle: false,
      woke: true,
    });
    const report = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/trace.ts", "report"],
      {
        cwd: new URL("..", import.meta.url),
        env: { ...process.env, S1_TRACE_DIR: root },
        encoding: "utf8",
      },
    );
    assert.equal(report.status, 0, report.stderr);
    assert.equal(JSON.parse(report.stdout).autonomousWakes, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("quiet cooldown has no actionable inquiry candidate until fresh collection is due", () => {
  const inquiry = observed();
  assert.equal(inquiryReady(inquiry, state(inquiry), now), true);
  inquiry.observation!.assessment = {
    answer: { type: "choice", choice: "unknown" },
    at: now,
  };
  assert.equal(inquiryReady(inquiry, state(inquiry), now), false);
  assert.equal(inquiryReady(inquiry, state(inquiry), now + 60001), true);
});

test("decision allowance is finite even when no source read or activation happens", () => {
  const inquiry = record();
  inquiry.decisions = Array.from(
    { length: inquiry.spec.evaluations },
    (_, i) => `decision-${i}`,
  );
  assert.equal(
    eligible(inquiry, state(inquiry), now),
    "inquiry-decision-budget",
  );
  assert.equal(gatherable(inquiry, state(inquiry), now), false);
  assert.equal(
    eligible(
      inquiry,
      { ...state(inquiry), evaluation: inquiry.decisions.at(-1) },
      now,
    ),
    undefined,
  );
});

test("assumption investigation is model-selected and has no shell capability", async () => {
  const inquiry = record();
  const calls: Call[] = [];
  const result = await controller([`gather.${inquiry.id}`], calls).run(
    event,
    state(inquiry),
  );
  assert.equal(result.effects[0].kind, "gather");
  assert.equal(result.effects[0].inquiry?.revision, inquiry.revision);
  assert.equal(result.effects[0].text, undefined);
  const refused = await controller([`gather.${inquiry.id}`]).run(
    event,
    state({ ...inquiry, approved: undefined }),
  );
  assert.equal(refused.reason, "invalid-capability");
});
test("fresh evidence can refute an assumption and select exactly the approved conditional action", async () => {
  const inquiry = observed();
  const calls: Call[] = [];
  const result = await controller(
    [`assess.${inquiry.id}`, "supported", `act.${inquiry.id}`],
    calls,
  ).run(event, state(inquiry));
  assert.deepEqual(
    result.effects.map((effect) => effect.kind),
    ["assessment", "prompt"],
  );
  assert.match(result.effects[1].text!, /Prepare a minimal replacement patch/);
  assert.match(
    result.effects[1].text!,
    /Fallible assessed condition: supported/,
  );
  assert.match(JSON.stringify(calls[1].state), /filterSupported/);
  assert.equal(result.evidence[0].derived, true);
  const replay = await controller([
    `assess.${inquiry.id}`,
    "supported",
    `act.${inquiry.id}`,
  ]).run(event, state(inquiry));
  assert.equal(hash(replay.effects), hash(result.effects));
});
test("unknown, failed, stale, partial and consumed observations cannot authorize conditional work", async () => {
  const inquiry = observed();
  const unknown = await controller([
    `assess.${inquiry.id}`,
    "unknown",
    "noop",
  ]).run(event, state(inquiry));
  assert.deepEqual(
    unknown.effects.map((effect) => effect.kind),
    ["assessment"],
  );
  inquiry.observation!.assessment = {
    at: now,
    answer: { type: "choice", choice: "supported" },
  };
  assert.equal(actionable(inquiry, state(inquiry), now), "supported");
  for (const candidate of [
    { ...inquiry, observation: { ...inquiry.observation!, error: "missing" } },
    { ...inquiry, observation: { ...inquiry.observation!, at: now - 60000 } },
    { ...inquiry, activations: [inquiry.observation!.id] },
    {
      ...inquiry,
      observation: {
        ...inquiry.observation!,
        sources: [{ ...inquiry.observation!.sources[0], truncated: true }],
      },
    },
  ])
    assert.equal(actionable(candidate, state(candidate), now), undefined);
});
test("source-result events cannot bypass the conditional capability through generic wake or prompt", async () => {
  const inquiry = observed();
  for (const action of [
    "prompt.continue_approved",
    "deliver.wake",
    "toString",
  ]) {
    const result = await controller([action]).run(
      { ...event, kind: "external", source: `inquiry:${inquiry.id}` },
      state(inquiry),
    );
    assert.equal(result.reason, "invalid-capability");
    assert.equal(result.effects.length, 0);
  }
});
