import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import systemOne from "../index.ts";
import type { Entry } from "../src/provenance.ts";
import { hash } from "../src/provenance.ts";
import { Journal } from "../src/journal.ts";

function harness(answers: string[]) {
  const hooks = new Map<string, Function>();
  const bus = new Map<string, Function>();
  const tools = new Map<string, any>();
  const commands = new Map<string, any>();
  let status: (() => void) | undefined;
  const messages: any[] = [],
    entries: Entry[] = [];
  let terminal: Function = () => {};
  let draft = "";
  let classifier: Function = async () => ({
    stopReason: "stop",
    answers: { action: { type: "choice", choice: answers.shift() ?? "noop" } },
  });
  const root = mkdtempSync(join(tmpdir(), "s1-adapter-"));
  const ctx: any = {
    cwd: root,
    hasUI: true,
    model: { provider: "s1", id: "auto" },
    isIdle: () => false,
    sessionManager: {
      getBranch: () => entries,
      getSessionId: () => `adapter-${hash(root).slice(0, 12)}`,
    },
    modelRegistry: {
      find: (_p: string, id: string) => ({ id }),
      findOfType: (_t: string, _p: string, id: string) => ({ id }),
      classify: (...args: any[]) => classifier(...args),
    },
    ui: {
      setStatus(key: string) {
        if (key === "system-one") {
          status?.();
          status = undefined;
        }
      },
      notify() {},
      getEditorText: () => draft,
      onTerminalInput: (fn: Function) => {
        terminal = fn;
        return () => {};
      },
    },
  };
  let router: any;
  const pi: any = {
    on: (key: string, fn: Function) => hooks.set(key, fn),
    events: { on: (key: string, fn: Function) => bus.set(key, fn) },
    appendEntry: (customType: string, data: any) =>
      entries.push({
        id: `entry-${entries.length}`,
        type: "custom",
        customType,
        data,
      }),
    sendMessage: (...args: any[]) => messages.push(args),
    registerVirtualModel: (value: any) => {
      router = value;
    },
    registerTool(value: any) {
      tools.set(value.name, value);
    },
    registerCommand(name: string, value: any) {
      commands.set(name, value);
    },
  };
  systemOne(pi, { root, sources: false });
  return {
    ctx,
    root,
    hooks,
    bus,
    messages,
    entries,
    router: () => router,
    tools,
    commands,
    nextStatus() {
      return new Promise<void>((resolve) => {
        status = resolve;
      });
    },
    async start() {
      await hooks.get("session_start")!({}, ctx);
    },
    async input(text: string, source = "interactive") {
      await hooks.get("input")!({ text, source }, ctx);
      entries.push({
        id: `human-${entries.length}`,
        type: "message",
        message: { role: "user", content: text },
      });
    },
    async before() {
      await hooks.get("before_agent_start")!({}, ctx);
    },
    typing(text: string) {
      draft = text;
      terminal("x");
    },
    classify(fn: Function) {
      classifier = fn;
    },
    async close() {
      await hooks.get("session_shutdown")!({}, ctx);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("Pi adapter accepts a human request, applies a chosen model route, and does not create a worker turn", async () => {
  const h = harness(["route.fable", "noop"]);
  try {
    await h.start();
    await h.input("Investigate this failure");
    await h.before();
    assert.equal(h.messages.length, 0);
    const route = await h
      .router()
      .route({ reason: "user", thinkingLevel: "high" }, h.ctx);
    assert.equal(route.model.id, "fable");
  } finally {
    await h.close();
  }
});
test("adapter rechecks a verdict after typing starts while classification is in flight", async () => {
  const h = harness([]);
  let resolve!: (value: any) => void;
  try {
    await h.start();
    await h.input("Investigate this failure");
    h.classify(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    const running = h.before();
    await Promise.resolve();
    h.typing("Wait, I meant");
    resolve({
      stopReason: "stop",
      answers: {
        action: { type: "choice", choice: "prompt.continue_approved" },
      },
    });
    await running;
    assert.equal(h.messages.length, 0);
    assert.equal(
      h.entries.some((e) => e.customType === "system-one:effect"),
      false,
    );
  } finally {
    await h.close();
  }
});
test("adapter never promotes extension input to human authority", async () => {
  const h = harness(["prompt.continue_approved"]);
  try {
    await h.start();
    await h.input("Invented task", "extension");
    await h.before();
    assert.equal(h.messages.length, 0);
  } finally {
    await h.close();
  }
});
test("shadow mode cannot leak held background evidence through an unguarded delivery path", async () => {
  const h = harness(["noop", "hold"]);
  try {
    await h.start();
    await h.input("Watch this result");
    await h.before();
    await h.commands.get("s1").handler("mode shadow", h.ctx);
    const done = h.nextStatus();
    await h.tools.get("watch").execute(
      "call",
      {
        action: "start",
        command: "printf 'test evidence'",
        purpose: "background test",
      },
      undefined,
      undefined,
      h.ctx,
    );
    await done;
    assert.equal(h.messages.length, 0);
    assert.equal(
      h.entries.some((e) => e.customType === "system-one:effect"),
      false,
    );
  } finally {
    await h.close();
  }
});
test("shadow choice and human feedback attribution survive a session reload", async () => {
  const h = harness(["noop", "prompt.finish_requested"]);
  try {
    await h.start();
    await h.input("Work within this request");
    await h.before();
    await h.commands.get("s1").handler("mode shadow", h.ctx);
    h.entries.push({
      id: "old-receipt",
      type: "custom",
      customType: "system-one:effect",
      data: {
        id: "historic-effect",
        action: "prompt.refocus",
        event: "historic-event",
        requestId: "request",
        at: 1,
        idle: false,
      },
    });
    await h.start();
    await h.before();
    await h.commands.get("s1").handler("feedback good useful", h.ctx);
    const rows = Journal.read(join(h.root, "traces"));
    assert.equal(h.messages.length, 0);
    assert.equal(
      rows.filter((r) => r.kind === "session.start").at(-1)?.value.mode,
      "shadow",
    );
    assert.equal(
      rows.find((r) => r.kind === "feedback.human")?.value.event,
      "historic-event",
    );
  } finally {
    await h.close();
  }
});
test("adapter routes retries to the failed physical model without another classification", async () => {
  const h = harness(["route.fable", "noop"]);
  try {
    await h.start();
    await h.input("Investigate");
    await h.before();
    const route = await h.router().route(
      {
        reason: "retry",
        thinkingLevel: "high",
        state: { model: "fable" },
        failed: { model: { id: "fable" }, thinkingLevel: "medium" },
      },
      h.ctx,
    );
    assert.equal(route.model.id, "fable");
    assert.equal(route.thinkingLevel, "medium");
  } finally {
    await h.close();
  }
});
