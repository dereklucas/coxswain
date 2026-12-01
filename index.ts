/**
 * Coxswain: a harness whose controller is a decision model, not a chat model.
 *
 * Select `coxswain/auto`. Decision models (Coxswain: fast, typed, calibrated) judge every event;
 * generative models (System Two) are subroutines the harness calls to produce work.
 *
 *   each message   route to a tier, flag ambiguity/risk, notice when you're correcting the last result
 *   each tool step watch for stuck/drifting off the critical path; escalate or steer
 *   before stopping judge done/verified; send the worker back once if not
 *   each request   send aged tool outputs as stubs when they won't be needed (session.jsonl keeps them)
 *   while idle     answer an open question whose answer is predictable; take an obvious next step
 *
 * All questions and thresholds live in policy.ts. Every judgment is logged with its probabilities
 * to ~/.pi/agent/coxswain/judgments.jsonl. `/coxswain` shows this session's judgments and cost.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Message, StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext, ModelRoute } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import * as P from "./policy.ts";

type Tier = P.Tier;
type Kind = P.Kind;
interface RouteState {
	/** Catalog name of the model doing this turn's work. */
	model: string;
	kind: Kind;
	turn: number;
	escalatedTurn?: number;
}
type Answers = Record<string, any>;
/** A Coxswain action awaiting its hindsight label; `at` is its position on the branch. */
interface Pending {
	id: string;
	of: string;
	desc: string;
	at: number;
}
interface Judgment {
	answers: Answers;
	raw: Record<string, Answers>;
	disagree: string[];
	ms: number;
}

const LOG = join(homedir(), ".pi", "agent", "coxswain", "judgments.jsonl");
const INPUTS = join(homedir(), ".pi", "agent", "coxswain", "inputs.jsonl"); // shortcut: unbounded; rotate when it gets large
const NOTE = "coxswain";
const MEMORY_ENTRY = "coxswain-memory";
const USAGE_ENTRY = "coxswain-usage";
const EVENT_MSG = "coxswain-event";
const TASK_ENTRY = "coxswain-task"; // legacy single summary, still read for old sessions
const SNIPPET_ENTRY = "coxswain-snippet";
const ASK_ANSWER = "rpiv:ask-user:answer"; // @juicesharp/rpiv-ask-user-question inbound answer channel; first answer wins
const ASK_BLOCKED = "rpiv:ask-user:blocked";
let idleTimer: ReturnType<typeof setTimeout> | undefined;
const askTimers = new Map<string, ReturnType<typeof setTimeout>>();

// Per-process runtime for the current user turn; the turn id itself is derived from the branch.
let rt = fresh();
function freshUsage() {
	return { calls: 0, failed: 0, promptTokens: 0, outputTokens: 0, cost: 0, byKind: {} as Record<string, { calls: number; promptTokens: number; cost: number }> };
}

function fresh() {
	return {
		turn: 0,
		decision: undefined as (Judgment & { turn: number }) | undefined,
		escalate: false,
		pendingNote: undefined as string | undefined,
		watching: false,
		driftNotedTurn: -1,
		settledTurn: -1,
		/** toolCallId -> P(needed again); "pending" while judged. */
		scores: new Map<string, number | "pending">(),
		autoTurns: 0,
		/** The watcher's latest estimate of steps left in this run (a P.STEPS key). */
		stepsLeft: "some",
		/** Catalog name of the model that did the last routed work, so the next turn judge knows who handled it. */
		lastModel: undefined as string | undefined,
		/** Actions awaiting the user's verdict: their next real message labels each one. */
		pending: [] as Pending[],
		/** Labeled when the agent stopped; judged again with the user's reply. */
		awaitingReply: [] as Pending[],
		/** Highest drift reading this turn that drew no warning. */
		quietDrift: 0,
		/** Decision-model usage since the last coxswain-usage entry. */
		usage: freshUsage(),
		/** In-flight snippet gate+rewrite; settle awaits it. */
		snippetUpdate: undefined as Promise<void> | undefined,
		lastGateAt: 0,
		snippetsInFlight: 0,
		summaryTimer: undefined as ReturnType<typeof setTimeout> | undefined,
	};
}

/** Actions Coxswain takes on its own; the user's next message says whether each was right. */
const LABELED = new Set(["route", "escalate", "steer", "tick-act", "auto-answer", "event-steer", "event-followUp", "event-wake", "settle-allow", "watch-quiet"]);

const STEER_DESC: Record<string, string> = {
	drifting: "Warned the agent it was drifting from the task",
	not_done: "Sent the agent back because the work did not look complete",
	unverified: "Sent the agent back to verify its claims with observed evidence",
	proceed: "Told the agent to proceed instead of waiting for the user's answer",
	unclear: "Told the agent to proceed on the likely reading of an unclear request",
};

function describe(kind: string, e: any): string {
	if (kind === "route") return `Routed the user's message to ${e.model} (${e.why})`;
	if (kind === "escalate") return `Escalated from ${e.from} to ${e.to} because the agent looked stuck`;
	if (kind === "steer") return STEER_DESC[e.why] ?? `Steered the agent (${e.why})`;
	if (kind === "tick-act") return "Started an autonomous turn while the user was idle";
	if (kind === "auto-answer") return `Answered the agent's question for the user: ${e.labels}`;
	if (kind === "settle-allow") return `Let the agent stop, judging the work done (done ${pct(e.done)}, verified ${pct(e.verified)})`;
	if (kind === "watch-quiet") return `Did not warn about drift (highest reading ${pct(e.p)})`;
	return `Delivered a background event to the agent (${kind.replace("event-", "")})`;
}

// ---------- helpers ----------

function log(ctx: ExtensionContext, kind: string, entry: object) {
	try {
		mkdirSync(join(homedir(), ".pi", "agent", "coxswain"), { recursive: true });
		appendFileSync(LOG, `${JSON.stringify({ at: new Date().toISOString(), session: ctx.sessionManager.getSessionId(), turn: rt.turn, kind, ...entry })}\n`);
	} catch {}
	if (LABELED.has(kind))
		rt.pending.push({
			id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
			of: kind === "steer" ? `steer:${(entry as any).why}` : kind,
			desc: describe(kind, entry),
			at: ctx.sessionManager.getBranch().length,
		});
}

/** Signature of a tool call, to notice when the agent re-runs one whose output was elided. */
const sig = (name: string, args: unknown) => `${name} ${JSON.stringify(args ?? {})}`;

function text(content: unknown, max = Number.POSITIVE_INFINITY): string {
	const s =
		typeof content === "string"
			? content
			: Array.isArray(content)
				? content.flatMap((b: any) => (b.type === "text" ? [b.text] : [])).join("\n")
				: "";
	return s.length > max ? `…${s.slice(-max)}` : s;
}

const isNote = (m: Message) => m.role === "user" && text(m.content).startsWith("[Coxswain]");
const lastRequestIndex = (msgs: readonly Message[]) => msgs.findLastIndex((m) => m.role === "user" && !isNote(m));

/** A compact trail of what the worker did since the request: calls, results, and what it said. */
function trail(msgs: readonly Message[], maxChars: number): string {
	const lines = msgs.flatMap((m): string[] => {
		if (m.role === "toolResult") return [`${m.isError ? "ERROR" : "ok"} ${m.toolName}: ${text(m.content).slice(0, 600)}`];
		if (m.role === "assistant")
			return m.content.flatMap((b: any) =>
				b.type === "toolCall" ? [`call ${b.name} ${JSON.stringify(b.arguments).slice(0, 300)}`] : b.type === "text" && b.text.trim() ? [`says: ${b.text.slice(0, 400)}`] : [],
			);
		if (isNote(m)) return [`harness: ${text(m.content).slice(0, 200)}`];
		return [];
	});
	let out = lines.join("\n");
	if (out.length > maxChars) out = `…${out.slice(-maxChars)}`;
	return out;
}

/** Recent conversation (user + assistant prose) from the session branch, newest last. */
function conversation(ctx: ExtensionContext, maxChars: number): string {
	const lines: string[] = [];
	for (const e of ctx.sessionManager.getBranch() as any[]) {
		const m = e.type === "message" ? e.message : undefined;
		if (m?.role === "user") lines.push(`user: ${text(m.content, 3000)}`);
		else if (m?.role === "assistant") {
			const t = text(m.content, 2000);
			if (t.trim()) lines.push(`assistant: ${t}`);
		}
	}
	const out = lines.join("\n\n");
	return out.length > maxChars ? `…${out.slice(-maxChars)}` : out || "(none, first message)";
}

