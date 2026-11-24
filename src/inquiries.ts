import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import { hash, type Entry } from "./provenance.ts";
import type { Answer, Snapshot } from "./types.ts";

export const INQUIRY = "system-one:inquiry";
const text = Type.String({ minLength: 1, maxLength: 2000 });
export const InquirySchema = Type.Object(
  {
    assumption: text,
    consequence: text,
    question: text,
    criteria: Type.Record(Type.String(), text, {
      minProperties: 2,
      maxProperties: 8,
    }),
    sources: Type.Array(
      Type.Union([
        Type.Object(
          { kind: Type.Literal("file"), path: text },
          { additionalProperties: false },
        ),
        Type.Object(
          { kind: Type.Literal("https"), url: text },
          { additionalProperties: false },
        ),
      ]),
      { minItems: 1, maxItems: 4 },
    ),
    outcomes: Type.Record(
      Type.String(),
      Type.Object(
        {
          mode: Type.Union([Type.Literal("report"), Type.Literal("work")]),
          instruction: text,
        },
        { additionalProperties: false },
      ),
      { maxProperties: 7 },
    ),
    scope: Type.Union([Type.Literal("request"), Type.Literal("session")]),
    investigations: Type.Integer({ minimum: 1, maximum: 24 }),
    evaluations: Type.Integer({ minimum: 1, maximum: 96 }),
    activations: Type.Integer({ minimum: 1, maximum: 5 }),
    intervalSeconds: Type.Integer({ minimum: 30, maximum: 86400 }),
    expires: text,
  },
  { additionalProperties: false },
);
export type InquirySpec = Static<typeof InquirySchema>;
export interface Observation {
  id: string;
  at: number;
  sources: {
    source: string;
    text: string;
    truncated: boolean;
    digest: string;
  }[];
  error?: string;
  assessment?: { answer: Answer; at: number };
}
export interface Inquiry {
  id: string;
  revision: string;
  spec: InquirySpec;
  requestId: string;
  session: string;
  workspace: string;
  approved?: number;
  revoked?: number;
  paths?: Record<string, string>;
  attempts: { id: string; at: number }[];
  decisions: string[];
  activations: string[];
  observation?: Observation;
}
export function validateInquiry(value: unknown, now = Date.now()): InquirySpec {
  if (!Value.Check(InquirySchema, value))
    throw new Error(
      "Invalid inquiry: provide assumption, consequence, question/criteria, named file/https sources, outcomes, request/session scope, finite investigations/evaluations/activations, intervalSeconds and ISO expires.",
    );
  if (
    !Object.hasOwn(value.criteria, "unknown") ||
    Object.hasOwn(value.outcomes, "unknown")
  )
    throw new Error(
      "criteria must include unknown; unknown cannot authorize an outcome.",
    );
  if (
    Object.keys(value.criteria).some(
      (key) =>
        !/^[a-z][a-z0-9_]{0,39}$/.test(key) ||
        ["constructor", "prototype"].includes(key),
    )
  )
    throw new Error(
      "Criterion names must be lowercase identifiers, not reserved object names.",
    );
  if (JSON.stringify(value).length > 12000)
    throw new Error(
      "An inquiry must fit in 12,000 characters so its complete delegation can be reviewed.",
    );
  if (
    Object.keys(value.outcomes).some(
      (key) => !Object.hasOwn(value.criteria, key),
    )
  )
    throw new Error("Each outcome must name an accepted question criterion.");
  const expires = Date.parse(value.expires);
  if (
    !Number.isFinite(expires) ||
    expires <= now ||
    expires > now + 7 * 86400000
  )
    throw new Error(
      "expires must be a future ISO time within seven days; only a human can approve a renewed allowance.",
    );
  for (const source of value.sources) {
    if (source.kind === "file" && !isAbsolute(source.path))
      throw new Error("File sources require an exact absolute path.");
    if (source.kind === "https") {
      const url = new URL(source.url);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.hash ||
        [...url.searchParams.keys()].some((key) =>
          /^(?:key|.*(?:token|api.?key|secret|password|signature|credential).*)$/i.test(
            key,
          ),
        )
      )
        throw new Error(
          "Network sources require an exact https URL without credentials or fragments. No redirects or authenticated requests are performed.",
        );
    }
  }
  return structuredClone(value);
}
export function inquiriesOnBranch(entries: readonly Entry[]): Inquiry[] {
  const records = new Map<string, Inquiry>();
  for (const entry of entries)
    if (
      entry.type === "custom" &&
      entry.customType === INQUIRY &&
      entry.data?.id
    )
      records.set(entry.data.id, entry.data);
  return [...records.values()];
}
export function proposal(
  spec: InquirySpec,
  requestId: string,
  workspace: string,
  session: string,
): Inquiry {
  const revision = hash({ spec, requestId, workspace, session });
  return {
    id: revision.slice(0, 12),
    revision,
    spec,
    requestId,
    workspace,
    session,
    attempts: [],
    decisions: [],
    activations: [],
  };
}
export function eligible(
  inquiry: Inquiry,
  snapshot: Snapshot,
  now = Date.now(),
): string | undefined {
  if (!inquiry.approved || inquiry.revoked) return "not-approved-or-revoked";
  if (Date.parse(inquiry.spec.expires) <= now) return "inquiry-expired";
  if (snapshot.session !== inquiry.session) return "different-session";
  if (snapshot.workspace !== inquiry.workspace) return "different-workspace";
  if (
    inquiry.spec.scope === "request" &&
    snapshot.request?.id !== inquiry.requestId
  )
    return "superseded-inquiry-request";
  if (!snapshot.request || snapshot.request.origin !== "human")
    return "no-human-request";
  if (
    inquiry.decisions.length >= inquiry.spec.evaluations &&
    !inquiry.decisions.includes(snapshot.evaluation ?? "")
  )
    return "inquiry-decision-budget";
  if (snapshot.composing || snapshot.waitingForUser) return "human-active";
  if (!snapshot.idle) return "foreground-worker-active";
  return undefined;
}
export function gatherable(
  inquiry: Inquiry,
  snapshot: Snapshot,
  now = Date.now(),
): boolean {
  return (
    !snapshot.collecting &&
    !eligible(inquiry, snapshot, now) &&
    inquiry.attempts.length < inquiry.spec.investigations &&
    inquiry.activations.length < inquiry.spec.activations &&
    (!inquiry.attempts.length ||
      now - inquiry.attempts.at(-1)!.at >= inquiry.spec.intervalSeconds * 1000)
  );
}
export function assessable(
  inquiry: Inquiry,
  snapshot: Snapshot,
  now = Date.now(),
): boolean {
  const observation = inquiry.observation;
  return (
    !eligible(inquiry, snapshot, now) &&
    !!observation &&
    !observation.error &&
    !observation.assessment &&
    now - observation.at < Math.min(inquiry.spec.intervalSeconds * 1000, 60000)
  );
}
export function inquiryReady(
  inquiry: Inquiry,
  snapshot: Snapshot,
  now = Date.now(),
): boolean {
  return (
    gatherable(inquiry, snapshot, now) ||
    assessable(inquiry, snapshot, now) ||
    !!actionable(inquiry, snapshot, now)
  );
}
export function actionable(
  inquiry: Inquiry,
  snapshot: Snapshot,
  now = Date.now(),
): string | undefined {
  if (eligible(inquiry, snapshot, now)) return;
  const observation = inquiry.observation;
  const choice = observation?.assessment?.answer.choice;
  if (
    !observation ||
    observation.error ||
    !choice ||
    !Object.hasOwn(inquiry.spec.outcomes, choice) ||
    inquiry.activations.includes(observation.id) ||
    inquiry.activations.length >= inquiry.spec.activations ||
    now - observation.at >= Math.min(inquiry.spec.intervalSeconds * 1000, 60000)
  )
    return;
  if (
    inquiry.spec.outcomes[choice].mode === "work" &&
    observation.sources.some((source) => source.truncated)
  )
    return;
  return choice;
}
export function summary(inquiry: Inquiry) {
  const { observation, ...rest } = inquiry;
  return {
    ...rest,
    observation: observation && {
      ...observation,
      sources: observation.sources.map(({ text, ...source }) => ({
        ...source,
        chars: text.length,
      })),
    },
  };
}

