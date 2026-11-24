import assert from "node:assert/strict";
import { test } from "node:test";
import { cacheSnapshot } from "../src/cache.ts";
import type { Entry } from "../src/provenance.ts";
import { Controller } from "../src/controller.ts";
import { scenarios } from "../src/scenarios.ts";
import type { Call } from "../src/types.ts";

const workers = ["sol", "fable"].map((id) => ({
  id,
  provider: "litellm",
  contextWindow: id === "sol" ? 272000 : 1000000,
  cost: {
    input: id === "sol" ? 2 : 8,
    output: id === "sol" ? 10 : 40,
    cacheRead: id === "sol" ? 0.1 : 0.2,
    cacheWrite: id === "sol" ? 2.5 : 10,
    tiers: [
      {
        inputTokensAbove: 500000,
        input: 16,
        output: 80,
        cacheRead: 0.4,
        cacheWrite: 20,
      },
    ],
  },
  promptCache: { short: 300, long: 3600 },
  baseUrl: "https://private-provider.example",
}));
const turn = (id: string, model = "fable", at = 1000): Entry => ({
  id,
  type: "message",
  timestamp: new Date(at).toISOString(),
  message: {
    role: "assistant",
    provider: "litellm",
    model,
    usage: {
      input: 10,
      output: 20,
      cacheRead: 900,
      cacheWrite: 90,
      cost: { total: 0.03 },
    },
  },
});

test("cache observations distinguish current-model usage, older candidates and catalog prices without provider configuration", () => {
  const entries = [
    turn("first"),
    turn("other", "sol", 2000),
    turn("latest", "fable", 3000),
  ];
  const cache = cacheSnapshot(entries, workers, 1500, 6000);
  assert.equal(cache.contextTokens, 1500);
  assert.equal(cache.models.fable.last!.entryId, "latest");
  assert.equal(cache.models.fable.last!.ageSeconds, 3);
  assert.equal(cache.models.sol.last!.ageSeconds, 4);
  assert.deepEqual(cache.models.fable.recent, {
    observations: 2,
    input: 20,
    output: 40,
    cacheRead: 1800,
    cacheWrite: 180,
    costUsd: 0.06,
  });
  assert.deepEqual(cache.models.fable.usdPerMillionTokens, workers[1].cost);
  assert.deepEqual(cache.models.fable.catalogRetentionSeconds, {
    short: 300,
    long: 3600,
  });
  assert.equal(cache.models.sol.contextWindow, 272000);
  assert.equal(JSON.stringify(cache).includes("private-provider"), false);
  assert.deepEqual(cacheSnapshot(entries, workers, 1500, 6000), cache);
});

test("unknown usage and prices stay unknown; explicit zero counts remain zero and empty errors cannot erase a real use", () => {
  const partial = turn("partial");
  partial.message.usage = {
    input: 50,
    output: 0,
    cacheRead: 0,
    cacheWrite: -1,
    cost: { total: NaN },
  };
  const empty = turn("aborted", "fable", 4000);
  empty.message.usage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cost: { total: 0 },
  };
  const cache = cacheSnapshot(
    [turn("known"), partial, empty],
    workers,
    NaN,
    6000,
  );
  assert.equal(cache.contextTokens, null);
  assert.equal(cache.models.fable.last!.entryId, "partial");
  assert.equal(cache.models.fable.last!.usage.cacheRead, 0);
  assert.equal(cache.models.fable.last!.usage.cacheWrite, null);
  assert.equal(cache.models.fable.last!.usage.costUsd, null);
  assert.equal(cache.models.fable.recent!.cacheWrite, null);
  assert.equal(cache.models.fable.recent!.costUsd, null);
  assert.equal(cache.models.sol.last, undefined);
  assert.equal(cache.models.sol.recent, undefined);
  const noPrice = cacheSnapshot(
    [],
    [{ ...workers[0], cost: undefined as any }],
    undefined,
  );
  assert.equal(noPrice.models.sol.usdPerMillionTokens, null);
  const future = cacheSnapshot(
    [turn("future", "fable", 9000)],
    workers,
    0,
    6000,
  );
  assert.equal(future.models.fable.last!.ageSeconds, null);
});

test("bounded branch-local history excludes other providers, tool/classifier usage and abandoned branches", () => {
  const history = Array.from({ length: 20 }, (_, i) =>
    turn(`turn-${i}`, "fable", i * 1000),
  );
  const otherProvider = turn("foreign");
  otherProvider.message.provider = "another-provider";
  const tool = turn("tool");
  tool.message.role = "toolResult";
  const classifier: Entry = {
    id: "classifier",
    type: "usage",
    kind: "classification",
    model: "fable",
    provider: "litellm",
    usage: tool.message.usage,
  };
  const cache = cacheSnapshot(
    [...history, otherProvider, tool, classifier],
    workers,
    2000,
    25000,
  );
  assert.equal(cache.models.fable.recent!.observations, 8);
  assert.equal(cache.models.fable.recent!.cacheRead, 7200);
  assert.equal(cache.models.fable.last!.entryId, "turn-19");
  const fork = cacheSnapshot(history.slice(0, 2), workers, 500, 25000);
  assert.equal(fork.models.fable.last!.entryId, "turn-1");
  assert.equal(fork.models.fable.recent!.observations, 2);
});

test("native cache warming is observed and context changes are flagged without inventing cache expiry", () => {
  const warm: Entry = {
    id: "warm",
    type: "usage",
    kind: "cache_warm",
    provider: "litellm",
    model: "fable",
    timestamp: new Date(5000).toISOString(),
    usage: {
      input: 0,
      output: 0,
      cacheRead: 1000,
      cacheWrite: 0,
      cost: { total: 0.0002 },
    },
  };
  const entries = [turn("prior"), warm, { id: "compact", type: "compaction" }];
  const cache = cacheSnapshot(entries, workers, 500, 6000);
  assert.equal(cache.models.fable.last!.kind, "cache_warm");
  assert.equal(cache.models.fable.last!.ageSeconds, 1);
  assert.equal(cache.models.fable.last!.contextChangedSinceUse, true);
  assert.equal(cache.models.fable.recent!.observations, 2);
  for (const changed of [
    { id: "edit", type: "context_edit" },
    { id: "system", type: "message", message: { role: "system" } },
  ]) {
    assert.equal(
      cacheSnapshot([turn("prior"), changed], workers, 500, 6000).models.fable
        .last!.contextChangedSinceUse,
      true,
    );
  }
  assert.equal(
    cacheSnapshot(
      [...entries, turn("after", "fable", 5500)],
      workers,
      500,
      6000,
    ).models.fable.last!.contextChangedSinceUse,
    false,
  );
});

test("classifier receives cache observations separately from truncated conversation facts within its state budget", async () => {
  const { snapshot: state, event } = scenarios()[0];
  state.cache = cacheSnapshot([turn("last")], workers, 1500, 6000);
  state.steps = [{ id: "large", kind: "tool:read", text: "x".repeat(100000) }];
  const calls: Call[] = [];
  await new Controller({
    audit: { write() {} },
    classify: async (call) => {
      calls.push(call);
      return {
        stopReason: "stop",
        answers: { action: { type: "choice", choice: "noop" } },
      };
    },
  }).run(event, state);
  assert.deepEqual(calls[0].state.cache, state.cache);
  assert.equal((calls[0].state.facts as any).cache, undefined);
  assert.ok(JSON.stringify(calls[0].state).length <= 30000);
});