/** One row per decision-model call, failures included, so a session's decision cost is answerable from local logs. */
function record(ctx: ExtensionContext, kind: string, model: string, r: any, ms: number) {
	const u = r?.usage;
	const row = { for: kind, model, ok: r?.stopReason === "stop", stop: r?.stopReason ?? "no model", error: r?.errorMessage?.slice(0, 200), promptTokens: u?.input ?? 0, outputTokens: u?.output ?? 0, cost: u?.cost?.total ?? 0, ms };
	log(ctx, "call", row);
	const t = rt.usage;
	t.calls++;
	if (!row.ok) t.failed++;
	t.promptTokens += row.promptTokens;
	t.outputTokens += row.outputTokens;
	t.cost += row.cost;
	const k = (t.byKind[kind] ??= { calls: 0, promptTokens: 0, cost: 0 });
	k.calls++;
	k.promptTokens += row.promptTokens;
	k.cost += row.cost;
}


/** Ask one or more decision models the same questions; average their answers and report where they disagree. */
async function judge(ctx: ExtensionContext, kind: string, ids: string[], state: Record<string, unknown>, questions: Record<string, any>, signal?: AbortSignal): Promise<Judgment | undefined> {
	const started = Date.now();
	const timeout = AbortSignal.timeout(P.TIMEOUT_MS);
	const task = taskOnBranch(ctx);
	if (task && !("task" in state)) state = { task, ...state };
	// LiteLLM files these under the session and kind, so /spend/logs can be filtered per session on a shared key.
	const headers = { "x-litellm-session-id": ctx.sessionManager.getSessionId(), "x-litellm-tags": `coxswain,kind:${kind}` };
	const results = await Promise.all(
		ids.map(async (id) => {
			const model = ctx.modelRegistry.findOfType("classifier", P.PROVIDER, id);
			const t0 = Date.now();
			const r: any = model
				? await ctx.modelRegistry
						.classify(model, { state, questions } as any, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, headers })
						.catch((e: unknown) => ({ stopReason: "error", errorMessage: String(e) }))
				: undefined;
			record(ctx, kind, id, r, Date.now() - t0);
			return r?.stopReason === "stop" ? ([id, r.answers as Answers] as const) : undefined;
		}),
	);
	const ok = results.filter((r): r is readonly [string, Answers] => !!r);
	if (!ok.length) return undefined;
	const raw = Object.fromEntries(ok);
	const answers: Answers = {};
	const disagree: string[] = [];
	for (const q of Object.keys(questions)) {
		const all = ok.map(([, a]) => a[q]).filter(Boolean);
		if (!all.length) continue;
		if (all[0].type === "bool") {
			const ps = all.map((a) => a.probability as number);
			answers[q] = { type: "bool", probability: ps.reduce((x, y) => x + y, 0) / ps.length };
			if (Math.max(...ps) - Math.min(...ps) > P.T.disagree) disagree.push(q);
		} else if (all[0].type === "choice") {
			const probs: Record<string, number> = {};
			for (const a of all) for (const [k, v] of Object.entries(a.probabilities as Record<string, number>)) probs[k] = (probs[k] ?? 0) + v / all.length;
			const choice = Object.entries(probs).sort((x, y) => y[1] - x[1])[0][0];
			answers[q] = { type: "choice", choice, confidence: probs[choice], probabilities: probs };
			if (new Set(all.map((a) => a.choice)).size > 1) disagree.push(q);
		} else answers[q] = all[0];
	}
	const ms = Date.now() - started;
	// Inputs and answers of every judgment, so policy changes can be replayed against real history.
	try {
		appendFileSync(INPUTS, `${JSON.stringify({ at: new Date().toISOString(), session: ctx.sessionManager.getSessionId(), turn: rt.turn, questions: Object.keys(questions), models: ids, state, answers, ms })}\n`);
	} catch {}
	return { answers, raw, disagree, ms };
}

const p = (j: Judgment | undefined, q: string) => (j?.answers[q]?.probability as number | undefined) ?? 0;
const pct = (x: number) => `${Math.round(x * 100)}%`;
const fill = (tpl: string, vars: Record<string, string>) => tpl.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "");
const note = (content: string) => ({ type: "custom_message" as const, customType: NOTE, content, display: true });

function budget(level: string, tier: Tier): Tier {
	if (level === "low") return Math.min(tier, 1) as Tier; // never deep
	if (level === "xhigh") return Math.max(tier, 1) as Tier; // never fast
	return tier;
}

/** The ladder's pick: the first catalog model the gateway serves for the tier and kind, then the same tier's general list. */
function modelFor(ctx: ExtensionContext, tier: Tier, kind: Kind) {
	for (const name of [...P.ROUTES[tier][kind], ...P.ROUTES[tier].general]) {
		const model = ctx.modelRegistry.find(P.PROVIDER, name);
		if (model) return model;
	}
}

const modelTier = (name: string | undefined): Tier => P.MODEL_TIER[name ?? ""] ?? P.FALLBACK_TIER;

function to(ctx: ExtensionContext, name: string | undefined, state?: RouteState): ModelRoute<RouteState> {
	const model = name ? ctx.modelRegistry.find(P.PROVIDER, name) : undefined;
	if (!model) throw new Error(`coxswain: ${name ? `${P.PROVIDER}/${name} is not served` : "the gateway serves no catalog model for this work"}`);
	return { model, thinkingLevel: P.THINKING[modelTier(name)], state };
}

function status(ctx: ExtensionContext, msg: string | undefined, key = "coxswain") {
	if (ctx.hasUI) ctx.ui.setStatus(key, msg);
}

const active = (ctx: ExtensionContext) => ctx.model?.provider === "coxswain";

// ---------- memory: what to send ----------

/** Judge, in parallel, every aged, large tool output not yet judged. Off the critical path. */
function scoreOutputs(ctx: ExtensionContext, msgs: readonly Message[]) {
	const i = lastRequestIndex(msgs);
	const request = text(msgs[i]?.content, 4000);
	const calls = new Map<string, any>(msgs.flatMap((m) => (m.role === "assistant" ? m.content.flatMap((b: any) => (b.type === "toolCall" ? [[b.id, b] as const] : [])) : [])));
	const results = msgs.filter((m): m is Extract<Message, { role: "toolResult" }> => m.role === "toolResult");
	for (const r of results.slice(0, -P.MEMORY_RULES.keepRecent)) {
		const out = text(r.content);
		if (out.length < P.MEMORY_RULES.minChars || rt.scores.has(r.toolCallId)) continue;
		const id = r.toolCallId;
		rt.scores.set(id, "pending");
		const state = {
			request,
			tool_call: `${r.toolName} ${JSON.stringify(calls.get(id)?.arguments ?? {}).slice(0, 500)}`,
			output: out.length > 4000 ? `${out.slice(0, 3000)}\n…\n${out.slice(-1000)}` : out,
			recent_steps: trail(msgs.slice(i + 1), 6000),
		};
		void judge(ctx, "score", [P.FAST], state, P.MEMORY).then((j) => {
			if (!j) return void rt.scores.delete(id); // retry next turn
			rt.scores.set(id, p(j, "needed"));
			log(ctx, "score", { tool: r.toolName, chars: out.length, needed: p(j, "needed"), ms: j.ms });
		});
	}
}

/** Elisions recorded on this branch: toolCallId -> stub. Branch-relative, so /tree and restarts stay consistent. */
function elidedOnBranch(ctx: ExtensionContext) {
	const m = new Map<string, string>();
	for (const e of ctx.sessionManager.getBranch() as any[]) if (e.type === "custom" && e.customType === MEMORY_ENTRY) m.set(e.data.toolCallId, e.data.stub);
	return m;
}

const estimate = (m: any) => JSON.stringify(m.content ?? "").length / 4;

/**
 * What the provider actually reported about the prompt cache, from the branch's assistant messages:
 * the context size of the last request, when `modelId`'s cache was last read or written (each use refreshes
 * the TTL), and the average output per request.
 */
function cacheFacts(ctx: ExtensionContext, modelId?: string) {
	const msgs = (ctx.sessionManager.getBranch() as any[]).filter((e) => e.type === "message" && e.message.role === "assistant" && e.message.usage).map((e) => e.message);
	const last = msgs.at(-1);
	const u = last?.usage;
	const used = msgs.findLast((m) => m.model === (modelId ?? last?.model) && (m.usage.cacheRead > 0 || m.usage.cacheWrite > 0));
	const recent = msgs.slice(-20);
	return {
		model: last?.model as string | undefined,
		/** Tokens in the last request, as the provider counted them. */
		context: u ? u.input + u.cacheRead + u.cacheWrite + u.output : 0,
		lastUsedAt: used ? (used.timestamp ?? 0) : 0,
		output: recent.length ? recent.reduce((s, m) => s + m.usage.output, 0) / recent.length : 1000,
	};
}

