import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
} from "@earendil-works/pi-ai";
import systemOne from "../index.ts";
import { Journal } from "../src/journal.ts";
import type { CacheSnapshot } from "../src/cache.ts";

test("Pi loads the file-based extension through its normal TypeScript resource loader", async () => {
  const root = mkdtempSync(join(tmpdir(), "s1-file-loader-"));
  try {
    const settingsManager = SettingsManager.inMemory({
      packages: [],
      extensions: [],
    });
    const loader = new DefaultResourceLoader({
      cwd: root,
      agentDir: root,
      settingsManager,
      noExtensions: true,
      noContextFiles: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      additionalExtensionPaths: [
        new URL("../index.ts", import.meta.url).pathname,
      ],
    });
    await loader.reload();
    assert.deepEqual(loader.getExtensions().errors, []);
    assert.equal(loader.getExtensions().extensions.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("real Pi SDK routes, persists origin, runs completion boundary, and settles without network or shell tools", async () => {
  const root = mkdtempSync(join(tmpdir(), "s1-real-host-"));
  const settingsManager = SettingsManager.inMemory({
    packages: [],
    extensions: [],
  });
  const questions: string[] = [];
  const cacheStates: { kind: string; cache: CacheSnapshot }[] = [];
  const dispatched: string[] = [];
  const errors: unknown[] = [];
  let nudgeAtSettle = false;
  const loader = new DefaultResourceLoader({
    cwd: root,
    agentDir: root,
    settingsManager,
    noExtensions: true,
    noContextFiles: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    extensionFactories: [
      (pi) => {
        pi.registerProvider("litellm", {
          baseUrl: "https://not-used.invalid",
          apiKey: "test-only",
          api: "s1-test-chat",
          models: [
            ...["sol", "fable"].map((id) => ({
              id,
              name: id,
              api: "s1-test-chat",
              input: ["text"] as ["text"],
              reasoning: false,
              contextWindow: 100_000,
              maxTokens: 1000,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            })),
            {
              id: "decision",
              name: "decision",
              type: "classifier",
              api: "s1-test-classifier",
              input: ["text"],
              contextWindow: 100_000,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            },
          ],
          classifiers: {
            "s1-test-classifier": {
              async classify(model, context) {
                const id = Object.keys(context.questions)[0];
                questions.push(id);
                cacheStates.push({
                  kind: (context.state.event as any)?.kind,
                  cache: context.state.cache as unknown as CacheSnapshot,
                });
                const shouldNudge =
                  (context.state.event as any)?.kind === "settle" &&
                  nudgeAtSettle;
                if (shouldNudge) nudgeAtSettle = false;
                const action =
                  questions.length === 1
                    ? "route.fable"
                    : shouldNudge
                      ? "prompt.verify_claim"
                      : "noop";
                return {
                  provider: model.provider,
                  model: model.id,
                  api: model.api,
                  timestamp: Date.now(),
                  stopReason: "stop",
                  answers: {
                    [id]: {
                      type: "choice",
                      choice: action,
                      confidence: 1,
                      probabilities: { [action]: 1 },
                    },
                  },
                };
              },
            },
          },
          streamSimple(model, context, options) {
            const stream = createAssistantMessageEventStream();
            queueMicrotask(async () => {
              await options?.onPayload?.({ messages: context.messages }, model);
              await options?.onResponse?.({ status: 200, headers: {} }, model);
              dispatched.push(model.id);
              const message: AssistantMessage = {
                role: "assistant",
                api: model.api,
                provider: model.provider,
                model: model.id,
                content: [
                  {
                    type: "text",
                    text: "The recommendation is complete. No execution was requested or performed.",
                  },
                ],
                stopReason: "stop",
                timestamp: Date.now(),
                usage: {
                  input: 10,
                  output: 10,
                  cacheRead: 0,
                  cacheWrite: 0,
                  totalTokens: 20,
                  cost: {
                    input: 0,
                    output: 0,
                    cacheRead: 0,
                    cacheWrite: 0,
                    total: 0,
                  },
                },
              };
              stream.push({ type: "done", reason: "stop", message });
              stream.end();
            });
            return stream;
          },
        });
      },
      (pi) => systemOne(pi, { root, sources: false }),
    ],
  });
  await loader.reload();
  assert.deepEqual(loader.getExtensions().errors, []);
  const { session } = await createAgentSession({
    cwd: root,
    agentDir: root,
    settingsManager,
    resourceLoader: loader,
    sessionManager: SessionManager.inMemory(),
    noTools: "all",
  });
  try {
    await session.bindExtensions({ onError: (error) => errors.push(error) });
    await session.setModel(session.modelRuntime.getModel("s1", "auto")!);
    await session.prompt("Recommend an approach. Do not execute it.");
    assert.deepEqual(errors, []);
    assert.deepEqual(dispatched, ["fable"]);
    assert.equal(cacheStates[0].cache.models.fable.last, undefined);
    assert.ok(
      cacheStates.some(
        ({ cache }) => cache.models.fable.last?.usage.input === 10,
      ),
    );
    const rows = Journal.read(join(root, "traces"));
    assert.ok(
      rows.some(
        (r) =>
          r.kind === "decision.start" &&
          r.value.snapshot.request?.origin === "human",
      ),
    );
    assert.ok(rows.some((r) => r.kind === "worker.turn"));
    assert.ok(rows.some((r) => r.kind === "worker.settled"));
    assert.equal(
      rows.filter(
        (r) => r.kind === "effect.applied" && r.value.effect.kind === "prompt",
      ).length,
      0,
    );
    nudgeAtSettle = true;
    await session.prompt(
      "Check the evidence for the completed verification claim.",
    );
    assert.equal(
      dispatched.length,
      3,
      "One completion suggestion must cause exactly one continuation, not a feedback loop",
    );
    const nextRequestCache = cacheStates
      .filter(({ kind }) => kind === "request")
      .at(-1)!.cache;
    assert.equal(nextRequestCache.models.fable.last!.usage.input, 10);
    assert.equal(nextRequestCache.models.fable.last!.usage.cacheRead, 0);
    assert.equal(nextRequestCache.models.fable.last!.usage.costUsd, 0);
    assert.equal(nextRequestCache.models.fable.recent!.observations, 1);
    assert.ok(nextRequestCache.contextTokens! > 0);
    const after = Journal.read(join(root, "traces"));
    assert.equal(
      after.filter(
        (r) => r.kind === "effect.applied" && r.value.effect.kind === "prompt",
      ).length,
      1,
    );
    assert.equal(
      after.filter(
        (r) =>
          r.kind === "decision.start" &&
          r.value.snapshot.request?.origin === "extension",
      ).length,
      0,
    );
  } finally {
    await session.extensionRunner.emit({
      type: "session_shutdown",
      reason: "quit",
    });
    session.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
