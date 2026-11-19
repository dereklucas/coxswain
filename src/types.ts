import type { Inquiry } from "./inquiries.ts";
import type { CacheSnapshot } from "./cache.ts";

export type Question = {
  type: "choice";
  instructions: string;
  criteria: Record<string, string>;
};
export interface Answer {
  type: "choice";
  choice: string;
  confidence?: number;
  probabilities?: Record<string, number>;
}
export interface Verdict {
  answers: Record<string, Answer>;
  stopReason: string;
  errorMessage?: string;
  usage?: { input?: number; output?: number; cost?: { total?: number } };
}
export interface Call {
  model: string;
  state: Record<string, unknown>;
  questions: Record<string, Question>;
}
export type Classify = (call: Call, signal: AbortSignal) => Promise<Verdict>;
export type Origin = "human" | "extension" | "unknown-legacy";
export interface Request {
  id: string;
  text: string;
  origin: Origin;
  source: string;
  at?: number;
}
export interface Step {
  id: string;
  kind: string;
  text: string;
  error?: boolean;
}
export interface Dependency {
  id: string;
  label: string;
  state: "running" | "waiting" | "complete" | "failed" | "stopped";
  notification: boolean;
  generation: number;
}
export interface Snapshot {
  session: string;
  epoch: number;
  request?: Request;
  requests: Request[];
  steps: Step[];
  dependencies: Dependency[];
  worker: string;
  idle: boolean;
  composing: boolean;
  waitingForUser: boolean;
  availableModels: string[];
  branch: string;
  receipts: string[];
  evaluation?: string;
  collecting?: string;
  workspace?: string;
  inquiries?: Inquiry[];
  cache?: CacheSnapshot;
}
export type EventKind =
  "request" | "step" | "settle" | "idle" | "external" | "dependency" | "retry";
export interface ControllerEvent {
  id: string;
  kind: EventKind;
  at: number;
  source: string;
  data?: unknown;
  operation?: { id: string; generation: number };
}
export interface Evidence {
  id: string;
  kind: string;
  value: unknown;
  derived: boolean;
}
export interface Effect {
  id: string;
  action: string;
  kind: "prompt" | "route" | "deliver" | "gather" | "assessment";
  inquiry?: {
    evaluation?: string;
    id: string;
    revision: string;
    observation?: string;
    answer?: Answer;
  };
  text?: string;
  model?: string;
  urgency?: "ordinary" | "urgent";
  event: ControllerEvent;
  epoch: number;
  branch: string;
  requestId?: string;
}
export interface Result {
  event: string;
  reason: string;
  effects: Effect[];
  evidence: Evidence[];
  calls: number;
  cost: number;
  unknownCostCalls: number;
  elapsedMs: number;
}
export interface Audit {
  write(kind: string, value: unknown): void;
}
export interface Limits {
  calls: number;
  depth: number;
  ms: number;
  cost: number;
  stateChars: number;
}