const warm = (model: any, lastUsedAt: number) => Date.now() - lastUsedAt < (model.promptCache?.short ?? 300) * 1000;

/**
 * Eliding the earliest candidate breaks the prompt cache from there on: the suffix is re-written once.
 * Worth it when the cache is cold anyway, the context is filling up, or the per-request saving over the
 * steps the watcher expects are left beats that one-time cost. Token counts are the provider's, scaled
 * per message by the character estimate.
 */
function worthEliding(ctx: ExtensionContext, msgs: any[], firstIdx: number, droppedChars: number) {
	const last = msgs.findLast((m) => m.role === "assistant");
	const model = (last && ctx.modelRegistry.find(last.provider, last.model)) ?? modelFor(ctx, P.FALLBACK_TIER, "general");
	if (!model) return { apply: false, why: "no pricing" };
	const f = cacheFacts(ctx, model.id);
	if (!warm(model, f.lastUsedAt)) return { apply: true, why: `cache cold (last used ${f.lastUsedAt ? `${Math.round((Date.now() - f.lastUsedAt) / 1000)}s ago` : "never"})` };
	if (f.context > model.contextWindow * P.MEMORY_RULES.pressure) return { apply: true, why: `context pressure (${Math.round(f.context / 1000)}k tokens)` };
	const scale = f.context ? f.context / Math.max(1, msgs.reduce((s, m) => s + estimate(m), 0)) : 1;
	const steps = P.STEPS[rt.stepsLeft] ?? P.STEPS.some;
	const saving = droppedChars * scale * model.cost.cacheRead * steps;
	const miss = msgs.slice(firstIdx).reduce((s, m) => s + estimate(m), 0) * scale * ((model.cost.cacheWrite || model.cost.input) - model.cost.cacheRead);
	return { apply: saving > miss, why: `saves ${(saving / 1e6).toFixed(4)} over ${steps} steps vs miss ${(miss / 1e6).toFixed(4)}` };
}

// ---------- ticks: when Pi would wait on the user ----------

async function idleTick(pi: ExtensionAPI, ctx: ExtensionContext) {
	if (!active(ctx) || !ctx.isIdle() || ctx.hasPendingMessages()) return;
	const j = await judge(ctx, "tick", P.ENSEMBLE, { conversation: conversation(ctx, P.MAX_STATE_CHARS - 4000) }, P.IDLE);
	log(ctx, "tick", { answers: j?.answers, ms: j?.ms });
	if (!j || p(j, "obvious_next") < P.T.obviousNext || p(j, "needs_user") >= P.T.needsUser || p(j, "consequential") >= P.T.consequential)
		return status(ctx, j ? `🧠 idle check: waiting on you (obvious ${pct(p(j, "obvious_next"))}, needs you ${pct(p(j, "needs_user"))}, risky ${pct(p(j, "consequential"))})` : "🧠 idle check: judge unavailable");
	if (!ctx.isIdle()) return; // the user came back while we judged
	rt.autoTurns++;
	log(ctx, "tick-act", { p: p(j, "obvious_next") });
	pi.sendUserMessage(fill(P.NOTES.tick, { s: String(Math.round(P.TICK.idleAfterMs / 1000)), p: pct(p(j, "obvious_next")) }));
}

/** Judge an open ask_user_question now; if every answer is predictable and low-stakes, answer it later unless the user does. */
async function askTick(pi: ExtensionAPI, ctx: ExtensionContext, toolCallId: string, questions: any[]) {
	if (!Array.isArray(questions) || questions.some((q) => q.multiSelect || !q.options?.length)) return;
	const conv = conversation(ctx, 20_000);
	const js = await Promise.all(questions.map((q) => judge(ctx, "ask", P.ENSEMBLE, { conversation: conv, question: q.question }, P.askQuestions(q.options))));
	const picks = js.map((j, i) => ({ i, idx: Number(j?.answers.pick?.choice), conf: j?.answers.pick?.confidence ?? 0, cons: p(j, "consequential") }));
	log(ctx, "ask", { picks, ms: Math.max(...js.map((j) => j?.ms ?? 0)) });
	if (js.some((j) => !j) || picks.some((x) => x.conf < P.T.autoAnswer || x.cons >= P.T.consequential)) return;
	const labels = picks.map((x) => questions[x.i].options[x.idx].label).join(", ");
	const min = String(Math.round(P.TICK.askAfterMs / 60_000));
	status(ctx, `🧠 will answer "${labels}" in ${min}m unless you do`);
	askTimers.set(
		toolCallId,
		setTimeout(() => {
			log(ctx, "auto-answer", { labels });
			pi.events.emit(ASK_ANSWER, {
				toolCallId,
				answers: picks.map((x) => ({ questionIndex: x.i, optionIndexes: [x.idx] })),
				globalNote: fill(P.NOTES.askAnswered, { min, p: picks.map((x) => pct(x.conf)).join(", ") }),
			});
		}, P.TICK.askAfterMs),
	);
}

const tierOf = (name: string | undefined) => {
	const i = (P.TIERS as readonly string[]).indexOf(name ?? "");
	return i < 0 ? undefined : (i as Tier);
};

/**
 * The judges' own `model` pick routes the work: the likeliest catalog model that the gateway serves and the
 * thinking level allows. The tier-and-kind ladder's pick is worked out beside it for the log, and stands in
 * when the judges give no usable pick. A correction moves to the ladder's model one tier above the previous
 * one (the deep tier stays deep), unless the pick is already there. A drop to a cheaper tier waits while the current model's cache is
 * warm and staying is cheaper over the steps the judges expect.
 */
function choose(ctx: ExtensionContext, j: Judgment | undefined, prev: RouteState | undefined, level: string): { model?: string; kind: Kind; picked?: string; ladder?: string; why: string } {
	const last = prev?.model ?? rt.lastModel;
	const usable = (name: string) => name in P.MODEL_TIER && budget(level, modelTier(name)) === modelTier(name) && !!ctx.modelRegistry.find(P.PROVIDER, name);
	if (!j) {
		const kind = prev?.kind ?? "general";
		return { model: last && usable(last) ? last : modelFor(ctx, budget(level, P.FALLBACK_TIER), kind)?.id, kind, why: "decider unavailable" };
	}
	const kind = (j.answers.kind && j.answers.kind.choice in P.KINDS ? j.answers.kind.choice : "general") as Kind;
	const from = last === undefined ? undefined : modelTier(last);
	// The lowest tier a correction of the previous work may route to.
	const floor = from !== undefined && p(j, "correction") >= P.T.correction ? (Math.min(from + 1, 2) as Tier) : undefined;

	// The ladder: the highest tier the averaged judges doubt their way past (the choice answer when they carry no probabilities), then the kind's list.
	const tiers = j.answers.tier?.probabilities as Record<string, number> | undefined;
	const doubted = ([2, 1, 0] as Tier[]).find((t) => tiers && (tiers[P.TIERS[t]] ?? 0) >= P.T.tierDoubt);
	let ladderTier = (doubted ?? tierOf(j.answers.tier?.choice)) ?? P.FALLBACK_TIER;
	if (floor !== undefined) ladderTier = Math.max(ladderTier, floor) as Tier;
	const ladder = modelFor(ctx, budget(level, ladderTier), kind)?.id;

	const models = (j.answers.model?.probabilities ?? {}) as Record<string, number>;
	const picked = Object.keys(models).filter(usable).sort((a, b) => models[b] - models[a])[0];
	let model = picked ?? ladder;
	const why = [picked ? `${picked} ${pct(models[picked])}` : "no model pick", ladder === model ? "ladder agrees" : `ladder ${ladder}`];
	if (floor !== undefined && modelTier(model) < floor) {
		model = modelFor(ctx, budget(level, floor), kind)?.id ?? model;
		why.push("correction ↑");
	}
	if (last && model && from !== undefined && modelTier(model) < from && usable(last)) {
		const stay = switchCost(ctx, ctx.modelRegistry.find(P.PROVIDER, last), ctx.modelRegistry.find(P.PROVIDER, model), P.STEPS[j.answers.steps?.choice] ?? P.STEPS.some);
		if (stay) {
			why.push(stay);
			model = last;
		}
	}
	return { model, kind, picked, ladder, why: why.join(" · ") };
}

