import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { Controller } from "../src/controller.ts";
import { scenarios } from "../src/scenarios.ts";
import { Journal } from "../src/journal.ts";
import { Scheduler } from "../src/scheduler.ts";
import { Watchers } from "../src/watchers.ts";
import type { ControllerEvent, Result } from "../src/types.ts";
const event = (id: string): ControllerEvent => ({
  id,
  kind: "step",
  source: "test",
  at: 1,
});
const result = (id: string): Result => ({
  event: id,
  reason: "noop",
  effects: [],
  evidence: [],
  calls: 0,
  cost: 0,
  unknownCostCalls: 0,
  elapsedMs: 0,
});
test("journal stores private, content-addressed exact requests and explicitly redacts known credentials", () => {
  const root = mkdtempSync(join(tmpdir(), "s1-journal-"));
  try {
    const journal = new Journal(root, "test", 1);
    journal.write("model.request", {
      question: "Exact prompt",
      api_key: "secret",
      body: "Bearer ghp_abcdefghijklmnopqrstuvwxyz",
    });
    journal.write("model.response", { choice: "wait" });
    const rows = Journal.read(root);
    assert.equal(rows.length, 2);
    const request = rows.find((r) => r.kind === "model.request")!;
    assert.equal(request.value.question, "Exact prompt");
    assert.equal(request.value.api_key, "[REDACTED]");
    assert.ok(!request.value.body.includes("abcdefghijklmnopqrstuvwxyz"));
    new Journal(root, "another-session").write("model.response", {
      choice: "noop",
    });
    assert.equal(Journal.read(root, "test").length, 2);
    assert.deepEqual(
      Journal.read(root, "another-session").map((row) => row.value),
      [{ choice: "noop" }],
    );
    assert.equal(statSync(root).mode & 0o777, 0o700);
    assert.equal(
      statSync(join(root, "blobs", `${request.blob}.json`)).mode & 0o777,
      0o600,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("recorded policy inputs replay exactly without network or worker effects", async () => {
  const root = mkdtempSync(join(tmpdir(), "s1-replay-"));
  try {
    const fixture = scenarios()[0];
    await new Controller({
      audit: new Journal(root, "replay-test"),
      classify: async () => ({
        stopReason: "stop",
        answers: { action: { type: "choice", choice: "noop" } },
      }),
    }).run(fixture.event, fixture.snapshot);
    const child = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/trace.ts", "replay", fixture.event.id],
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
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("scheduler serializes work and coalesces stale routine steps", async () => {
  const started: string[] = [];
  const gates: Array<() => void> = [];
  const scheduler = new Scheduler(async (e) => {
    started.push(e.id);
    await new Promise<void>((r) => gates.push(r));
    return result(e.id);
  });
  const one = scheduler.submit(event("1"));
  const two = scheduler.submit(event("2"));
  const three = scheduler.submit(event("3"));
  assert.equal(await two, undefined);
  assert.deepEqual(started, ["1"]);
  gates.shift()!();
  await one;
  await Promise.resolve();
  assert.deepEqual(started, ["1", "3"]);
  gates.shift()!();
  assert.equal((await three)?.event, "3");
  scheduler.stop();
});
test("scheduler invalidation discards late work and resolves queued promises", async () => {
  let release!: () => void;
  const scheduler = new Scheduler(async (e) => {
    await new Promise<void>((r) => {
      release = r;
    });
    return result(e.id);
  });
  const one = scheduler.submit(event("1"));
  const two = scheduler.submit(event("2"));
  scheduler.cancel();
  assert.equal(await two, undefined);
  release();
  assert.equal(await one, undefined);
  scheduler.stop();
});
test("real background command has identity, generation, result and a nonurgent exit", async () => {
  let resolve!: (value: ControllerEvent) => void;
  const arrived = new Promise<ControllerEvent>((r) => {
    resolve = r;
  });
  const watchers = new Watchers((e) => {
    if ((e.data as any)?.exit) resolve(e);
  });
  try {
    watchers.start("printf 'useful evidence'", "test output", tmpdir(), "job");
    const output = await arrived;
    assert.equal(output.operation?.generation, 1);
    assert.equal((output.data as any).output, "useful evidence");
    assert.equal((output.data as any).exit.code, 0);
    assert.equal(watchers.dependencies()[0].state, "complete");
    watchers.start("printf 'replacement'", "new output", tmpdir(), "job");
    assert.equal(watchers.dependencies()[0].generation, 2);
  } finally {
    watchers.stopAll();
  }
});
