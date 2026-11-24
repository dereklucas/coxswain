import { createHash } from "node:crypto";
import type { Request, Snapshot, Step } from "./types.ts";
import { summary } from "./inquiries.ts";

export const hash = (value: unknown): string =>
  createHash("sha256")
    .update(JSON.stringify(value) ?? "null")
    .digest("hex");
export const text = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.flatMap((b) => (b?.type === "text" ? [b.text] : [])).join("\n")
      : "";
export interface Entry {
  id: string;
  type: string;
  customType?: string;
  data?: any;
  message?: any;
  timestamp?: string;
  kind?: string;
  provider?: string;
  model?: string;
  usage?: any;
}
export interface InputReceipt {
  id?: string;
  entryBefore?: string;
  textHash: string;
  source: string;
  at: number;
}

/** Associate input hooks with durable user entries; extension custom messages never become humans. */
export function requestsOnBranch(entries: readonly Entry[]): Request[] {
  const receipts = new Map<string, InputReceipt[]>();
  const requests: Request[] = [];
  const ambiguous = new Set<string>();
  const acceptedIds = new Set(
    entries
      .filter((e) => e.customType === "system-one:request")
      .map((e) => e.data?.request?.id)
      .filter(Boolean),
  );
  const pendingAccepted = new Map<string, string>();
  for (const entry of entries) {
    if (entry.type === "custom" && entry.customType === "system-one:request") {
      if (entry.data?.request?.origin === "human")
        requests.push(entry.data.request);
      if (entry.data?.request?.id && entry.data?.expandedHash)
        pendingAccepted.set(entry.data.request.id, entry.data.expandedHash);
    }
    if (entry.type === "custom" && entry.customType === "system-one:input") {
      const receipt = entry.data as InputReceipt;
      const queue = receipts.get(receipt.textHash) ?? [];
      queue.push(receipt);
      receipts.set(receipt.textHash, queue);
      if (
        new Set(
          queue.map((item) =>
            item.source === "extension" ? "extension" : "human",
          ),
        ).size > 1
      )
        ambiguous.add(receipt.textHash);
    }
    const m = entry.type === "message" ? entry.message : undefined;
    if (m?.role !== "user") continue;
    const body = text(m.content);
    // Compaction remains a compaction entry; do not mine projected LLM messages for user identity.
    const bodyHash = hash(body);
    const receipt = receipts.get(bodyHash)?.shift();
    const accepted =
      receipt?.id && acceptedIds.has(receipt.id)
        ? receipt.id
        : [...pendingAccepted].find(([, digest]) => digest === bodyHash)?.[0];
    if (accepted) {
      pendingAccepted.delete(accepted);
      continue;
    }
    if (
      (!ambiguous.has(bodyHash) && receipt?.source === "extension") ||
      (!receipt && body.startsWith("[System One]"))
    )
      continue;
    const attributed = receipt && !ambiguous.has(bodyHash);
    requests.push({
      id: receipt?.id ?? entry.id,
      text: body,
      origin: attributed ? "human" : "unknown-legacy",
      source: attributed
        ? receipt.source
        : "unattributed or ambiguous durable user entry",
      at: receipt?.at,
    });
  }
  return [
    ...new Map(requests.map((request) => [request.id, request])).values(),
  ];
}

export function stepsOnBranch(entries: readonly Entry[]): Step[] {
  return entries.flatMap((entry) => {
    if (entry.type !== "message") return [];
    const m = entry.message;
    if (m?.role === "toolResult")
      return [
        {
          id: entry.id,
          kind: `tool:${m.toolName}`,
          text: text(m.content),
          error: !!m.isError,
        },
      ];
    if (m?.role === "assistant")
      return [
        {
          id: entry.id,
          kind: "assistant",
          text: (m.content ?? [])
            .map((b: any) =>
              b.type === "toolCall"
                ? `call ${b.name} ${JSON.stringify(b.arguments)}`
                : b.type === "text"
                  ? b.text
                  : "",
            )
            .filter(Boolean)
            .join("\n"),
        },
      ];
    return [];
  });
}

export function compactSnapshot(
  snapshot: Snapshot,
  maxChars: number,
): Record<string, unknown> {
  const { requests, steps, inquiries, cache, ...rest } = snapshot;
  const request = snapshot.request;
  const budget = Math.max(1000, maxChars - JSON.stringify(rest).length - 2000);
  return {
    ...rest,
    ...(inquiries?.length ? { inquiries: inquiries.map(summary) } : {}),
    request: request && {
      ...request,
      text: request.text.slice(0, Math.floor(budget / 2)),
      truncated: request.text.length > budget / 2,
    },
    humanHistory: requests
      .slice(-3)
      .map((r) => ({ ...r, text: r.text.slice(0, 1500) })),
    recentSteps: steps.slice(-8).map((s) => ({
      ...s,
      text: s.text.slice(-Math.floor(budget / 16)),
      truncated: s.text.length > budget / 16,
    })),
  };
}