/** If staying on tier `from` costs less than moving to `to` (rewriting the context into a cold cache), say why. */
function switchCost(ctx: ExtensionContext, a: any, b: any, steps: number): string | undefined {
	if (!a || !b) return;
	const f = cacheFacts(ctx, a.id);
	if (!f.context || !warm(a, f.lastUsedAt)) return;
	const write = (m: any) => m.cost.cacheWrite || m.cost.input;
	const stay = steps * (f.context * a.cost.cacheRead + f.output * a.cost.output);
	const move = f.context * write(b) + (steps - 1) * f.context * b.cost.cacheRead + steps * f.output * b.cost.output;
	if (stay >= move) return;
	return `${a.id} cache warm (${Math.round((Date.now() - f.lastUsedAt) / 1000)}s): staying $${(stay / 1e6).toFixed(3)} < switching $${(move / 1e6).toFixed(3)}`;
}

/**
 * Write this turn's decision-model usage and the worker's cost (actual, and repriced at the top tier) into the
 * session as a coxswain-usage entry. Late calls (ticks, watchers that finish after settling) land in the next one.
 */
function flushUsage(pi: ExtensionAPI, ctx: ExtensionContext) {
	const branch = ctx.sessionManager.getBranch() as any[];
	const since = branch.findLastIndex((e) => e.type === "custom" && e.customType === USAGE_ENTRY) + 1;
	const top = modelFor(ctx, 2, "general");
	let cost = 0;
	let atTop = 0;
	for (const e of branch.slice(since)) {
		const u = e.type === "message" && e.message.role === "assistant" ? e.message.usage : undefined;
		if (!u) continue;
		cost += u.cost?.total ?? 0;
		atTop += top ? (u.input * top.cost.input + u.output * top.cost.output + u.cacheRead * top.cost.cacheRead + u.cacheWrite * top.cost.cacheWrite) / 1e6 : 0;
	}
	if (!rt.usage.calls && !cost) return;
	pi.appendEntry(USAGE_ENTRY, { turn: rt.turn, decision: rt.usage, worker: { cost, atTop, top: top?.id } });
	rt.usage = freshUsage();
}

// ---------- hindsight: was each action right? ----------

/** Labels in flight; shutdown waits for them so a `pi -p` run or subagent still gets its last labels. */
const labeling = new Set<Promise<void>>();

/** Judge each action against what happened after it; the latest label per action id wins in /coxswain. */
function label(ctx: ExtensionContext, items: Pending[], reply?: string) {
	const run = labelNow(ctx, items, reply).catch(() => {});
	labeling.add(run);
	void run.finally(() => labeling.delete(run));
}

async function labelNow(ctx: ExtensionContext, items: Pending[], reply?: string) {
	if (!items.length) return;
	const branch = ctx.sessionManager.getBranch() as any[];
	const msgs = (from: number, to?: number) => branch.slice(from, to).filter((e) => e.type === "message").map((e) => e.message);
	await Promise.all(
		items.map(async (it) => {
			const state = {
				action: it.desc,
				before: trail(msgs(Math.max(0, it.at - 12), it.at), 4000) || "(nothing)",
				after: trail(msgs(it.at), 16_000) || "(nothing yet)",
				user_reply: reply?.slice(0, 3000) ?? "(none yet: the agent stopped and the user has not replied)",
			};
			const j = await judge(ctx, "hindsight", P.ENSEMBLE, state, P.HINDSIGHT);
			if (j) log(ctx, "outcome", { id: it.id, of: it.of, wrong: p(j, "right") <= P.T.wrong, unsure: p(j, "right") > P.T.wrong && p(j, "right") < P.T.right, right: p(j, "right"), source: reply === undefined ? "hindsight" : "reply" });
		}),
	);
}

// ---------- snippets: goal, summary, waiting_for, status ----------

const SNIPPET_NAMES = Object.keys(P.SNIPPETS) as P.SnippetName[];

/** Latest text of each snippet on this branch, with the branch index it was written at. Follows /tree and restarts. */
function snippets(ctx: ExtensionContext) {
	const out: Partial<Record<P.SnippetName, { text: string; at: number; time: number }>> = {};
	(ctx.sessionManager.getBranch() as any[]).forEach((e, at) => {
		if (e.type === "custom" && e.customType === SNIPPET_ENTRY && e.data.name in P.SNIPPETS) out[e.data.name as P.SnippetName] = { text: e.data.text, at, time: Date.parse(e.timestamp) || 0 };
	});
	return out;
}

/** What every judge reads as `task`: the goal, what's settled, and what the session is waiting on. */
function taskOnBranch(ctx: ExtensionContext): string | undefined {
	const sn = snippets(ctx);
	const parts = [sn.goal && `Goal: ${sn.goal.text}`, sn.summary && `Summary: ${sn.summary.text}`, sn.waiting_for && sn.waiting_for.text !== P.SNIPPETS.waiting_for.empty && `Waiting for: ${sn.waiting_for.text}`].filter(Boolean);
	if (parts.length) return parts.join("\n");
	return (ctx.sessionManager.getBranch() as any[]).findLast((x) => x.type === "custom" && x.customType === TASK_ENTRY)?.data.task;
}

const watchingList = () =>
	[...watchers.values()].filter((w) => w.status === "running" && !w.stopped).map((w) => `${w.id}: ${short(w.command, 80)} (${w.purpose || "no purpose"})`).join("\n") || "(nothing)";

/** Ask every snippet's gate question in one call, then rewrite the ones that said yes, in the background. */
async function updateSnippets(pi: ExtensionAPI, ctx: ExtensionContext, latest?: string, extra?: string) {
	const cur = snippets(ctx);
	const since = Math.min(...SNIPPET_NAMES.map((n) => cur[n]?.at ?? 0));
	const branch = ctx.sessionManager.getBranch() as any[];
	// The user's own messages count as activity: ones typed mid-run never reach before_agent_start as `latest`.
	const msgs = branch.slice(since).filter((e) => e.type === "message").map((e) => e.message);
	const steps = msgs.map((m) => (m.role === "user" ? `user: ${text(m.content, 1500)}` : trail([m], 4000))).filter(Boolean).join("\n").slice(-12_000);
	const activity = [steps, extra].filter(Boolean).join("\n") || "(none)";
	if (latest === undefined) {
		const lastUser = msgs.findLast((m) => m.role === "user" && !text(m.content, 20).startsWith("[Coxswain]"));
		if (lastUser) latest = text(lastUser.content, 4000);
	}
	const watching = watchingList();
	const newest = Math.max(0, ...SNIPPET_NAMES.map((n) => cur[n]?.time ?? 0));
	const state = {
		...Object.fromEntries(SNIPPET_NAMES.map((n) => [n, cur[n]?.text ?? P.SNIPPETS[n].empty])),
		new_activity: activity,
		latest_user_message: latest?.slice(0, 4000) ?? "(none)",
		watching,
		since_update: newest ? `${Math.round((Date.now() - newest) / 1000)}s` : "never",
	};
	rt.lastGateAt = Date.now();
	const j = await judge(ctx, "snippet", [P.FAST], state, P.SNIPPET_GATE);
	if (!j) return;
	const yes = SNIPPET_NAMES.filter((n) => p(j, `update_${n}`) >= P.T.snippet);
	log(ctx, "snippet-gate", { yes, answers: Object.fromEntries(SNIPPET_NAMES.map((n) => [n, p(j, `update_${n}`)])) });
	await Promise.all(yes.map((n) => rewriteSnippet(pi, ctx, n, cur[n]?.text, activity, latest, watching)));
}

