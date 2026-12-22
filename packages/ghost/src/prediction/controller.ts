import { makePredictionPrompt, parsePrediction } from "./prompt";

const MAX_ATTEMPTS = 200;
const TIMEOUT = Symbol("prediction-timeout");
const CANCELLED = Symbol("prediction-cancelled");
const TIMEOUT_ERROR = "Prediction timed out. Try again or increase timeoutMs.";
const FAILURE_ERROR = "Prediction request failed.";
const RESPONSE_ERROR = "The model returned an invalid completion.";

export interface PredictionModel {
  providerID: string;
  id: string;
  variant?: string | undefined;
}

/** What the host adapter reports about the focused prompt. */
export interface PredictionSnapshot {
  sessionID?: string | undefined;
  /** Identity only: the controller never reads the editor. */
  editor?: object | undefined;
  prefix: string;
  presentable: boolean;
  requestable: boolean;
  revision: string;
  model?: PredictionModel | undefined;
  context: string;
}

export interface PredictionState {
  status: "idle" | "loading" | "ready" | "none" | "dismissed" | "error";
  sessionID?: string | undefined;
  prefix?: string;
  suggestion?: string;
  reason?: string;
  error?: string;
}

export interface PredictionRequest {
  model: PredictionModel;
  prefix: string;
  context: string;
  prompt: string;
}

export interface PredictionStats {
  requests: number;
  cacheHits: number;
  cancelled: number;
  errors: number;
  latencyMs: number | null;
}

export interface PredictionControllerOptions {
  generate(request: PredictionRequest, options: { signal: AbortSignal }): Promise<{ text: string }>;
  onChange?: (state: PredictionState) => unknown;
  timeoutMs?: number;
  automatic?: boolean;
  maxContexts?: number;
  now?: () => number;
}

interface ScopeCache {
  candidates: string[];
  attempts: Set<string>;
  dismissed: Set<string>;
  none: Set<string>;
  mismatches: Set<string>;
  errors: Map<string, { message: string; reason: string }>;
}

type Outcome = { text: string } | typeof TIMEOUT | typeof CANCELLED;

/** A snapshot with everything a request needs. */
type Identified = PredictionSnapshot & { sessionID: string; editor: object; model: PredictionModel };

function isModel(model: PredictionModel | undefined): model is PredictionModel {
  return Boolean(model?.providerID && model.id);
}

// Cache scope: session + completed-context revision + model. An editor swap does
// not change the scope, and a draft edit never does.
function scopeKey(snapshot: PredictionSnapshot | null): string | null {
  if (snapshot?.sessionID == null || !isModel(snapshot.model)) return null;
  const { providerID, id, variant } = snapshot.model;
  return [snapshot.sessionID, snapshot.revision, providerID, id, variant ?? ""].join("\u0000");
}

function hasIdentity(snapshot: PredictionSnapshot): snapshot is Identified {
  return snapshot.sessionID != null && snapshot.editor != null && isModel(snapshot.model);
}

function sameState(a: PredictionState, b: PredictionState): boolean {
  return (
    a.status === b.status &&
    a.sessionID === b.sessionID &&
    a.prefix === b.prefix &&
    a.suggestion === b.suggestion &&
    a.reason === b.reason &&
    a.error === b.error
  );
}

/**
 * Holds the prediction state for the focused prompt. Completed full candidates
 * are cached per session/revision/model scope, so matching typing and backspace
 * reuse a cached suffix without a new generation. Requests are bounded to one
 * in flight, built from the recent conversation context supplied by the caller.
 */
export class PredictionController {
  #generate: PredictionControllerOptions["generate"];
  #onChange: (state: PredictionState) => unknown;
  #timeoutMs: number;
  #automatic: boolean;
  #maxContexts: number;
  #now: () => number;
  #state: PredictionState = { status: "idle" };
  #snapshot: PredictionSnapshot | null = null;
  #contexts = new Map<string, ScopeCache>();
  #inflight: { scope: string } | null = null;
  #abortController: AbortController | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #cancelWait: (() => void) | null = null;
  #token = 0;
  #disposed = false;
  #requests = 0;
  #cacheHits = 0;
  #cancelled = 0;
  #errors = 0;
  #latencyMs: number | null = null;

