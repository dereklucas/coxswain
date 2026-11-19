import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
  let message: (() => void) | undefined;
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
    getContextUsage: () => ({ tokens: 32000 }),
    sessionManager: {
      getBranch: () => entries,
      getEntries: () => entries,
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
    sendMessage: (...args: any[]) => {
      messages.push(args);
      message?.();
      message = undefined;
    },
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
    nextMessage() {
      return new Promise<void>((resolve) => {
        message = resolve;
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
async function proposeInquiry(h: ReturnType<typeof harness>) {
  const path = join(h.root, "filter.json");
  writeFileSync(path, '{"supported":true}');
  const result = await h.tools.get("inquiry").execute(
    "proposal",
    {
      action: "propose",
      spec: {
        assumption: "The upstream filter is unavailable.",
        consequence: "The local workaround may be unnecessary.",
        question: "Does the observed response explicitly support the filter?",
        criteria: {
          supported: "Explicit support",
          absent: "Explicit rejection",
          unknown: "Missing evidence",
        },
        sources: [{ kind: "file", path }],
        outcomes: {
          supported: {
            mode: "work",
            instruction:
              "Prepare the minimal replacement patch; do not deploy.",
          },
        },
        scope: "session",
        investigations: 2,
        evaluations: 8,
        activations: 1,
        intervalSeconds: 60,
        expires: new Date(Date.now() + 600000).toISOString(),
      },
    },
    undefined,
    undefined,
    h.ctx,
  );
  return JSON.parse(result.content[0].text).inquiry;
}
function investigate(h: ReturnType<typeof harness>, id: string) {
  h.classify(async (_model: unknown, input: any) => {
    const key = Object.keys(input.questions)[0];
    const criteria = input.questions[key].criteria;
    const choice =
      key === "condition"
        ? "supported"
        : ([`assess.${id}`, `act.${id}`, `gather.${id}`].find((action) =>
            Object.hasOwn(criteria, action),
          ) ?? "noop");
    return {
      stopReason: "stop",
      answers: { [key]: { type: "choice", choice } },
    };
  });
}
test(
  "an approved inquiry gathers real evidence, assesses an assumption and wakes only for its conditional instruction; reload cannot spend twice",
  { timeout: 5000 },
  async () => {
    const h = harness(["noop"]);
    try {
      await h.start();
      await h.input("Investigate whether this workaround is still needed.");
      await h.before();
      h.ctx.isIdle = () => true;
      h.ctx.ui.confirm = async () => true;
      const inquiry = await proposeInquiry(h);
      assert.equal(inquiry.approved, undefined);
      await h.commands.get("s1").handler(`approve ${inquiry.id}`, h.ctx);
      investigate(h, inquiry.id);
      const delivered = h.nextMessage();
      await h.hooks.get("agent_before_settle")!({}, h.ctx);
      await delivered;
      assert.equal(h.messages.length, 1);
      assert.match(
        h.messages[0][0].content,
        /Prepare the minimal replacement patch; do not deploy/,
      );
      assert.match(h.messages[0][0].content, /supported/);
      assert.equal(h.messages[0][1].triggerTurn, true);
      await h.start();
      await h.hooks.get("agent_before_settle")!({}, h.ctx);
      assert.equal(h.messages.length, 1);
      const saved = h.entries
        .filter((entry) => entry.customType === "system-one:inquiry")
        .at(-1)!.data;
      assert.equal(saved.attempts.length, 1);
      assert.equal(saved.activations.length, 1);
      assert.equal(saved.observation.assessment.answer.choice, "supported");
    } finally {
      await h.close();
    }
  },
);
test("denied approval and shadow mode cannot collect new sources or spend an inquiry allowance", async () => {
  const h = harness(["noop"]);
  try {
    await h.start();
    await h.input("Research the filter.");
    await h.before();
    h.ctx.isIdle = () => true;
    const inquiry = await proposeInquiry(h);
    h.ctx.ui.confirm = async () => false;
    await h.commands.get("s1").handler(`approve ${inquiry.id}`, h.ctx);
    investigate(h, inquiry.id);
    await h.hooks.get("agent_before_settle")!({}, h.ctx);
    assert.equal(h.messages.length, 0);
    assert.equal(
      h.entries
        .filter((entry) => entry.customType === "system-one:inquiry")
        .at(-1)!.data.approved,
      undefined,
    );
    h.ctx.ui.confirm = async () => true;
    await h.commands.get("s1").handler(`approve ${inquiry.id}`, h.ctx);
    await h.commands.get("s1").handler("mode shadow", h.ctx);
    await h.hooks.get("agent_before_settle")!({}, h.ctx);
    const saved = h.entries
      .filter((entry) => entry.customType === "system-one:inquiry")
      .at(-1)!.data;
    assert.equal(saved.attempts.length, 0);
    assert.equal(saved.observation, undefined);
    assert.equal(h.messages.length, 0);
    assert.ok(
      Journal.read(join(h.root, "traces")).some(
        (row) => row.kind === "effect.shadow" && row.value.kind === "gather",
      ),
    );
  } finally {
    await h.close();
  }
});
test("approval cannot cross a session reload while its human confirmation is open", async () => {
  const h = harness(["noop"]);
  try {
    await h.start();
    await h.input("Research the filter.");
    await h.before();
    const inquiry = await proposeInquiry(h);
    h.ctx.ui.confirm = async () => {
      await h.start();
      return true;
    };
    await assert.rejects(
      h.commands.get("s1").handler(`approve ${inquiry.id}`, h.ctx),
      /changed while approval/,
    );
    assert.equal(
      h.entries
        .filter((entry) => entry.customType === "system-one:inquiry")
        .at(-1)!.data.approved,
      undefined,
    );
  } finally {
    await h.close();
  }
});
test("a copied session branch does not copy standing spending authority", async () => {
  const h = harness(["noop"]);
  try {
    await h.start();
    await h.input("Research the filter.");
    await h.before();
    h.ctx.isIdle = () => true;
    h.ctx.ui.confirm = async () => true;
    const inquiry = await proposeInquiry(h);
    await h.commands.get("s1").handler(`approve ${inquiry.id}`, h.ctx);
    h.ctx.sessionManager.getSessionId = () => "forked-session";
    await h.start();
    investigate(h, inquiry.id);
    await h.hooks.get("agent_before_settle")!({}, h.ctx);
    assert.equal(h.messages.length, 0);
    assert.equal(
      h.entries
        .filter((entry) => entry.customType === "system-one:inquiry")
        .at(-1)!.data.attempts.length,
      0,
    );
  } finally {
    await h.close();
  }
});

test("noop evaluations consume a durable finite allowance, but a submitted request never becomes an inquiry probe", async () => {
  const h = harness(["noop"]);
  try {
    await h.start();
    await h.input("Research the filter.");
    await h.before();
    h.ctx.isIdle = () => true;
    h.ctx.ui.confirm = async () => true;
    const inquiry = await proposeInquiry(h);
    await h.commands.get("s1").handler(`approve ${inquiry.id}`, h.ctx);
    investigate(h, inquiry.id);
    await h.before();
    let saved = h.entries
      .filter((entry) => entry.customType === "system-one:inquiry")
      .at(-1)!.data;
    assert.equal(saved.attempts.length, 0);
    assert.equal(saved.decisions.length, 0);
    h.classify(async () => ({
      stopReason: "stop",
      answers: { action: { type: "choice", choice: "noop" } },
    }));
    for (let i = 0; i < inquiry.spec.evaluations + 2; i++)
      await h.hooks.get("agent_before_settle")!({}, h.ctx);
    await h.start();
    await h.hooks.get("agent_before_settle")!({}, h.ctx);
    saved = h.entries
      .filter((entry) => entry.customType === "system-one:inquiry")
      .at(-1)!.data;
    assert.equal(saved.decisions.length, inquiry.spec.evaluations);
    assert.equal(new Set(saved.decisions).size, inquiry.spec.evaluations);
    assert.equal(saved.attempts.length, 0);
    assert.equal(h.messages.length, 0);
  } finally {
    await h.close();
  }
});
test("revoking an inquiry cancels an in-flight decision before it can collect or wake", async () => {
  const h = harness(["noop"]);
  try {
    await h.start();
    await h.input("Research the filter.");
    await h.before();
    h.ctx.isIdle = () => true;
    h.ctx.ui.confirm = async () => true;
    const inquiry = await proposeInquiry(h);
    await h.commands.get("s1").handler(`approve ${inquiry.id}`, h.ctx);
    let resolve!: (value: unknown) => void;
    let entered!: () => void;
    const started = new Promise<void>((done) => {
      entered = done;
    });
    h.classify(
      () =>
        new Promise((done) => {
          resolve = done;
          entered();
        }),
    );
    const running = h.hooks.get("agent_before_settle")!({}, h.ctx);
    await started;
    await h.commands.get("s1").handler(`revoke ${inquiry.id}`, h.ctx);
    resolve({
      stopReason: "stop",
      answers: { action: { type: "choice", choice: `gather.${inquiry.id}` } },
    });
    await running;
    const saved = h.entries
      .filter((entry) => entry.customType === "system-one:inquiry")
      .at(-1)!.data;
    assert.ok(saved.revoked);
    assert.equal(saved.attempts.length, 0);
    assert.equal(h.messages.length, 0);
  } finally {
    await h.close();
  }
});

test("tree navigation cannot rewind inquiry allowance or resurrect a revoked approval", async () => {
  const h = harness(["noop"]);
  try {
    await h.start();
    await h.input("Research the filter.");
    await h.before();
    h.ctx.isIdle = () => true;
    h.ctx.ui.confirm = async () => true;
    const inquiry = await proposeInquiry(h);
    await h.commands.get("s1").handler(`approve ${inquiry.id}`, h.ctx);
    const earlierBranch = [...h.entries];
    h.classify(async () => ({
      stopReason: "stop",
      answers: { action: { type: "choice", choice: "noop" } },
    }));
    for (let i = 0; i < inquiry.spec.evaluations; i++)
      await h.hooks.get("agent_before_settle")!({}, h.ctx);
    await h.commands.get("s1").handler(`revoke ${inquiry.id}`, h.ctx);
    h.ctx.sessionManager.getBranch = () => earlierBranch;
    await h.start();
    investigate(h, inquiry.id);
    await h.hooks.get("agent_before_settle")!({}, h.ctx);
    const listed = await h.tools
      .get("inquiry")
      .execute("list", { action: "list" }, undefined, undefined, h.ctx);
    const restored = JSON.parse(listed.content[0].text)[0];
    assert.ok(restored.revoked);
    assert.equal(restored.decisions.length, inquiry.spec.evaluations);
    assert.equal(restored.attempts.length, 0);
    assert.equal(h.messages.length, 0);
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