async function rewriteSnippet(pi: ExtensionAPI, ctx: ExtensionContext, name: P.SnippetName, prev: string | undefined, activity: string, latest: string | undefined, watching: string) {
	const model = ctx.modelRegistry.find(P.PROVIDER, P.SNIPPET_MODEL);
	if (!model) return;
	const sn = P.SNIPPETS[name];
	const input = fill(P.SNIPPET_INPUT, { name: name.replace("_", " "), prev: prev ?? sn.empty, conversation: conversation(ctx, 10_000), activity, latest: latest?.slice(0, 4000) ?? "(none)", watching });
	const t0 = Date.now();
	const msg: any = await ctx.modelRegistry
		.complete(model, { systemPrompt: fill(sn.prompt, { words: String(sn.words) }), messages: [{ role: "user", content: input, timestamp: Date.now() }] } as any, {
			signal: AbortSignal.timeout(P.SNIPPET_TIMEOUT_MS),
			headers: { "x-litellm-session-id": ctx.sessionManager.getSessionId(), "x-litellm-tags": `coxswain,kind:snippet,snippet:${name}` },
		} as any)
		.catch((e: unknown) => ({ stopReason: "error", errorMessage: String(e) }));
	record(ctx, `snippet:${name}`, P.SNIPPET_MODEL, msg, Date.now() - t0);
	// The LiteLLM responses path can return the text twice with junk between; the last text block is the clean one.
	const blocks = (Array.isArray(msg.content) ? msg.content : []).filter((b: any) => b.type === "text" && b.text.trim());
	const text_ = String(blocks.at(-1)?.text ?? "").trim();
	if (msg.stopReason !== "stop" || !text_ || text_.length > sn.words * 12) return;
	pi.appendEntry(SNIPPET_ENTRY, { name, text: text_, turn: rt.turn });
	log(ctx, "snippet", { name, text: text_.slice(0, 400) });
	if (name === "status") status(ctx, `🧠 ${text_}`, "coxswain-status");
}

/** Gate and rewrite, one at a time. Tool-step triggers are throttled and skipped while one is running. */
function runSnippets(pi: ExtensionAPI, ctx: ExtensionContext, opts: { latest?: string; throttle?: boolean; extra?: string } = {}) {
	if (opts.throttle && (rt.snippetsInFlight > 0 || Date.now() - rt.lastGateAt < P.SNIPPET_GATE_EVERY_MS)) return;
	rt.snippetsInFlight++;
	rt.snippetUpdate = (rt.snippetUpdate ?? Promise.resolve())
		.then(() => updateSnippets(pi, ctx, opts.latest, opts.extra))
		.catch(() => {})
		.finally(() => void rt.snippetsInFlight--);
}

/** Show only the session's summary snippet on /summary or after a long idle. */
async function showSummary(ctx: ExtensionContext, idle = false) {
	try {
		if (!ctx.hasUI || (idle && !ctx.isIdle())) return;
	} catch {
		return; // ctx went stale (session replaced or shut down)
	}
	await rt.snippetUpdate;
	const summary = snippets(ctx).summary?.text;
	if (!summary) return idle ? undefined : ctx.ui.notify("No summary yet; it will appear after the session makes progress.", "info");
	ctx.ui.notify(summary, "info");
}

// ---------- watch: background commands, screened per event ----------

type Watcher = {
	id: string;
	command: string;
	purpose: string;
	child: ChildProcess;
	ctx: ExtensionContext;
	buf: string;
	tail: string;
	burstStart?: number;
	quiet?: ReturnType<typeof setTimeout>;
	seen: Map<string, number>;
	status: string;
	delivered: number;
	stopped?: boolean;
};
const watchers = new Map<string, Watcher>();
let wakes: number[] = [];

function killWatchers() {
	for (const w of watchers.values()) {
		w.stopped = true;
		clearTimeout(w.quiet);
		try {
			if (w.child.pid) process.kill(-w.child.pid, "SIGTERM");
		} catch {}
	}
	watchers.clear();
}

function onOutput(pi: ExtensionAPI, w: Watcher, data: Buffer) {
	const t = data.toString();
	w.buf += t;
	w.tail = (w.tail + t).slice(-P.WATCH_RULES.maxChars);
	w.burstStart ??= Date.now();
	clearTimeout(w.quiet);
	if (Date.now() - w.burstStart >= P.WATCH_RULES.maxBurstMs) return burst(pi, w, "printed output");
	w.quiet = setTimeout(() => burst(pi, w, "printed output"), P.WATCH_RULES.quietMs);
}

function burst(pi: ExtensionAPI, w: Watcher, event: string) {
	clearTimeout(w.quiet);
	const output = w.buf.slice(-P.WATCH_RULES.maxChars);
	w.buf = "";
	w.burstStart = undefined;
	if (!output.trim()) return;
	const print = output.replace(/\d+/g, "#").replace(/\s+/g, " ").slice(-500);
	if (Date.now() - (w.seen.get(print) ?? 0) < P.WATCH_RULES.dedupeMs) return;
	w.seen.set(print, Date.now());
	void screen(pi, w, output, event).catch(() => {});
}

/** One judgment per event: drop it, hold it for the next turn, interrupt the running agent, or wake an idle one. */
async function screen(pi: ExtensionAPI, w: Watcher, output: string, event: string, exit = false) {
	const ctx = w.ctx;
	const j = await judge(ctx, "event", [P.FAST], { conversation: conversation(ctx, 6000), recent_steps: trail((ctx.sessionManager.getBranch() as any[]).filter((e) => e.type === "message").slice(-30).map((e) => e.message), 6000) || "(none)", command: w.command, purpose: w.purpose || "(not stated)", event, output }, P.EVENT);
	const [rel, urg, act] = [p(j, "relevant"), p(j, "urgent"), p(j, "actionable")];
	let how: "drop" | "steer" | "followUp" | "nextTurn" | "wake" = "drop";
	if (j && rel >= P.T.eventRelevant) {
		// A relevant exit is the result the agent was waiting for: deliver it now.
		const pressing = exit || urg >= P.T.eventUrgent;
		if (!ctx.isIdle()) how = pressing ? "steer" : act >= P.T.eventActionable ? "followUp" : "nextTurn";
		else {
			wakes = wakes.filter((t) => Date.now() - t < 3_600_000);
			how = (pressing || act >= P.T.eventActionable) && wakes.length < P.WATCH_RULES.maxWakesPerHour ? "wake" : "nextTurn";
		}
	}
	log(ctx, `event-${how}`, { watch: w.id, event, relevant: rel, urgent: urg, actionable: act, chars: output.length });
	// What the session waits on changes when a watcher ends or news lands while idle; a running or woken agent's steps refresh it anyway.
	if (exit || (how !== "drop" && how !== "wake" && ctx.isIdle()))
		runSnippets(pi, ctx, { extra: `watcher ${w.id} (${short(w.command, 80)}) ${event}${exit ? "; it is no longer running" : ""}:\n${output.trim().slice(-2000)}` });
	status(ctx, `\u{1F441} ${w.id} ${event}: ${how === "drop" ? "ignored" : how} (relevant ${pct(rel)})`);
	if (how === "drop") return;
	w.delivered++;
	const content = fill(P.NOTES.event, { id: w.id, command: short(w.command, 80), event, relevant: pct(rel), urgent: pct(urg), output: output.trim() });
	if (how === "wake") wakes.push(Date.now());
	pi.sendMessage({ customType: EVENT_MSG, content, display: true }, how === "wake" ? { triggerTurn: true } : { deliverAs: how });
}

function startWatch(pi: ExtensionAPI, ctx: ExtensionContext, command: string, purpose: string, id = `w${watchers.size + 1}`): Watcher {
	const child = spawn("bash", ["-lc", command], { cwd: ctx.cwd, stdio: ["ignore", "pipe", "pipe"], detached: true });
	const w: Watcher = { id, command, purpose, child, ctx, buf: "", tail: "", seen: new Map(), status: "running", delivered: 0 };
	watchers.set(id, w);
	child.stdout?.on("data", (d) => onOutput(pi, w, d));
	child.stderr?.on("data", (d) => onOutput(pi, w, d));
	child.on("exit", (code, signal) => {
		w.status = signal ? `killed (${signal})` : `exited ${code}`;
		clearTimeout(w.quiet);
		w.buf = ""; // the exit carries the last output (w.tail), so pending output is not judged twice
		if (w.stopped) return;
		void screen(pi, w, w.tail || "(no output)", signal ? `was killed by ${signal}` : `exited with code ${code}`, true).catch(() => {});
	});
	return w;
}

// ---------- extension ----------