/** Pin file identities at approval; changing a symlink cannot widen the approved read. */
export async function approve(
  inquiry: Inquiry,
  now = Date.now(),
): Promise<Inquiry> {
  validateInquiry(inquiry.spec, now);
  const paths: Record<string, string> = {};
  for (const source of inquiry.spec.sources)
    if (source.kind === "file")
      paths[source.path] = await realpath(source.path);
  return { ...inquiry, approved: now, paths };
}

// File IO cannot always be canceled; stop waiting without accepting its late result.
export function gather(
  inquiry: Inquiry,
  signal: AbortSignal,
  now = Date.now(),
): Promise<Observation> {
  return new Promise((resolve, reject) => {
    const aborted = () =>
      resolve({
        id: hash({
          revision: inquiry.revision,
          attempt: inquiry.attempts.at(-1),
        }),
        at: now,
        sources: [],
        error: String(signal.reason),
      });
    if (signal.aborted) return aborted();
    signal.addEventListener("abort", aborted, { once: true });
    collect(inquiry, signal, now)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", aborted));
  });
}

/** No shell, ambient credentials, cookies or redirects; captured bytes are explicitly bounded. */
async function collect(
  inquiry: Inquiry,
  signal: AbortSignal,
  now = Date.now(),
): Promise<Observation> {
  const sources: Observation["sources"] = [];
  const id = hash({
    revision: inquiry.revision,
    attempt: inquiry.attempts.at(-1),
  });
  try {
    for (const source of inquiry.spec.sources) {
      signal.throwIfAborted();
      let bytes: Uint8Array;
      let truncated: boolean;
      const limit = 6000;
      if (source.kind === "file") {
        const pinned = inquiry.paths?.[source.path];
        if (!pinned || (await realpath(source.path)) !== pinned)
          throw new Error(
            "Approved file identity changed; propose and approve its new location.",
          );
        const file = await open(
          pinned,
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
        try {
          if (!(await file.stat()).isFile())
            throw new Error(
              "Source must be an ordinary file, not a device, directory or pipe.",
            );
          const buffer = Buffer.alloc(limit + 1);
          const read = await file.read(buffer, 0, buffer.length, 0);
          bytes = buffer.subarray(0, Math.min(limit, read.bytesRead));
          truncated = read.bytesRead > limit;
        } finally {
          await file.close();
        }
      } else {
        const response = await fetch(source.url, {
          signal,
          redirect: "error",
          credentials: "omit",
          headers: { Accept: "text/plain, application/json, text/html" },
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw new Error(`Source returned HTTP ${response.status}`);
        }
        if (
          !/^(?:text\/[^;\s]+|application\/(?:[\w.+-]+\+)?(?:json|xml))(?:\s*;|$)/i.test(
            response.headers.get("content-type") ?? "",
          )
        ) {
          await response.body?.cancel();
          throw new Error(
            "Source must return textual data with a text/json/xml content type.",
          );
        }
        const reader = response.body?.getReader();
        if (!reader) throw new Error("Source has no response body.");
        const chunks: Uint8Array[] = [];
        let count = 0;
        truncated = false;
        try {
          while (true) {
            const item = await reader.read();
            if (item.done) break;
            const remaining = limit - count;
            chunks.push(item.value.subarray(0, remaining));
            count += Math.min(remaining, item.value.length);
            if (item.value.length > remaining) {
              truncated = true;
              break;
            }
          }
        } finally {
          await reader.cancel();
        }
        bytes = Buffer.concat(chunks);
      }
      signal.throwIfAborted();
      const body = new TextDecoder().decode(bytes);
      sources.push({
        source: source.kind === "file" ? source.path : source.url,
        text: body,
        truncated,
        digest: hash({ body, truncated }),
      });
    }
    return {
      id: hash({
        revision: inquiry.revision,
        sources: sources.map(({ source, digest }) => ({ source, digest })),
      }),
      at: now,
      sources,
    };
  } catch (error) {
    return { id, at: now, sources, error: String(error) };
  }
}
