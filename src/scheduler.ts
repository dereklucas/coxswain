import type { ControllerEvent, Result } from "./types.ts";

interface Job {
  event: ControllerEvent;
  resolve: (result: Result | undefined) => void;
}
/** One decision in flight. Human/branch/activity changes cancel; routine steps coalesce. */
export class Scheduler {
  private queue: Job[] = [];
  private active?: AbortController;
  private stopped = false;
  constructor(
    private run: (
      event: ControllerEvent,
      signal: AbortSignal,
    ) => Promise<Result>,
    private dropped: (
      event: ControllerEvent,
      reason: string,
    ) => void = () => {},
  ) {}
  submit(event: ControllerEvent): Promise<Result | undefined> {
    if (this.stopped) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      if (event.kind === "step" || event.kind === "idle") {
        const old = this.queue.findIndex((j) => j.event.kind === event.kind);
        if (old !== -1) {
          const replaced = this.queue.splice(old, 1)[0];
          this.dropped(replaced.event, "coalesced");
          replaced.resolve(undefined);
        }
      }
      // External payloads are bounded individually; backpressure never grows an unbounded queue.
      if (this.queue.length >= 24) {
        const evicted = this.queue.shift()!;
        this.dropped(evicted.event, "backpressure");
        evicted.resolve(undefined);
      }
      this.queue.push({ event, resolve });
      void this.drain();
    });
  }
  cancel(): void {
    this.active?.abort("superseded");
    for (const job of this.queue.splice(0)) {
      this.dropped(job.event, "cancelled");
      job.resolve(undefined);
    }
  }
  stop(): void {
    this.stopped = true;
    this.cancel();
  }
  private async drain(): Promise<void> {
    if (this.active) return;
    const job = this.queue.shift();
    if (!job) return;
    const controller = new AbortController();
    this.active = controller;
    try {
      const result = await this.run(job.event, controller.signal);
      job.resolve(controller.signal.aborted ? undefined : result);
    } catch {
      this.dropped(job.event, "controller-error");
      job.resolve(undefined);
    } finally {
      this.active = undefined;
      if (!this.stopped) void this.drain();
    }
  }
}