export default function (pi: ExtensionAPI) {
	pi.on("session_start", (_event, ctx) => {
		killWatchers();
		// Standing feeds: their events are screened like any watch, against the session's task.
		if (active(ctx))
			for (const src of P.SOURCES)
				if (!src.needs || existsSync(join(ctx.cwd, src.needs))) startWatch(pi, ctx, src.command.replace(/^~/, homedir()), src.purpose, src.id);
		rt = fresh();
		clearTimeout(idleTimer);
		for (const t of askTimers.values()) clearTimeout(t);
		askTimers.clear();
	});
	pi.on("input", () => clearTimeout(idleTimer));
	pi.on("session_shutdown", async () => {
		killWatchers();
		clearTimeout(idleTimer);
		clearTimeout(rt.summaryTimer); // a timer firing after shutdown touches a stale ctx and kills the process
		// Labels and snippet rewrites still in flight: a pi -p run or subagent should leave them on disk.
		await Promise.race([Promise.allSettled([...labeling, rt.snippetUpdate]), new Promise((r) => setTimeout(r, 15_000))]);
	});

	pi.registerTool({
		name: "watch",
		label: "Watch",
		description:
			"Run a long-lived command in the background (CI checks, a dev server, a log tail, a deploy, a slow test run) and be told only when its output matters. Coxswain judges each burst of output, and the exit, against the conversation: urgent events interrupt you, relevant ones arrive with your next turn, noise is dropped, and an idle session is woken for events you can act on. Use it instead of sleeping, polling, or blocking on slow commands.",
		promptSnippet: "Run a background command; get notified only when its output matters",
		promptGuidelines: [
			"Use watch instead of sleep loops, polling, or blocking on slow commands, and keep working while it runs.",
			"State the purpose (what you are waiting for or watching for); relevance is judged against it.",
			"After delegating a Brightbot job, watch `~/.pi/agent/coxswain/sources/coxswain-source brightbot <job-id>` instead of polling it: replies, interventions, and the terminal state are delivered to you.",
			"GitHub (notifications, your PRs' checks and reviews) and beads are already watched as standing feeds; see watch list.",
		],
		parameters: Type.Object({
			action: StringEnum(["start", "stop", "list"] as const),
			command: Type.Optional(Type.String({ description: "Shell command to run in the background (start)" })),
			purpose: Type.Optional(Type.String({ description: "What you are waiting for or watching for (start)" })),
			id: Type.Optional(Type.String({ description: "Watcher id, e.g. w1 (stop)" })),
		}),
		async execute(_toolCallId, params: any, _signal, _onUpdate, ctx) {
			const reply = (text: string) => ({ content: [{ type: "text" as const, text }], details: {} });
			if (params.action === "start") {
				if (!params.command) return reply("start needs a command");
				const w = startWatch(pi, ctx, params.command, params.purpose ?? "");
				log(ctx, "watch-start", { watch: w.id, command: params.command.slice(0, 300), purpose: params.purpose });
				return reply(`Watching \`${params.command}\` as ${w.id} (pid ${w.child.pid}). Relevant output will be delivered to you; don't poll it. Stop it with watch {action: "stop", id: "${w.id}"}.`);
			}
			if (params.action === "stop") {
				const w = params.id && watchers.get(params.id);
				if (!w) return reply(`No watcher ${params.id ?? ""}. Running: ${[...watchers.keys()].join(", ") || "none"}`);
				w.stopped = true;
				try {
					if (w.child.pid) process.kill(-w.child.pid, "SIGTERM");
				} catch {}
				return reply(`Stopped ${w.id}.`);
			}
			const rows = [...watchers.values()].map((w) => `${w.id}  ${w.status}  ${w.delivered} delivered  ${short(w.command, 60)}  — ${w.purpose || "no purpose"}`);
			return reply(rows.join("\n") || "No watchers.");
		},
	});

	// Settled: tick once after a while to see if there's an obvious next step.
	pi.on("agent_settled", (_event, ctx) => {
		clearTimeout(idleTimer);
		if (!active(ctx)) return;
		flushUsage(pi, ctx);
		// Label this run's actions now, so unattended runs get labels; the user's reply re-labels them.
		if (rt.quietDrift >= P.T.nearMiss && rt.driftNotedTurn !== rt.turn) log(ctx, "watch-quiet", { p: rt.quietDrift });
		rt.quietDrift = 0;
		const items = rt.pending;
		rt.pending = [];
		rt.awaitingReply.push(...items);
		void label(ctx, items);
		// Fold what the run established into the snippets before the next judgment needs them.
		status(ctx, undefined, "coxswain-status");
		runSnippets(pi, ctx);
		clearTimeout(rt.summaryTimer);
		rt.summaryTimer = setTimeout(() => void showSummary(ctx, true), P.SUMMARY_IDLE_MS);
		if (rt.autoTurns >= P.TICK.maxAutoTurns) return;
		idleTimer = setTimeout(() => void idleTick(pi, ctx).catch(() => {}), P.TICK.idleAfterMs);
	});

	// A question closed (answered by anyone, or cancelled): drop our pending answer.
	pi.events.on(ASK_BLOCKED, (data: any) => {
		if (data?.active !== false || !askTimers.has(data.toolCallId)) return;
		clearTimeout(askTimers.get(data.toolCallId));
		askTimers.delete(data.toolCallId);
	});

	// Each request: send aged tool outputs as stubs once eliding them pays for the cache miss.
	pi.on("context", (event, ctx) => {
		if (!active(ctx)) return;
		const msgs = event.messages as any[];
		const elided = elidedOnBranch(ctx);
		const cands = msgs.flatMap((m, idx) => {
			const s = m.role === "toolResult" && !elided.has(m.toolCallId) ? rt.scores.get(m.toolCallId) : undefined;
			return typeof s === "number" && s < P.T.needed ? [{ idx, m, s }] : [];
		});
		if (cands.length) {
			const d = worthEliding(ctx, msgs, cands[0].idx, cands.reduce((n, c) => n + estimate(c.m), 0));
			if (d.apply) {
				for (const c of cands) {
					const stub = fill(P.NOTES.elided, { chars: String(text(c.m.content).length), tool: c.m.toolName, p: pct(c.s) });
					const call = msgs.flatMap((m) => (m.role === "assistant" ? m.content : [])).find((b: any) => b.type === "toolCall" && b.id === c.m.toolCallId);
					pi.appendEntry(MEMORY_ENTRY, { toolCallId: c.m.toolCallId, stub, needed: c.s, sig: call && sig(call.name, call.arguments) });
					elided.set(c.m.toolCallId, stub);
				}
				status(ctx, `🧠 elided ${cands.length} output(s): ${d.why}`);
			}
			log(ctx, "elide", { n: cands.length, chars: cands.reduce((n, c) => n + text(c.m.content).length, 0), apply: d.apply, why: d.why });
		}
		if (!elided.size) return;
		return { messages: msgs.map((m) => (m.role === "toolResult" && elided.has(m.toolCallId) ? { ...m, content: [{ type: "text", text: elided.get(m.toolCallId) }] } : m)) };
	});

	// Each message: one ensemble judgment drives routing (in route) and, if the request is unclear, a steer.
	pi.on("before_agent_start", async (event, ctx) => {
		if (!active(ctx)) return;
		// Turn id = real user messages on this branch, so it survives restarts and follows /tree.
		rt.turn = (ctx.sessionManager.getBranch() as any[]).filter((e) => e.type === "message" && e.message.role === "user").length + 1;
		rt.escalate = false;
		rt.pendingNote = undefined;
		rt.quietDrift = 0;
		clearTimeout(idleTimer);
		// Custom messages (watch events injected via sendCustomMessage) carry no prompt; treat them as system-injected.
		const prompt = typeof event.prompt === "string" ? event.prompt : "";
		if (!prompt.startsWith("[Coxswain]")) {
			rt.autoTurns = 0;
			// Off the critical path: the turn judge uses the previous summary; later judges get the update.
			clearTimeout(rt.summaryTimer);
			runSnippets(pi, ctx, { latest: prompt });
		}
		if (rt.lastModel === undefined) {
			// After a restart, the branch's last assistant message says who did the previous work.
			const last = (ctx.sessionManager.getBranch() as any[]).findLast((e) => e.type === "message" && e.message.role === "assistant")?.message;
			if (last && last.model in P.MODEL_TIER) rt.lastModel = last.model;
		}
		const previous_model = rt.lastModel ?? "(none yet)";
		const j = await judge(ctx, "turn", P.ENSEMBLE, { latest_user_message: prompt.slice(0, 6000), previous_model, conversation: conversation(ctx, P.MAX_STATE_CHARS - 9000) }, P.TURN, ctx.signal);
		rt.decision = j ? { ...j, turn: rt.turn } : undefined;
		log(ctx, "turn", { prompt: prompt.slice(0, 300), answers: j?.answers, raw: j?.raw, disagree: j?.disagree, ms: j?.ms });
		// The user's reply is the best evidence for everything Coxswain did since their last message.
		if (!prompt.startsWith("[Coxswain]")) {
			const items = [...rt.awaitingReply, ...rt.pending];
			rt.awaitingReply = [];
			rt.pending = [];
			void label(ctx, items, prompt);
		}
		if (j && p(j, "clear") < P.T.clear) {
			log(ctx, "steer", { why: "unclear", p: p(j, "clear") });
			return { message: { customType: NOTE, content: fill(P.NOTES.unclear, { p: pct(p(j, "clear")) }), display: true }, systemPrompt: `${event.systemPrompt}\n\n${P.PROACTIVE}` };
		}
		return { systemPrompt: `${event.systemPrompt}\n\n${P.PROACTIVE}` };
	});

	pi.registerVirtualModel<RouteState>({
		provider: "coxswain",
		id: "auto",
		name: "Coxswain (decision-model harness)",
		thinkingLevels: ["low", "medium", "high", "xhigh"],
		contextWindow: 272_000, // smallest tier
		maxTokens: 128_000,
		async route(req, ctx) {
			if (req.reason === "direct") return to(ctx, modelFor(ctx, P.FALLBACK_TIER, "general")?.id); // compaction etc: the standard tier's general model
			if (req.reason === "retry" && req.failed) return { model: req.failed.model, thinkingLevel: req.failed.thinkingLevel ?? "medium" };
			const s = req.state;
			if (req.reason === "user" || !s?.model || s.turn !== rt.turn) {
				let j = rt.decision?.turn === rt.turn ? rt.decision : undefined;
				if (!j) {
					const i = lastRequestIndex(req.messages);
					j = await judge(ctx, "route", P.ENSEMBLE, { latest_user_message: text(req.messages[i]?.content, 6000), conversation: "(not available)" }, P.TURN, req.signal) as any;
				}
				const { model, kind, picked, ladder, why } = choose(ctx, j, s, req.thinkingLevel);
				const route = to(ctx, model, { model: model as string, kind, turn: rt.turn });
				rt.lastModel = model;
				const split = j?.disagree.length ? ` · split on ${j.disagree.join(",")}` : "";
				status(ctx, `🧠 ${why}${split} → ${model}${j ? ` (${j.ms}ms)` : ""}`);
				// `model` did the work, `picked` is the judges' own pick, `ladder` is what the tier-and-kind ladder would have routed.
				log(ctx, "route", { model, picked, ladder, tier: P.TIERS[modelTier(model)], workKind: kind, why });
				return route;
			}
			// The watcher judged the worker stuck: move to the ladder's model one tier up, once per user turn.
			const from = modelTier(s.model);
			if (rt.escalate && from < 2 && s.escalatedTurn !== rt.turn) {
				rt.escalate = false;
				const model = modelFor(ctx, budget(req.thinkingLevel, (from + 1) as Tier), s.kind)?.id;
				if (model && modelTier(model) > from) {
					status(ctx, `🧠 stuck → escalating to ${model}`);
					log(ctx, "escalate", { from: s.model, to: model });
					rt.lastModel = model;
					return to(ctx, model, { ...s, model, escalatedTurn: rt.turn });
				}
			}
			// Tool follow-ups stay on the turn's model so the prompt cache holds.
			return req.previous ? { model: req.previous.model, thinkingLevel: req.previous.thinkingLevel ?? "medium" } : to(ctx, s.model);
		},
	});

	// Each tool step: deliver any finished watcher verdict, then start a new one without blocking the worker.
	pi.on("turn_end", async (event, ctx) => {
		if (!active(ctx)) return;
		const entries = rt.pendingNote ? [note(rt.pendingNote)] : [];
		rt.pendingNote = undefined;
		if (event.toolResults.length) scoreOutputs(ctx, event.context.llmMessages);
		if (event.toolResults.length) runSnippets(pi, ctx, { throttle: true });
		if (event.toolResults.length && !rt.watching) {
			const msgs = event.context.llmMessages;
			const i = lastRequestIndex(msgs);
			const request = text(msgs[i]?.content, 4000);
			const turn = rt.turn;
			rt.watching = true;
			judge(ctx, "watch", [P.FAST], { request, recent_steps: trail(msgs.slice(i + 1), 20_000) }, P.WATCH)
				.then((j) => {
					if (!j || turn !== rt.turn) return;
					log(ctx, "watch", { answers: j.answers, ms: j.ms });
					if (j.answers.steps_left?.choice) rt.stepsLeft = j.answers.steps_left.choice;
					if (p(j, "drifting") < P.T.drifting) rt.quietDrift = Math.max(rt.quietDrift, p(j, "drifting"));
					if (p(j, "stuck") >= P.T.stuck) rt.escalate = true;
					if (p(j, "drifting") >= P.T.drifting && rt.driftNotedTurn !== turn) {
						rt.driftNotedTurn = turn;
						rt.pendingNote = fill(P.NOTES.drifting, { p: pct(p(j, "drifting")), request: (taskOnBranch(ctx) ?? request).slice(0, 700) });
						log(ctx, "steer", { why: "drifting", p: p(j, "drifting") });
					}
				})
				.finally(() => {
					rt.watching = false;
				});
		}
		if (entries.length) return { entries: [...event.entries, ...entries] }; // returned entries replace earlier handlers' proposals
	});

	// Before stopping: is it done, and is it verified? Send the worker back once per user turn if not.
	pi.on("agent_before_settle", async (event, ctx) => {
		if (!active(ctx) || event.outcome !== "completed" || rt.settledTurn === rt.turn) return;
		rt.settledTurn = rt.turn;
		const watching = watchingList();
		await rt.snippetUpdate; // judge "done" against the updated snippets
		const msgs = event.context.llmMessages;
		const i = lastRequestIndex(msgs);
		const finalMsg = msgs.findLast((m) => m.role === "assistant");
		const j = await judge(
			ctx,
			"settle",
			P.ENSEMBLE,
			{ request: text(msgs[i]?.content, 4000), final_message: text(finalMsg?.content, 4000), watching, evidence: trail(msgs.slice(i + 1), 22_000) || "(no tool calls)" },
			P.SETTLE,
			ctx.signal,
		);
		log(ctx, "settle", { answers: j?.answers, raw: j?.raw, disagree: j?.disagree, ms: j?.ms });
		if (!j) return;
		let content: string | undefined;
		// Stopping on a question is the user's call; the idle tick picks up work that doesn't depend on the answer.
		if (p(j, "waiting_on_user") >= P.T.waitingOnUser) content = undefined;
		else if (p(j, "done") < P.T.done) content = fill(P.NOTES.notDone, { p: pct(p(j, "done")) });
		else if (p(j, "verified") < P.T.verified) content = fill(P.NOTES.unverified, { p: pct(p(j, "verified")) });
		status(ctx, `🧠 settle: done ${pct(p(j, "done"))} · verified ${pct(p(j, "verified"))}${content ? " → sent back" : ""}`);
		if (!content) return void log(ctx, "settle-allow", { done: p(j, "done"), verified: p(j, "verified") });
		log(ctx, "steer", { why: content.includes("complete") ? "not_done" : "unverified" });
		return { entries: [note(content)], continue: true };
	});

	// Each tool call: note re-runs of elided output; answer ask_user_question when predictable.
	pi.on("tool_call", async (event, ctx) => {
		if (!active(ctx)) return;
		const s = sig(event.toolName, event.input);
		for (const e of ctx.sessionManager.getBranch() as any[])
			if (e.type === "custom" && e.customType === MEMORY_ENTRY && e.data.sig === s) log(ctx, "outcome", { of: "elide", wrong: true, source: "rerun" });
		if (event.toolName === "ask_user_question") void askTick(pi, ctx, event.toolCallId, (event.input as any)?.questions).catch(() => {});
	});

	pi.registerCommand("summary", {
		description: "Where this session stands: goal, summary, and what it is waiting on",
		handler: async (_args, ctx) => showSummary(ctx),
	});

	pi.registerCommand("coxswain", {
		description: "Coxswain: this session's judgments, interventions, and cost vs. an all-opus baseline",
		handler: async (_args, ctx) => {
			const session = ctx.sessionManager.getSessionId();
			const rows = existsSync(LOG)
				? readFileSync(LOG, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.session === session)
				: [];
			const count = (k: string) => rows.filter((r) => r.kind === k).length;
			const routed = rows.filter((r) => r.kind === "route");
			const routes = routed.map((r) => r.model ?? r.tier);
			const compared = routed.filter((r) => r.ladder);
			const steers = rows.filter((r) => r.kind === "steer").map((r) => r.why);
			// Across all sessions: thresholds are global, so their track record is too.
			const all = existsSync(LOG) ? readFileSync(LOG, "utf8").split("\n").filter((l) => l.includes('"kind":"outcome"')).map((l) => JSON.parse(l)) : [];
			const latest = [...new Map(all.map((r, i) => [r.id ?? `row${i}`, r])).values()]; // a reply's label supersedes the stop-time one
			// Unsure hindsight labels (the judge couldn't tell) are counted apart, not as wrong.
			const outcomes = latest.reduce<Record<string, { n: number; ok: number; unsure: number }>>((a, r) => {
				a[r.of] ??= { n: 0, ok: 0, unsure: 0 };
				if (r.unsure) a[r.of].unsure++;
				else {
					a[r.of].n++;
					if (!r.wrong) a[r.of].ok++;
				}
				return a;
			}, {});
			const sources = latest.reduce<Record<string, number>>((a, r) => ((a[r.source ?? "correction"] = (a[r.source ?? "correction"] ?? 0) + 1), a), {});
			const elisions = (existsSync(LOG) ? readFileSync(LOG, "utf8") : "").split("\n").filter((l) => l.includes('"kind":"elide"') && l.includes('"apply":true')).length;

			const opus = ctx.modelRegistry.find(P.PROVIDER, "opus");
			const byModel: Record<string, { n: number; cost: number }> = {};
			let actual = 0;
			let baseline = 0;
			for (const e of ctx.sessionManager.getBranch() as any[]) {
				const m = e.type === "message" ? e.message : undefined;
				if (m?.role !== "assistant" || !m.usage) continue;
				const u = m.usage;
				byModel[m.model] ??= { n: 0, cost: 0 };
				byModel[m.model].n++;
				byModel[m.model].cost += u.cost?.total ?? 0;
				actual += u.cost?.total ?? 0;
				if (opus) baseline += (u.input * opus.cost.input + u.output * opus.cost.output + u.cacheRead * opus.cost.cacheRead + u.cacheWrite * opus.cost.cacheWrite) / 1e6;
			}
			const tally = (xs: string[]) => Object.entries(xs.reduce<Record<string, number>>((a, x) => ((a[x] = (a[x] ?? 0) + 1), a), {})).map(([k, v]) => `${k}×${v}`).join(" ") || "none";
			ctx.ui.notify(
				[
					"Coxswain — this session",
					`  judgments: ${rows.length} (turn ${count("turn")}, watch ${count("watch")}, settle ${count("settle")})`,
					`  routes:    ${tally(routes)}   ladder agreed: ${compared.filter((r) => r.ladder === r.model).length}/${compared.length}   escalations: ${count("escalate")}`,
					`  steers:    ${tally(steers)}`,
					`  memory:    ${elidedOnBranch(ctx).size} outputs sent as stubs (${count("score")} judged)   ticks: ${count("tick")}   auto-answers: ${count("auto-answer")}`,
					`  track record (all sessions; right/labeled): ${Object.entries(sources).map(([k, v]) => `${k} ${v}`).join(", ")}`,
					`    ${Object.entries(outcomes).filter(([k]) => k !== "elide").map(([k, v]) => `${k} ${v.ok}/${v.n}${v.unsure ? ` (+${v.unsure} unsure)` : ""}`).join(" \u00b7 ") || "no labels yet"}`,
					`    elide: ${outcomes.elide?.n ?? 0} re-runs of elided outputs across ${elisions} elision batches`,
					...Object.entries(byModel).map(([id, v]) => `  ${id.padEnd(26)} ${String(v.n).padStart(4)} req  $${v.cost.toFixed(4)}`),
					`  actual $${actual.toFixed(4)} vs all-opus ≈ $${baseline.toFixed(4)}${baseline ? ` (${Math.round(100 - (actual / baseline) * 100)}% saved)` : ""}`,
					`  log: ${LOG}`,
				].join("\n"),
				"info",
			);
		},
	});

	pi.registerCommand("coxswain-replay", {
		description: "Re-run logged judgments of one question against the current policy: /coxswain-replay <question> [--at 0.5] [--last 200]",
		handler: async (args, ctx) => {
			const say = (msg: string) => (ctx.hasUI ? ctx.ui.notify(msg, "info") : console.log(msg));
			const [key, ...rest] = (args ?? "").trim().split(/\s+/);
			const opt = (name: string) => {
				const i = rest.indexOf(`--${name}`);
				return i >= 0 ? Number(rest[i + 1]) : undefined;
			};
			const sets: Record<string, Record<string, any>> = { TURN: P.TURN, WATCH: P.WATCH, SETTLE: P.SETTLE, MEMORY: P.MEMORY, IDLE: P.IDLE, SNIPPET_GATE: P.SNIPPET_GATE };
			const set = Object.values(sets).find((s) => key && key in s);
			if (!set) return say(`Unknown question "${key ?? ""}". Known: ${Object.values(sets).flatMap(Object.keys).join(", ")}`);
			const at = opt("at") ?? ((P.T as any)[key.replace(/_(\w)/g, (_, c) => c.toUpperCase())] as number | undefined) ?? 0.5;
			const read = (f: string) => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
			const rows = read(INPUTS).filter((r) => r.questions.includes(key) && r.answers?.[key]?.probability !== undefined).slice(-(opt("last") ?? 200));
			if (!rows.length) return say(`No logged inputs for "${key}" yet (${INPUTS}).`);

			// Re-judge with the current wording, same models, 16 at a time.
			const fresh: (number | undefined)[] = new Array(rows.length);
			let next = 0;
			const started = Date.now();
			await Promise.all(
				Array.from({ length: 16 }, async () => {
					while (next < rows.length) {
						const i = next++;
						const ps = await Promise.all(
							rows[i].models.map(async (id: string) => {
								const m = ctx.modelRegistry.findOfType("classifier", P.PROVIDER, id);
								const r: any = m && (await ctx.modelRegistry.classify(m, { state: rows[i].state, questions: { [key]: set[key] } } as any, { signal: AbortSignal.timeout(P.TIMEOUT_MS) }).catch(() => undefined));
								return r?.stopReason === "stop" ? (r.answers[key]?.probability as number) : undefined;
							}),
						);
						const ok = ps.filter((x): x is number => x !== undefined);
						fresh[i] = ok.length ? ok.reduce((a, b) => a + b, 0) / ok.length : undefined;
					}
				}),
			);

			// The action each question drives, and the ledger label that says whether it was right.
			const OF: Record<string, string> = { drifting: "steer:drifting", stuck: "escalate", done: "steer:not_done", verified: "steer:unverified", waiting_on_user: "steer:proceed", user_must_decide: "steer:proceed", obvious_next: "tick-act", needs_user: "tick-act", consequential: "tick-act", clear: "steer:unclear", needed: "elide" };
			const outcomes = read(LOG).filter((r) => r.kind === "outcome" && r.of === (OF[key] ?? "route"));
			const label = (r: any) => {
				const o = outcomes.find((x) => x.session === r.session && x.at >= r.at);
				return o ? (o.wrong ? "labeled wrong" : "labeled right") : "unlabeled";
			};
			const gist = (s: Record<string, unknown>) => short(String(s.command ?? s.latest_user_message ?? s.final_message ?? s.question ?? s.tool_call ?? Object.values(s).pop() ?? ""));
			const done = rows.map((r, i) => ({ r, old: r.answers[key].probability as number, now: fresh[i] })).filter((x) => x.now !== undefined) as { r: any; old: number; now: number }[];
			const flips = done.filter((x) => x.old >= at !== x.now >= at);
			const drift = done.reduce((a, x) => a + Math.abs(x.now - x.old), 0) / Math.max(1, done.length);
			say(
				[
					`Replay "${key}" at threshold ${at}: ${done.length}/${rows.length} re-judged in ${((Date.now() - started) / 1000).toFixed(1)}s, mean |\u0394p| ${pct(drift)}`,
					`  fired before: ${done.filter((x) => x.old >= at).length}   fires now: ${done.filter((x) => x.now >= at).length}   flipped: ${flips.length}`,
					...flips.slice(0, 25).map((x) => `  ${x.old >= at ? "\u2193 stops firing" : "\u2191 now fires "}  ${pct(x.old)} \u2192 ${pct(x.now)}  [${label(x.r)}]  ${gist(x.r.state)}`),
				].join("\n"),
			);
		},
	});
}

function short(s: string, n = 90) {
	const line = s.replace(/\s+/g, " ").trim();
	return line.length > n ? `${line.slice(0, n)}\u2026` : line;
}
