import type { PredictionState, PredictionStats } from "../prediction/controller";
import type { CompletionSnapshot } from "./snapshot";

interface CompletionReport {
  automatic: boolean;
  broken: boolean;
  state: PredictionState;
  stats: PredictionStats;
  /** Undefined until the first refresh. */
  snapshot: Pick<CompletionSnapshot, "presentable" | "requestable" | "model" | "context"> | undefined;
  timeoutMs: number;
}

function modelLabel(model: CompletionSnapshot["model"]): string {
  return model ? `${model.providerID}/${model.id} · ${model.variant || "default"}` : "not selected";
}

/**
 * Build the English-only body of the Completion status dialog.
 *
 * Pure formatter: it reads availability flags, the prediction model, counter
 * metadata and lengths only. A prompt prefix, a suggestion or the assembled
 * context body therefore cannot leak into the report, and the only
 * controller-provided text surfaced is the sanitized reason/error label.
 */
export function completionStatus({ automatic, broken, state, stats, snapshot, timeoutMs }: CompletionReport): string {
  const lines = [
    `Mode: ${broken ? "stopped after an error" : automatic ? "automatic" : "manual"}`,
    `State: ${broken ? "error" : state.status}`,
  ];
  const reason = broken ? "ui-runtime-error" : state.reason;
  if (reason) lines.push(`Reason: ${reason}`);
  const error = broken ? "The completion UI stopped after an error." : state.error;
  if (error) lines.push(`Error: ${error}`);
  lines.push(
    `Prompt: ${snapshot?.presentable ? "available" : "hidden"} · requests: ${snapshot?.requestable ? "available" : "blocked"}`,
    `Model: ${modelLabel(snapshot?.model)}`,
    `Requests: ${stats.requests} · cache: ${stats.cacheHits} · errors: ${stats.errors}`,
    `Last latency: ${stats.latencyMs ?? "n/a"} ms · context: ${snapshot?.context?.length ?? 0} UTF-16 units`,
    `Timeout: ${timeoutMs} ms`,
  );
  return lines.join("\n");
}
