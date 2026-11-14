import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { ControllerEvent, Dependency } from "./types.ts";

interface Watch {
  id: string;
  generation: number;
  command: string;
  purpose: string;
  process: ChildProcess;
  tail: string;
  pending: string;
  state: Dependency["state"];
  timer?: ReturnType<typeof setTimeout>;
  last?: string;
}
export class Watchers {
  private watches = new Map<string, Watch>();
  private generation = 0;
  constructor(private emit: (event: ControllerEvent) => void) {}
  start(
    command: string,
    purpose: string,
    cwd: string,
    id = `w-${randomUUID().slice(0, 8)}`,
  ): string {
    const generation = ++this.generation;
    this.stop(id);
    for (const [key, old] of this.watches) {
      if (this.watches.size < 128) break;
      if (old.state !== "running") this.watches.delete(key);
    }
    const child = spawn("bash", ["-lc", command], {
      cwd,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const watch: Watch = {
      id,
      generation,
      command,
      purpose,
      process: child,
      tail: "",
      pending: "",
      state: "running",
    };
    this.watches.set(id, watch);
    const flush = (exit?: {
      code: number | null;
      signal: string | null;
      error?: string;
    }) => {
      clearTimeout(watch.timer);
      watch.timer = undefined;
      if (this.watches.get(id) !== watch || watch.state !== "running") return;
      const output = exit ? watch.tail : watch.pending;
      watch.pending = "";
      if (!exit && (!output.trim() || output === watch.last)) return;
      watch.last = output;
      if (exit)
        watch.state = exit.code === 0 && !exit.error ? "complete" : "failed";
      this.emit({
        id: randomUUID(),
        kind: "external",
        at: Date.now(),
        source: `watch:${id}`,
        operation: { id, generation },
        data: { command, purpose, output, exit, state: watch.state },
      });
    };
    const receive = (chunk: Buffer) => {
      if (watch.state !== "running") return;
      watch.tail = (watch.tail + chunk.toString()).slice(-20_000);
      watch.pending = (watch.pending + chunk.toString()).slice(-20_000);
      // A fixed burst window prevents continuous output starving observation forever.
      if (!watch.timer) watch.timer = setTimeout(() => flush(), 1200);
    };
    child.stdout?.on("data", receive);
    child.stderr?.on("data", receive);
    child.once("error", (error) =>
      flush({ code: null, signal: null, error: String(error) }),
    );
    child.once("exit", (code, signal) => flush({ code, signal }));
    return id;
  }
  stop(id: string): boolean {
    const watch = this.watches.get(id);
    if (!watch) return false;
    const running = watch.state === "running";
    watch.state = "stopped";
    clearTimeout(watch.timer);
    try {
      // An exited watch's PID can be reused by an unrelated process group.
      if (running && watch.process.pid)
        process.kill(-watch.process.pid, "SIGTERM");
    } catch {
      /* Already exited. */
    }
    return true;
  }
  stopAll(): void {
    for (const id of this.watches.keys()) this.stop(id);
  }
  dependencies(): Dependency[] {
    return [...this.watches.values()].map((w) => ({
      id: w.id,
      generation: w.generation,
      label: w.purpose || w.command,
      state: w.state,
      notification: true,
    }));
  }
  list(): unknown[] {
    return [...this.watches.values()].map(
      ({ process, timer, tail, pending, ...rest }) => ({
        ...rest,
        pid: process.pid,
        output: tail.slice(-1500),
      }),
    );
  }
}
