import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { StringEnum } from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import * as P from "./policy.ts";
import { Controller } from "./src/controller.ts";
import { Journal } from "./src/journal.ts";
import {
  hash,
  requestsOnBranch,
  stepsOnBranch,
  type Entry,
} from "./src/provenance.ts";
import { Activity, EffectBudget, liveEffect } from "./src/safety.ts";
import { Scheduler } from "./src/scheduler.ts";
import { Watchers } from "./src/watchers.ts";
import type {
  Audit,
  ControllerEvent,
  Dependency,
  Effect,
  Request,
  Result,
  Snapshot,
} from "./src/types.ts";

const ROOT = join(homedir(), ".pi", "agent", "system-one");
const RECEIPT = "system-one:effect";
const enabled = (ctx: ExtensionContext) =>
  ctx.model?.provider === "s1" && ctx.model?.id === "auto";
const event = (
  kind: ControllerEvent["kind"],
  source: string,
  data?: unknown,
): ControllerEvent => ({
  id: randomUUID(),
  kind,
  source,
  data,
  at: Date.now(),
});

export default function systemOne(
  pi: ExtensionAPI,
  options: { root?: string; sources?: boolean } = {},
) {
  const root = options.root ?? ROOT;
  let ctx: ExtensionContext;
  let epoch = 0,
    branch = randomUUID();
  let journal: Journal | undefined;
  let scheduler: Scheduler;
  let watchers: Watchers;
  let activity = new Activity();
  let budget = new EffectBudget();
  let unsubscribe: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let preferred = "sol";
  let mode: "live" | "shadow" = "live";
  let stopped = false;
  let lastResult: Result | undefined;
  let pendingInput: Request | undefined;
  let lastIntervention: string | undefined;
  const native = new Map<string, Dependency>();
  const held = new Map<string, ControllerEvent>();
  const audit: Audit = {
    write(kind, value) {
      try {
        journal?.write(kind, value);
      } catch (error) {
        ctx?.ui.setStatus(
          "s1-audit",
          `S1 recording failed: ${String(error).slice(0, 100)}`,
        );
      }
    },
  };
  const entries = () => ctx.sessionManager.getBranch() as Entry[];
  function snapshot(): Snapshot {
    const items = entries();
    const requests = requestsOnBranch(items);
    const last = [...items]
      .reverse()
      .find(
        (e) => e.type === "message" && e.message?.role === "assistant",
      )?.message;
    const receipts = items
      .filter((e) => e.type === "custom" && e.customType === RECEIPT)
      .map((e) => e.data?.id)
      .filter((id): id is string => typeof id === "string");
    return {
      session: ctx.sessionManager.getSessionId(),
      epoch,
      branch,
      requests,
      request: requests.at(-1),
      steps: stepsOnBranch(items),
      dependencies: [...watchers.dependencies(), ...native.values()],
      worker: last?.model ?? preferred,
      idle: ctx.isIdle(),
      composing: activity.blocked(ctx.hasUI ? ctx.ui.getEditorText() : ""),
      waitingForUser: activity.waitingForUser,
      receipts,
      availableModels: Object.keys(P.MODELS).filter(
        (id) => !!ctx.modelRegistry.find(P.PROVIDER, id),
      ),
    };
  }
  function invalidate() {
    epoch++;
    scheduler?.cancel();
    clearTimeout(timer);
  }
  function armIdle(delay = P.IDLE_MS) {
    clearTimeout(timer);
    if (!ctx || stopped || !enabled(ctx)) return;
    timer = setTimeout(() => {
      if (!ctx.isIdle()) return;
      if (snapshot().composing) {
        armIdle();
        return;
      }
      const pending = [...held.values()];
      held.clear();
      for (const item of pending) void dispatch(item);
      if (!pending.length) void dispatch(event("idle", "idle-timer"));
    }, delay);
  }
  function hold(item: ControllerEvent) {
    const key = item.operation?.id ?? item.source;
    const previous = held.get(key);
    if (previous && previous.id !== item.id)
      audit.write("event.discarded", {
        event: previous.id,
        reason: "held-superseded",
      });
    held.set(key, item);
    if (held.size > 24) {
      const oldest = held.keys().next().value!;
      audit.write("event.discarded", {
        event: held.get(oldest)?.id,
        reason: "held-capacity",
      });
      held.delete(oldest);
    }
    audit.write("event.held", {
      event: item.id,
      reason: "composing-or-host-wait",
    });
    armIdle();
  }
  function apply(effect: Effect, origin: ControllerEvent): boolean {
    const current = snapshot();
    const rejection =
      liveEffect(effect, current, origin) ?? budget.check(effect, current.idle);
    if (rejection) {
      audit.write("effect.rejected", { effect, reason: rejection });
      if (rejection === "user-composing" && origin.kind === "external")
        hold(origin);
      return false;
    }
    if (mode === "shadow") {
      audit.write("effect.shadow", effect);
      return false;
    }
    // Persist before dispatch: a crash may lose a suggestion, never replay the same activation.
    pi.appendEntry(RECEIPT, {
      id: effect.id,
      action: effect.action,
      at: Date.now(),
      requestId: effect.requestId,
      event: origin.id,
      idle: current.idle,
      model: effect.model,
    });
    const woke =
      current.idle &&
      (effect.kind === "prompt" ||
        effect.action === "deliver.wake" ||
        effect.action === "deliver.urgent");
    budget.record(effect, woke);
    if (effect.kind === "route") preferred = effect.model!;
    else {
      const wake =
        effect.kind === "prompt" ||
        effect.action === "deliver.wake" ||
        effect.action === "deliver.urgent";
      pi.sendMessage(
        {
          customType: "system-one",
          content: `[System One · ${effect.action} · ${effect.id.slice(0, 8)}]\n${effect.text}`,
          display: true,
        },
        current.idle
          ? {
              triggerTurn: wake,
              ...(!wake ? { deliverAs: "nextTurn" as const } : {}),
            }
          : {
              deliverAs:
                effect.urgency === "urgent"
                  ? "steer"
                  : effect.kind === "deliver" &&
                      effect.action === "deliver.ordinary"
                    ? "nextTurn"
                    : "followUp",
            },
      );
    }
    if (effect.kind !== "route") lastIntervention = origin.id;
    audit.write("effect.applied", { effect, idle: current.idle, woke });
    return true;
  }
  async function dispatch(item: ControllerEvent): Promise<Result | undefined> {
    if (!ctx || stopped || !enabled(ctx)) return;
    audit.write("event.received", item);
    if (snapshot().composing && item.kind !== "request") {
      if (item.kind === "external" || item.kind === "dependency") hold(item);
      return;
    }
    const ownerBranch = branch;
    const result = await scheduler.submit(item);
    if (ownerBranch !== branch) return;
    if (!result || stopped) {
      if (!stopped && (item.kind === "external" || item.kind === "dependency"))
        hold(item);
      return;
    }
    lastResult = result;
    for (const effect of result.effects) {
      try {
        apply(effect, item);
      } catch (error) {
        audit.write("effect.dispatch_failed", { effect, error: String(error) });
      }
    }
    ctx.ui.setStatus(
      "system-one",
      `S1 ${mode}: ${result.reason} · ${result.calls} calls · $${result.cost.toFixed(4)}${result.unknownCostCalls ? " + unreported cost" : ""}`,
    );
    return result;
  }
  function setup(next: ExtensionContext) {
    scheduler?.stop();
    watchers?.stopAll();
    unsubscribe?.();
    clearTimeout(timer);
    ctx = next;
    stopped = false;
    epoch++;
    branch = randomUUID();
    native.clear();
    held.clear();
    activity = new Activity();
    budget = new EffectBudget();
    preferred = "sol";
    pendingInput = undefined;
    lastIntervention = undefined;
    journal = undefined;
    try {
      journal = new Journal(
        join(root, "traces"),
        ctx.sessionManager.getSessionId(),
      );
    } catch (error) {
      ctx.ui.notify(
        `System One cannot record evidence: ${String(error)}`,
        "warning",
      );
    }
    watchers = new Watchers((item) => {
      void dispatch(item);
    });
    const ownerContext = ctx;
    const sessionJournal = journal;
    const controllerAudit: Audit = {
      write(kind, value) {
        try {
          sessionJournal?.write(kind, value);
        } catch {
          /* Session-local logging must not touch a replaced UI context. */
        }
      },
    };
    const controller = new Controller({
      audit: controllerAudit,
      models: P.ADVISORS.filter(
        (id) => !!ctx.modelRegistry.findOfType("classifier", P.PROVIDER, id),
      ),
      classify: async (call, signal) => {
        const model = ownerContext.modelRegistry.findOfType(
          "classifier",
          P.PROVIDER,
          call.model,
        );
        if (!model)
          return {
            stopReason: "error",
            answers: {},
            errorMessage: `Classifier ${call.model} not available`,
          };
        return (await ownerContext.modelRegistry.classify(
          model,
          {
            state: JSON.parse(JSON.stringify(call.state)),
            questions: call.questions,
          },
          {
            signal,
            headers: {
              "x-litellm-session-id":
                ownerContext.sessionManager.getSessionId(),
              "x-litellm-tags": `system-one,controller:${P.VERSION}`,
            },
            onResponse(response) {
              controllerAudit.write("provider.response", {
                call: hash(call),
                model: call.model,
                status: response.status,
                headers: Object.fromEntries(
                  Object.entries(response.headers).filter(([name]) =>
                    /^(x-litellm-(model-id|model-group|response-cost|call-id)|x-request-id)$/i.test(
                      name,
                    ),
                  ),
                ),
              });
            },
          },
        )) as any;
      },
    });
    scheduler = new Scheduler(
      (item, signal) => controller.run(item, snapshot(), signal),
      (item, reason) =>
        controllerAudit.write("event.discarded", { event: item.id, reason }),
    );
    mode = "live";
    for (const entry of entries()) {
      if (
        entry.type === "custom" &&
        entry.customType === "system-one:mode" &&
        ["live", "shadow"].includes(entry.data?.mode)
      )
        mode = entry.data.mode;
      if (
        entry.type === "custom" &&
        entry.customType === RECEIPT &&
        entry.data?.id
      ) {
        if (entry.data.model) preferred = entry.data.model;
        else if (typeof entry.data.event === "string")
          lastIntervention = entry.data.event;
        budget.record(
          {
            kind: entry.data.action?.startsWith("route.")
              ? "route"
              : entry.data.action?.startsWith("deliver.")
                ? "deliver"
                : "prompt",
            action: entry.data.action,
            requestId: entry.data.requestId,
          } as Effect,
          entry.data.idle,
          entry.data.at,
        );
      }
    }
    const previousWorker = [...entries()]
      .reverse()
      .find((e) => e.type === "message" && e.message?.role === "assistant")
      ?.message?.model;
    if (
      previousWorker &&
      previousWorker in P.MODELS &&
      !entries().some((e) => e.customType === RECEIPT && e.data?.model)
    )
      preferred = previousWorker;
    const savedDependencies = [...entries()]
      .reverse()
      .find((e) => e.customType === "system-one:dependencies")?.data;
    if (Array.isArray(savedDependencies))
      for (const dependency of savedDependencies)
        native.set(dependency.id, dependency);
    if (ctx.hasUI)
      unsubscribe = ctx.ui.onTerminalInput((data) => {
        if (activity.terminal(data)) {
          invalidate();
          armIdle();
        }
        return undefined;
      });
    audit.write("session.start", {
      version: P.VERSION,
      session: ctx.sessionManager.getSessionId(),
      mode,
      supportedActivity: ctx.hasUI
        ? "terminal+editor+prompt"
        : "rpc-activity-event-required-for-unsent-drafts",
    });
    if (enabled(ctx) && options.sources !== false) startSources();
  }
  function startSources() {
    const source = join(root, "sources", "s1-source");
    if (!existsSync(source)) return;
    const quoted = `'${source.replace(/'/g, "'\\''")}'`;
    watchers.start(
      `${quoted} github`,
      "GitHub notifications, own PR checks and reviews",
      ctx.cwd,
      "github",
    );
    if (existsSync(join(ctx.cwd, ".beads")))
      watchers.start(`${quoted} beads`, "Beads task changes", ctx.cwd, "beads");
  }

  pi.on("session_start", (_e, context) => setup(context));
  pi.on("session_tree", (_e, context) => setup(context));
  pi.on("model_select", (_e, context) => {
    ctx = context;
    invalidate();
    if (
      watchers &&
      enabled(ctx) &&
      options.sources !== false &&
      !watchers
        .dependencies()
        .some((d) => d.id === "github" && d.state === "running")
    )
      startSources();
    if (watchers && enabled(ctx) && ctx.isIdle()) armIdle();
  });
  pi.on("session_before_switch", () => {
    invalidate();
    watchers?.stopAll();
  });
  pi.on("session_shutdown", () => {
    stopped = true;
    invalidate();
    scheduler?.stop();
    watchers?.stopAll();
    unsubscribe?.();
    audit.write("session.shutdown", {});
  });
  pi.on("input", (input, context) => {
    ctx = context;
    invalidate();
    activity.submit();
    pendingInput = {
      id: randomUUID(),
      text: input.text,
      origin: input.source === "extension" ? "extension" : "human",
      source: input.source,
      at: Date.now(),
    };
    pi.appendEntry("system-one:input", {
      id: pendingInput.id,
      textHash: hash(input.text),
      source: input.source,
      at: pendingInput.at,
    });
    audit.write("human.input", {
      source: input.source,
      textHash: hash(input.text),
      previousRequest: snapshot().request?.id,
      lastDecision: lastResult?.event,
      afterIntervention: lastIntervention,
      afterEffects: snapshot().receipts.slice(-12),
    });
    // Submission is never delayed by a quiet-period timer or an idle classifier.
    return { action: "continue" };
  });
  pi.on("before_agent_start", async (e, context) => {
    ctx = context;
    clearTimeout(timer);
    // Pi persists the triggering user message after this hook, so bind its accepted input now.
    if (pendingInput && e.messageType === "user") {
      pi.appendEntry("system-one:request", {
        request: pendingInput,
        textHash: hash(pendingInput.text),
        expandedHash: hash(e.prompt),
      });
      pendingInput = undefined;
    }
    if (!enabled(ctx)) return;
    const pending = [...held.values()];
    held.clear();
    await dispatch(event("request", "before-agent-start"));
    for (const item of pending) void dispatch(item);
  });
  pi.on("turn_end", (e, context) => {
    ctx = context;
    epoch++;
    if (e.message.role === "assistant")
      audit.write("worker.turn", {
        requestId: snapshot().request?.id,
        messageEntryId: e.messageEntryId,
        outcome: e.outcome,
        model: e.message.model,
        provider: e.message.provider,
        usage: e.message.usage,
        stopReason: e.message.stopReason,
        toolResults: e.toolResults.length,
        toolErrors: e.toolResults.filter((r) => r.isError).length,
      });
    void dispatch(event("step", "turn-end"));
  });
  pi.on("agent_before_settle", async (_e, context) => {
    ctx = context;
    await dispatch(event("settle", "before-settle"));
  });
  pi.on("agent_settled", (e, context) => {
    ctx = context;
    if (!e.aborted) armIdle();
    else invalidate();
    audit.write("worker.settled", {
      aborted: e.aborted,
      lastDecision: lastResult?.event,
    });
  });
  pi.on("ui_prompt_start", () => {
    activity.waiting(true);
    invalidate();
  });
  pi.on("ui_prompt_end", () => {
    activity.waiting(false);
    armIdle();
  });
  pi.events.on("system-one:user-activity", (value: any) => {
    if (typeof value?.composing !== "boolean") return;
    activity.composing(value.composing);
    invalidate();
    armIdle();
    audit.write("user.activity", { composing: value.composing });
  });
  for (const channel of [
    "subagent:async-started",
    "subagent:async-complete",
    "subagent:process-terminal",
    "subagent:child-status",
  ]) {
    pi.events.on(channel, (value: any) => {
      if (!ctx || stopped) return;
      const id = value?.runId ?? value?.id;
      if (typeof id !== "string") return;
      const old = native.get(id);
      const status = value?.state ?? value?.status;
      const state: Dependency["state"] =
        channel === "subagent:async-started"
          ? "running"
          : status === "stopped"
            ? "stopped"
            : channel === "subagent:child-status"
              ? "running"
              : value?.error || status === "failed" || value?.success === false
                ? "failed"
                : "complete";
      native.set(id, {
        id,
        generation: old?.generation ?? 1,
        label: value.agent ?? value.label ?? id,
        state,
        notification: true,
      });
      pi.appendEntry("system-one:dependencies", [...native.values()]);
      audit.write("dependency.changed", { channel, id, state });
      // Native subagents own terminal wake/delivery; this controller observes and never sends a duplicate.
    });
  }
  pi.registerVirtualModel<{ model: string }>({
    provider: "s1",
    id: "auto",
    name: "System One (event-driven decision controller)",
    thinkingLevels: ["low", "medium", "high", "xhigh"],
    contextWindow: 272_000,
    maxTokens: 128_000,
    route(request, context) {
      const sticky =
        request.reason === "retry" ? request.failed : request.previous;
      const chosen = request.reason === "direct" ? "sol" : preferred;
      if (
        request.reason !== "user" &&
        sticky &&
        request.state?.model === chosen
      )
        return {
          model: sticky.model,
          thinkingLevel: sticky.thinkingLevel ?? "medium",
        };
      const model =
        context.modelRegistry.find(P.PROVIDER, chosen) ??
        context.modelRegistry.find(P.PROVIDER, "sol") ??
        context.modelRegistry.find(P.PROVIDER, "glm");
      if (!model)
        throw new Error(
          "System One requires a served worker: sol or glm, or a selected catalog model.",
        );
      return {
        model,
        thinkingLevel: request.thinkingLevel === "low" ? "medium" : "high",
        state: { model: model.id },
      };
    },
  });
  pi.registerTool({
    name: "watch",
    label: "Watch",
    description:
      "Run an authorized long-lived shell command in the background. The decision controller screens output against the human request. Relevant output is delivered without treating every exit as urgent; output is held while the human composes. Prefer native async completion for subagents; do not duplicate their notifications.",
    promptSnippet:
      "Watch a long-running command; useful output arrives as events",
    promptGuidelines: [
      "Use watch rather than polling or sleeping. State what result you are waiting for.",
      "Native subagents already notify; do not watch or poll their completion.",
    ],
    parameters: Type.Object({
      action: StringEnum(["start", "stop", "list"] as const),
      command: Type.Optional(Type.String()),
      purpose: Type.Optional(Type.String()),
      id: Type.Optional(Type.String()),
    }),
    async execute(_id, params, _signal, _update, context) {
      ctx = context;
      let output: string;
      if (params.action === "start") {
        if (!params.command || !params.purpose)
          throw new Error(
            "watch start requires command and purpose; supply what result should matter.",
          );
        const id = watchers.start(
          params.command,
          params.purpose,
          ctx.cwd,
          params.id,
        );
        audit.write("watch.started", {
          id,
          command: params.command,
          purpose: params.purpose,
        });
        output = `Watching as ${id}; useful output will arrive. Do not poll. Stop with watch {action:"stop",id:"${id}"}.`;
      } else if (params.action === "stop")
        output =
          params.id && watchers.stop(params.id)
            ? `Stopped ${params.id}. Late output cannot deliver.`
            : "No matching watch; supply its id.";
      else output = JSON.stringify(watchers.list(), null, 2);
      return {
        content: [{ type: "text" as const, text: output }],
        details: {},
      };
    },
  });
  pi.registerCommand("s1", {
    description:
      "Controller status; /s1 mode live|shadow; /s1 feedback good|bad|neutral <reason>",
    handler: async (args, context) => {
      ctx = context;
      if (/^mode (live|shadow)$/.test(args)) {
        mode = args.endsWith("shadow") ? "shadow" : "live";
        pi.appendEntry("system-one:mode", { mode });
        invalidate();
        audit.write("experiment.mode", { mode });
      } else if (args.startsWith("feedback ")) {
        const [, label, ...reason] = args.split(" ");
        if (!["good", "bad", "neutral"].includes(label)) {
          ctx.ui.notify(
            "Use /s1 feedback good|bad|neutral <reason>",
            "warning",
          );
          return;
        }
        audit.write("feedback.human", {
          event: lastIntervention ?? lastResult?.event,
          label,
          reason: reason.join(" "),
          groundTruth: "explicit-human-feedback",
        });
      }
      ctx.ui.notify(
        JSON.stringify(
          {
            version: P.VERSION,
            mode,
            preferred,
            activityBlocked: snapshot().composing,
            dependencies: snapshot().dependencies,
            last: lastResult && {
              event: lastResult.event,
              reason: lastResult.reason,
              calls: lastResult.calls,
              cost: lastResult.cost,
            },
            traces: join(root, "traces"),
          },
          null,
          2,
        ),
        "info",
      );
    },
  });
}
