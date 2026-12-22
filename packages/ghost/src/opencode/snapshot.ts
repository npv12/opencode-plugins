import type { Plugin } from "@opencode/plugin/tui";
import type { PredictionSnapshot } from "../prediction/controller";
import { promptSnapshot, type PromptSnapshot } from "../editor/adapter";
import { buildContext } from "../prediction/context";
import { predictionModel } from "./options";

/** Events that dismiss a shown or in-flight prediction for the active session. */
export const INVALIDATING_EVENTS: ReadonlySet<string> = new Set([
  "session.inbox.enqueued",
  "session.execution.started",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.model.selected",
  "session.agent.selected",
  "session.moved",
  "session.revert.staged",
  "session.revert.committed",
  "session.compaction.started",
  "session.deleted",
]);

export type CompletionSnapshot = PromptSnapshot & PredictionSnapshot & { running: boolean };

// The host adapter is the only layer that assembles OpenCode/editor data into
// the plain snapshot consumed by prediction and scheduling.
export function completionSnapshot(context: Plugin.Context, foreground: boolean): CompletionSnapshot {
  const field = promptSnapshot(context);
  const id = field.sessionID;
  const running = Boolean(id && context.data.session.status(id) === "running");
  const model = predictionModel(context);
  const recent = buildContext(id ? context.data.session.message.list(id) : [], { running, maxCharacters: 10000 });
  return {
    ...field,
    presentable: field.presentable && foreground,
    requestable: field.requestable && foreground && Boolean(model),
    model,
    context: recent.text,
    revision: recent.revision,
    running,
  };
}
