import type { PredictionController, PredictionSnapshot } from "../prediction/controller";
import type { CompletionOptions } from "./options";

export type SchedulerSnapshot = PredictionSnapshot & { running: boolean };

/** Injectable so tests can drive time. */
export interface Clock<Timer> {
  now(): number;
  setTimeout(callback: () => void, delay: number): Timer;
  clearTimeout(timer: Timer | undefined): void;
}

const systemClock: Clock<ReturnType<typeof setTimeout>> = {
  now: Date.now,
  setTimeout: (callback, delay) => setTimeout(callback, delay),
  clearTimeout: (timer) => clearTimeout(timer),
};

export interface SchedulerOptions {
  options: Pick<CompletionOptions, "automatic" | "debounceMs" | "cooldownMs">;
  controller: Pick<PredictionController, "needsRequest" | "update" | "request">;
  snapshot(): SchedulerSnapshot;
  run(callback: () => void): void;
  onFailure(error: unknown): void;
  onUnavailable(): void;
}

function snapshotKey(snapshot: SchedulerSnapshot): string {
  return JSON.stringify([snapshot.sessionID, snapshot.revision, snapshot.model, snapshot.prefix]);
}

/** Owns debounce/cooldown and deferred manual requests, not prediction state. */
export class PredictionScheduler<Timer = ReturnType<typeof setTimeout>> {
  #host: SchedulerOptions;
  #clock: Clock<Timer>;
  #timer: Timer | undefined;
  #manual: Timer | undefined;
  #key: string | undefined;
  #nextRequestAt = 0;
  #disposed = false;

  constructor(host: SchedulerOptions, clock: Clock<Timer>) {
    this.#host = host;
    this.#clock = clock;
  }

  static system(host: SchedulerOptions): PredictionScheduler {
    return new PredictionScheduler(host, systemClock);
  }

  schedule(current: SchedulerSnapshot): void {
    if (this.#disposed) return;
    const blank = current.prefix === "" && current.context !== "[]" && !current.running;
    if (
      !this.#host.options.automatic ||
      !this.#host.controller.needsRequest ||
      !current.requestable ||
      (!blank && Array.from(current.prefix.trim()).length < 3)
    ) {
      this.cancelAutomatic();
      return;
    }
    const key = snapshotKey(current);
    if (this.#timer !== undefined && this.#key === key) return;
    this.cancelAutomatic();
    this.#key = key;
    this.#timer = this.#clock.setTimeout(
      () => {
        this.#timer = undefined;
        this.#host.run(() => {
          const latest = this.#host.snapshot();
          this.#host.controller.update(latest);
          if (snapshotKey(latest) !== key || !this.#host.controller.needsRequest) return;
          this.#request(latest, false);
        });
      },
      Math.max(this.#host.options.debounceMs, this.#nextRequestAt - this.#clock.now()),
    );
  }

  requestManual(sessionID: string): void {
    if (this.#disposed) return;
    this.cancelAutomatic();
    this.#clock.clearTimeout(this.#manual);
    // Let the command palette close and return focus to the prompt first.
    this.#manual = this.#clock.setTimeout(() => {
      this.#manual = undefined;
      this.#host.run(() => {
        const current = this.#host.snapshot();
        if (!current.requestable || current.sessionID !== sessionID) {
          this.#host.onUnavailable();
          return;
        }
        this.#request(current, true);
      });
    }, 100);
  }

  #request(snapshot: SchedulerSnapshot, manual: boolean): void {
    this.#nextRequestAt = this.#clock.now() + this.#host.options.cooldownMs;
    this.#host.controller.request(snapshot, { manual }).catch(this.#host.onFailure);
  }

  cancelAutomatic(): void {
    this.#clock.clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  dispose(): void {
    this.#disposed = true;
    this.cancelAutomatic();
    this.#clock.clearTimeout(this.#manual);
    this.#manual = undefined;
  }
}