  constructor({
    generate,
    onChange = () => {},
    timeoutMs = 7000,
    automatic = true,
    maxContexts = 16,
    now = Date.now,
  }: PredictionControllerOptions) {
    this.#generate = generate;
    this.#onChange = onChange;
    this.#timeoutMs = timeoutMs;
    this.#automatic = automatic;
    this.#maxContexts = Number.isInteger(maxContexts) && maxContexts > 0 ? maxContexts : 16;
    this.#now = now;
  }

  get state(): PredictionState {
    return { ...this.#state };
  }

  /** Metadata counters only, never any prefix, suggestion or context text. */
  get diagnostics(): PredictionStats {
    return {
      requests: this.#requests,
      cacheHits: this.#cacheHits,
      cancelled: this.#cancelled,
      errors: this.#errors,
      latencyMs: this.#latencyMs,
    };
  }

  /**
   * True when the UI should debounce-and-request: a requestable snapshot with a
   * valid identity/model, no in-flight work, no compatible cached full candidate
   * (an exact candidate means the draft is already complete) and no attempt yet
   * recorded for this scope+prefix. Dismissed prefixes never request again.
   */
  get needsRequest(): boolean {
    if (this.#disposed) return false;
    const snapshot = this.#snapshot;
    if (snapshot == null || !snapshot.requestable || !hasIdentity(snapshot)) return false;
    const scope = scopeKey(snapshot);
    if (scope == null) return false;
    if (this.#inflight != null) return false;
    const ctx = this.#contexts.get(scope);
    if (ctx == null) return true;
    const prefix = snapshot.prefix;
    if (ctx.dismissed.has(prefix)) return false;
    if (ctx.attempts.has(prefix)) return false;
    if (this.#hasCompatible(ctx, prefix)) return false;
    return true;
  }

  /** Store the latest editor snapshot and refresh the projection. */
  update(next: PredictionSnapshot): void {
    const prev = this.#snapshot;
    const prevScope = scopeKey(prev);
    const nextScope = scopeKey(next);
    this.#snapshot = next;
    if (nextScope != null) this.#touch(nextScope);

    if (prevScope !== nextScope) {
      // A new scope cancels in-flight work and projects the new scope cache.
      this.#cancelInflight();
    } else if (nextScope != null && prev != null && prev.prefix !== next.prefix) {
      const ctx = this.#contexts.get(nextScope);
      if (ctx != null && this.#hasCompatible(ctx, next.prefix)) this.#cacheHits += 1;
    }
    this.#render();
  }

  /**
   * Start a prediction when the snapshot requests it. Returns true when a
   * request was accepted, false otherwise. Automatic requests obey the
   * automatic flag and the scope+prefix dedup; manual requests may retry a
   * failed, null or dismissed prefix but never spawn concurrent work.
   */
  async request(snapshot: PredictionSnapshot, { manual = false } = {}): Promise<boolean> {
    this.update(snapshot);
    if (this.#disposed) return false;

    const current = this.#snapshot;
    if (current == null || !current.requestable || !hasIdentity(current)) return false;
    const scope = scopeKey(current);
    if (scope == null) return false;
    if (this.#inflight != null) return false;
    if (!manual && !this.#automatic) return false;

    const ctx = this.#context(scope);
    const prefix = current.prefix;
    if (!manual) {
      if (ctx.dismissed.has(prefix)) return false;
      if (ctx.attempts.has(prefix)) return false;
      if (this.#hasCompatible(ctx, prefix)) return false;
    }

    this.#remember(ctx.attempts, prefix);
    ctx.dismissed.delete(prefix);
    ctx.errors.delete(prefix);
    ctx.none.delete(prefix);
    ctx.mismatches.delete(prefix);
    this.#start(current, scope, prefix);
    return true;
  }

  /** Dismiss the current scope+prefix, cancel in-flight work and keep the cache. */
  dismiss(): void {
    const snapshot = this.#snapshot;
    const scope = scopeKey(snapshot);
    this.#cancelInflight();
    if (snapshot != null && scope != null) {
      const ctx = this.#context(scope);
      this.#remember(ctx.dismissed, snapshot.prefix);
    }
    this.#render();
  }

  /** Clear the active scope cache and attempts, and cancel in-flight work. */
  invalidate(): void {
    const scope = scopeKey(this.#snapshot);
    this.#cancelInflight();
    if (scope != null) this.#contexts.delete(scope);
    this.#render();
  }

  /** Stop all callbacks. */
  dispose(): void {
    this.#disposed = true;
    this.#cancelInflight();
  }

  #start(snapshot: Identified, scope: string, prefix: string): void {
    const token = ++this.#token;
    const controller = new AbortController();
    const startedAt = this.#now();
    this.#inflight = { scope };
    this.#abortController = controller;
    this.#requests += 1;
    this.#setState({ status: "loading", sessionID: snapshot.sessionID, prefix });

    const prompt = makePredictionPrompt(prefix, snapshot.context);
    const request = { model: snapshot.model, prefix, context: snapshot.context, prompt };
    let generation: Promise<{ text: string }>;
    try {
      generation = Promise.resolve(this.#generate(request, { signal: controller.signal }));
    } catch (error) {
      generation = Promise.reject(error);
    }

    const timer = new Promise<typeof TIMEOUT>((resolve) => {
      this.#timer = setTimeout(() => {
        // Settle the timeout before abort can synchronously reject the client request.
        resolve(TIMEOUT);
        controller.abort();
      }, this.#timeoutMs);
    });
    const cancellation = new Promise<typeof CANCELLED>((resolve) => {
      this.#cancelWait = () => resolve(CANCELLED);
    });
    void this.#run(token, Promise.race([generation, timer, cancellation]), scope, prefix, startedAt);
  }

  async #run(
    token: number,
    work: Promise<Outcome>,
    scope: string,
    requestedPrefix: string,
    startedAt: number,
  ): Promise<void> {
    const outcome = await work.catch(() => undefined);

    // Superseded by a newer scope/request: never touch the newer request state.
    if (token !== this.#token) return;

    this.#clearTimer();
    this.#abortController = null;
    this.#cancelWait = null;
    this.#inflight = null;
    this.#latencyMs = Math.max(0, this.#now() - startedAt);

    if (outcome === CANCELLED) return;

    if (outcome === undefined || outcome === TIMEOUT) {
      if (outcome === TIMEOUT) this.#fail(scope, requestedPrefix, TIMEOUT_ERROR, "request-timeout");
      else this.#fail(scope, requestedPrefix, FAILURE_ERROR, "request-failed");
      return;
    }

    let suggestion: string | null;
    try {
      suggestion = parsePrediction(outcome.text, { continuation: requestedPrefix.length > 0 });
    } catch {
      this.#fail(scope, requestedPrefix, RESPONSE_ERROR, "invalid-response");
      return;
    }

    if (suggestion == null) {
      const ctx = this.#context(scope);
      this.#remember(ctx.none, requestedPrefix);
      this.#render();
      return;
    }

    // A "suffix" that repeats the whole requested draft would duplicate it.
    if (requestedPrefix.length > 0 && suggestion.startsWith(requestedPrefix)) {
      this.#fail(scope, requestedPrefix, RESPONSE_ERROR, "repeated-draft");
      return;
    }

    const candidate = requestedPrefix + suggestion;
    const ctx = this.#context(scope);
    if (!ctx.candidates.includes(candidate)) ctx.candidates.push(candidate);
    while (ctx.candidates.length > 32) ctx.candidates.shift();
    const latest = this.#snapshot;
    if (latest != null && scopeKey(latest) === scope && !candidate.startsWith(latest.prefix)) {
      this.#remember(ctx.mismatches, latest.prefix);
    }
    this.#render();
  }

  #fail(scope: string, prefix: string, message: string, reason: string): void {
    const ctx = this.#context(scope);
    if (!ctx.errors.has(prefix)) ctx.errors.set(prefix, { message, reason });
    for (const oldest of ctx.errors.keys()) {
      if (ctx.errors.size <= MAX_ATTEMPTS) break;
      ctx.errors.delete(oldest);
    }
    this.#errors += 1;
    this.#render();
  }

  #resolve(): PredictionState {
    const snapshot = this.#snapshot;
    if (snapshot == null) return { status: "idle" };
    const base = { sessionID: snapshot.sessionID, prefix: snapshot.prefix };
    const scope = scopeKey(snapshot);
    if (scope == null) return { status: "none", ...base, reason: "ineligible" };

    const ctx = this.#contexts.get(scope);
    if (ctx != null) {
      const prefix = snapshot.prefix;
      if (ctx.dismissed.has(prefix)) return { status: "dismissed", ...base };
      const match = this.#matchCandidate(ctx, prefix);
      if (match != null) {
        if (snapshot.presentable) return { status: "ready", ...base, suggestion: match.slice(prefix.length) };
        return { status: "none", ...base, reason: "hidden" };
      }
      if (ctx.candidates.includes(prefix)) return { status: "none", ...base, reason: "complete" };
      const failure = ctx.errors.get(prefix);
      if (failure) return { status: "error", ...base, error: failure.message, reason: failure.reason };
      if (ctx.mismatches.has(prefix)) return { status: "none", ...base, reason: "prefix-mismatch" };
      if (ctx.none.has(prefix)) return { status: "none", ...base, reason: "no-suggestion" };
    }

    if (this.#inflight != null && this.#inflight.scope === scope) {
      return { status: "loading", ...base };
    }
    if (!snapshot.requestable || !hasIdentity(snapshot)) {
      return { status: "none", ...base, reason: "ineligible" };
    }
    return { status: "idle" };
  }

  #render(): void {
    this.#setState(this.#resolve());
  }

  #hasCompatible(ctx: ScopeCache, prefix: string): boolean {
    for (const candidate of ctx.candidates) {
      if (candidate.startsWith(prefix)) return true;
    }
    return false;
  }

  #matchCandidate(ctx: ScopeCache, prefix: string): string | null {
    let best: string | null = null;
    for (const candidate of ctx.candidates) {
      if (candidate.length > prefix.length && candidate.startsWith(prefix)) {
        if (best == null || candidate.length > best.length) best = candidate;
      }
    }
    return best;
  }

  #context(scope: string): ScopeCache {
    let ctx = this.#contexts.get(scope);
    if (ctx == null) {
      ctx = {
        candidates: [],
        attempts: new Set(),
        dismissed: new Set(),
        none: new Set(),
        mismatches: new Set(),
        errors: new Map(),
      };
      this.#contexts.set(scope, ctx);
      this.#prune();
    } else {
      this.#touch(scope);
    }
    return ctx;
  }

  #touch(scope: string): void {
    const ctx = this.#contexts.get(scope);
    if (ctx == null) return;
    this.#contexts.delete(scope);
    this.#contexts.set(scope, ctx);
  }

  #prune(): void {
    for (const oldest of this.#contexts.keys()) {
      if (this.#contexts.size <= this.#maxContexts) break;
      this.#contexts.delete(oldest);
    }
  }

  #remember(set: Set<string>, value: string): void {
    set.delete(value);
    set.add(value);
    for (const oldest of set) {
      if (set.size <= MAX_ATTEMPTS) break;
      set.delete(oldest);
    }
  }

  #cancelInflight(): void {
    this.#token += 1;
    this.#cancelWait?.();
    this.#cancelWait = null;
    if (this.#abortController != null) {
      this.#abortController.abort();
      this.#abortController = null;
    }
    this.#clearTimer();
    if (this.#inflight != null) {
      this.#inflight = null;
      this.#cancelled += 1;
    }
  }

  #clearTimer(): void {
    if (this.#timer != null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
  }

  #setState(next: PredictionState): void {
    if (sameState(this.#state, next)) return;
    this.#state = next;
    if (this.#disposed) return;
    try {
      const result = this.#onChange({ ...next });
      if (result instanceof Promise) result.catch(() => {});
    } catch {
      // A subscriber error must never break the controller or leak a rejection.
    }
  }
}
