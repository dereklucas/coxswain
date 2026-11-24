import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { hash } from "./provenance.ts";
import type { Audit } from "./types.ts";

export interface JournalRow {
  version: 2;
  at: string;
  session: string;
  kind: string;
  blob: string;
}
/** Private local evidence store. No editor drafts, environment dump, or network export. */
export class Journal implements Audit {
  private file: string;
  constructor(
    readonly root: string,
    readonly session: string,
    private maxBytes = 16 * 1024 * 1024,
  ) {
    mkdirSync(join(root, "blobs"), { recursive: true, mode: 0o700 });
    chmodSync(root, 0o700);
    chmodSync(join(root, "blobs"), 0o700);
    this.file = join(root, `${session.replace(/[^a-zA-Z0-9-]/g, "_")}.jsonl`);
  }
  write(kind: string, value: unknown): void {
    const safe: any = redact(value);
    // Large immutable source records are shared across changing snapshots and calls.
    if (kind === "decision.start" && safe?.snapshot) {
      if (safe.implementation)
        safe.implementation = this.reference(safe.implementation);
      safe.snapshot.steps = safe.snapshot.steps.map((item: unknown) =>
        this.reference(item),
      );
      safe.snapshot.requests = safe.snapshot.requests.map((item: unknown) =>
        this.reference(item),
      );
    }
    if (kind === "model.request" && safe?.call) {
      safe.call.state = this.reference(safe.call.state);
      safe.call.questions = this.reference(safe.call.questions);
    }
    const blob = this.put(safe);
    if (existsSync(this.file) && statSync(this.file).size >= this.maxBytes)
      renameSync(this.file, `${this.file}.${Date.now()}-${randomUUID()}`);
    const row: JournalRow = {
      version: 2,
      at: new Date().toISOString(),
      session: this.session,
      kind,
      blob,
    };
    appendFileSync(this.file, `${JSON.stringify(row)}\n`, { mode: 0o600 });
  }
  private put(value: unknown): string {
    const digest = hash(value);
    const path = join(this.root, "blobs", `${digest}.json`);
    try {
      writeFileSync(path, JSON.stringify(value), { mode: 0o600, flag: "wx" });
    } catch (error: any) {
      if (error.code !== "EEXIST") throw error;
    }
    return digest;
  }
  private reference(value: unknown): unknown {
    return { $systemOneBlob: this.put(value), $systemOneBlobVersion: 1 };
  }
  static read(
    root: string,
    session?: string,
  ): Array<JournalRow & { value: any }> {
    const result: Array<JournalRow & { value: any }> = [];
    const hydrate = (value: any, depth = 0): any => {
      if (depth > 40) throw new Error("Journal reference depth exceeded");
      if (!value || typeof value !== "object") return value;
      if (
        value.$systemOneBlobVersion === 1 &&
        /^[a-f0-9]{64}$/.test(value.$systemOneBlob) &&
        Object.keys(value).length === 2
      )
        return hydrate(
          JSON.parse(
            readFileSync(
              join(root, "blobs", `${value.$systemOneBlob}.json`),
              "utf8",
            ),
          ),
          depth + 1,
        );
      return Array.isArray(value)
        ? value.map((v) => hydrate(v, depth + 1))
        : Object.fromEntries(
            Object.entries(value).map(([k, v]) => [k, hydrate(v, depth + 1)]),
          );
    };
    if (!existsSync(root)) return result;
    for (const file of readdirSync(root).filter((f) => f.includes(".jsonl"))) {
      for (const line of readFileSync(join(root, file), "utf8")
        .split("\n")
        .filter(Boolean)) {
        try {
          const row = JSON.parse(line) as JournalRow;
          if (session && row.session !== session) continue;
          result.push({
            ...row,
            value: hydrate(
              JSON.parse(
                readFileSync(join(root, "blobs", `${row.blob}.json`), "utf8"),
              ),
            ),
          });
        } catch {
          /* A process can die mid-append; other complete rows remain usable. */
        }
      }
    }
    return result.sort((a, b) => a.at.localeCompare(b.at));
  }
}
export function redact(value: unknown): unknown {
  if (typeof value === "string")
    return value
      .replace(
        /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
        "[REDACTED_TOKEN]",
      )
      .replace(
        /(authorization\s*[:=]\s*(?:bearer\s+|basic\s+)?)[^\s,;"}]+/gi,
        "$1[REDACTED]",
      );
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        /^(?:password|api[_-]?key|access[_-]?token|authorization|cookie|secret)$/i.test(
          k,
        )
          ? "[REDACTED]"
          : redact(v),
      ]),
    );
  return value;
}
