import type {
  Api,
  Model,
  ModelCost,
  ModelPromptCache,
} from "@earendil-works/pi-ai";
import type { Entry } from "./provenance.ts";

type Worker = Pick<
  Model<Api>,
  "id" | "provider" | "cost" | "contextWindow" | "promptCache"
>;
type Reading = Record<
  "input" | "output" | "cacheRead" | "cacheWrite" | "costUsd",
  number | null
>;
export interface CacheSnapshot {
  asOf: number;
  contextTokens: number | null;
  recentLimitPerModel: number;
  models: Record<
    string,
    {
      provider: string;
      contextWindow: number | null;
      usdPerMillionTokens: ModelCost | null;
      catalogRetentionSeconds: ModelPromptCache | null;
      last?: {
        entryId: string;
        kind: "worker" | "cache_warm";
        at: number | null;
        ageSeconds: number | null;
        contextChangedSinceUse: boolean;
        usage: Reading;
      };
      recent?: Reading & { observations: number };
    }
  >;
}
const number = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;
const reading = (usage: any): Reading => ({
  input: number(usage?.input),
  output: number(usage?.output),
  cacheRead: number(usage?.cacheRead),
  cacheWrite: number(usage?.cacheWrite),
  costUsd: number(usage?.cost?.total),
});

/** Rebuild from the active branch; observations are not proof of next-request cache residency. */
export function cacheSnapshot(
  entries: readonly Entry[],
  workers: readonly Worker[],
  contextTokens: number | null | undefined,
  now = Date.now(),
): CacheSnapshot {
  const recentLimitPerModel = 8;
  const models: CacheSnapshot["models"] = {};
  const samples = new Map<string, Reading[]>();
  for (const model of workers) {
    models[model.id] = {
      provider: model.provider,
      contextWindow: number(model.contextWindow),
      usdPerMillionTokens: model.cost ?? null,
      catalogRetentionSeconds: model.promptCache ?? null,
    };
    samples.set(model.id, []);
  }
  let contextChanged = false;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (
      entry.type === "compaction" ||
      entry.type === "context_edit" ||
      (entry.type === "message" && entry.message?.role === "system")
    )
      contextChanged = true;
    const kind =
      entry.type === "usage" && entry.kind === "cache_warm"
        ? "cache_warm"
        : "worker";
    const message =
      kind === "cache_warm"
        ? entry
        : entry.type === "message" && entry.message?.role === "assistant"
          ? entry.message
          : undefined;
    const model = message && models[message.model];
    const recent = message && samples.get(message.model);
    if (
      !model ||
      !recent ||
      message.provider !== model.provider ||
      recent.length >= recentLimitPerModel
    )
      continue;
    const usage = reading(message.usage);
    // Empty aborted/error placeholders must not replace the last real observation.
    if (!Object.values(usage).some((value) => value !== null && value > 0))
      continue;
    recent.push(usage);
    if (!model.last) {
      const at = entry.timestamp
        ? number(Date.parse(entry.timestamp))
        : number(message.timestamp);
      model.last = {
        entryId: entry.id,
        kind,
        at,
        ageSeconds:
          at !== null && at <= now ? Math.floor((now - at) / 1000) : null,
        contextChangedSinceUse: contextChanged,
        usage,
      };
    }
  }
  for (const [id, recent] of samples) {
    if (!recent.length) continue;
    const totals = { ...recent[0] };
    for (const key of Object.keys(totals) as (keyof Reading)[])
      totals[key] = recent.every((sample) => sample[key] !== null)
        ? recent.reduce((sum, sample) => sum + sample[key]!, 0)
        : null;
    models[id].recent = { observations: recent.length, ...totals };
  }
  return {
    asOf: now,
    contextTokens: number(contextTokens),
    recentLimitPerModel,
    models,
  };
}
