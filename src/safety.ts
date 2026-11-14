import type { ControllerEvent, Effect, Snapshot } from "./types.ts";
import { MAX_PROMPTS_REQUEST, MAX_WAKES_HOUR, QUIET_MS } from "../policy.ts";

/** Draft text is never retained: only its presence and activity times affect delivery. */
export class Activity {
  private lastKey = -Infinity;
  private explicit = false;
  private prompt = false;
  private submitted = -Infinity;
  constructor(
    private now: () => number = Date.now,
    readonly quietMs = QUIET_MS,
  ) {}
  key(): void {
    this.lastKey = this.now();
  }
  terminal(data: string): boolean {
    // Cursor/device reports and color-query replies can arrive without any human input.
    if (
      !data ||
      /^(?:\x1b\[(?:\??\d+(?:;\d+)*[Rcn])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\))+$/.test(
        data,
      )
    )
      return false;
    this.key();
    return true;
  }
  composing(value: boolean): void {
    this.explicit = value;
    this.lastKey = this.now();
  }
  waiting(value: boolean): void {
    this.prompt = value;
  }
  submit(): void {
    this.explicit = false;
    this.submitted = this.now();
  }
  blocked(draft = ""): boolean {
    return (
      this.explicit ||
      this.prompt ||
      draft.length > 0 ||
      (this.lastKey > this.submitted &&
        this.now() - this.lastKey < this.quietMs)
    );
  }
  get waitingForUser(): boolean {
    return this.prompt;
  }
}

export function liveEffect(
  effect: Effect,
  current: Snapshot,
  event: ControllerEvent,
): string | undefined {
  if (
    effect.epoch !== current.epoch ||
    effect.branch !== current.branch ||
    effect.requestId !== current.request?.id
  )
    return "superseded-request-or-branch";
  if (current.composing) return "user-composing";
  if (current.waitingForUser && effect.kind !== "deliver")
    return "waiting-for-human";
  if (event.operation) {
    const dependency = current.dependencies.find(
      (d) => d.id === event.operation!.id,
    );
    if (
      !dependency ||
      dependency.generation !== event.operation.generation ||
      dependency.state === "stopped"
    )
      return "superseded-operation";
  }
  if (current.receipts.includes(effect.id)) return "already-attempted";
  if (!current.request || current.request.origin === "extension")
    return "no-human-request";
  if (
    current.request.origin === "unknown-legacy" &&
    (effect.kind === "prompt" ||
      effect.action === "deliver.wake" ||
      effect.action === "deliver.urgent")
  )
    return "unattributed-request";
  return undefined;
}

/** Limits prevent self-sustaining feedback loops, not permission checks. */
export class EffectBudget {
  private wakes: number[] = [];
  private prompts = new Map<string, number>();
  constructor(private now: () => number = Date.now) {}
  check(effect: Effect, idle: boolean): string | undefined {
    const request = effect.requestId ?? "none";
    const intervention =
      effect.kind === "prompt" ||
      effect.action === "deliver.wake" ||
      effect.action === "deliver.urgent";
    if (intervention && (this.prompts.get(request) ?? 0) >= MAX_PROMPTS_REQUEST)
      return "request-intervention-budget";
    this.wakes = this.wakes.filter((at) => this.now() - at < 3_600_000);
    if (idle && intervention && this.wakes.length >= MAX_WAKES_HOUR)
      return "hourly-wake-budget";
    return undefined;
  }
  record(effect: Effect, idle: boolean, at = this.now()): void {
    const intervention =
      effect.kind === "prompt" ||
      effect.action === "deliver.wake" ||
      effect.action === "deliver.urgent";
    if (intervention)
      this.prompts.set(
        effect.requestId ?? "none",
        (this.prompts.get(effect.requestId ?? "none") ?? 0) + 1,
      );
    if (idle && intervention) this.wakes.push(at);
  }
}
