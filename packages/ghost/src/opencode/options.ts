import type { Plugin } from "@opencode/plugin/tui";
import type { PredictionModel } from "../prediction/controller";

function milliseconds(value: unknown, fallback: number, minimum: number, maximum: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(minimum, Math.min(maximum, value)) : fallback;
}

type Options = Readonly<Record<string, unknown>>;

export interface CompletionOptions {
  automatic: boolean;
  debounceMs: number;
  cooldownMs: number;
  timeoutMs: number;
}

export function readOptions(options: Options): CompletionOptions {
  return {
    automatic: options.automatic !== false,
    debounceMs: milliseconds(options.typingDebounceMs, 500, 100, 5000),
    cooldownMs: milliseconds(options.cooldownMs, 1500, 0, 10000),
    timeoutMs: milliseconds(options.timeoutMs, 7000, 1000, 15000),
  };
}

// OpenCode config selectors use provider/model#variant or {providerID, model}.
// generate.text expects the same selection normalized to {providerID, id}.
function modelReference(selection: unknown): PredictionModel | undefined {
  let providerID: unknown, id: unknown, variant: unknown;
  if (typeof selection === "string") {
    const separator = selection.indexOf("/");
    if (separator < 1) return undefined;
    const variantStart = selection.indexOf("#", separator + 1);
    providerID = selection.slice(0, separator);
    id = selection.slice(separator + 1, variantStart < 0 ? undefined : variantStart);
    variant = variantStart < 0 ? undefined : selection.slice(variantStart + 1);
  } else if (selection && typeof selection === "object" && !Array.isArray(selection)) {
    const fields = selection as Record<string, unknown>;
    providerID = fields.providerID;
    // Keep the original plugin shape compatible, but prefer OpenCode's field.
    id = Object.hasOwn(fields, "model") ? fields.model : fields.id;
    variant = fields.variant;
  }
  if (typeof providerID !== "string" || !providerID || providerID.includes("/") || providerID.includes("#"))
    return undefined;
  if (typeof id !== "string" || !id || id.includes("#")) return undefined;
  if (variant !== undefined && (typeof variant !== "string" || !variant || variant.includes("#"))) return undefined;
  return { providerID, id, variant };
}

// Fast and cheap, with reasoning off. Used unless another model is configured, when the catalog has it.
const DEFAULT_MODEL = { providerID: "opencode-go", id: "hy4-flash", variant: "none" };

type ModelContext = {
  options: Options;
  location: Plugin.Context["location"];
  data: { location: { model: Pick<Plugin.Context["data"]["location"]["model"], "list"> } };
  ui: {
    model: Pick<Plugin.Context["ui"]["model"], "current"> & {
      variant: Pick<Plugin.Context["ui"]["model"]["variant"], "list">;
    };
  };
};

export function predictionModel(context: ModelContext): PredictionModel | undefined {
  const configured = context.options.model;
  if (configured != null) return modelReference(configured);
  // null asks for the prompt's model.
  const available = context.data.location.model
    .list(context.location)
    ?.some((model) => model.providerID === DEFAULT_MODEL.providerID && model.id === DEFAULT_MODEL.id);
  if (configured === undefined && available) return DEFAULT_MODEL;
  const selected = context.ui.model.current();
  if (!selected) return undefined;
  const variants = context.ui.model.variant.list();
  const variant = ["minimal", "low"].find((value) => variants.includes(value));
  return { providerID: selected.providerID, id: selected.modelID, variant };
}
