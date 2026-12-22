import { test } from "node:test";
import assert from "node:assert/strict";
import type { Plugin } from "@opencode/plugin/tui";
import { readOptions, predictionModel } from "../src/opencode/options";

test("options keep existing defaults and clamp numeric settings", () => {
  assert.deepEqual(readOptions({}), { automatic: true, debounceMs: 500, cooldownMs: 1500, timeoutMs: 7000 });
  assert.deepEqual(readOptions({ automatic: false, typingDebounceMs: -1, cooldownMs: 20000, timeoutMs: 1 }), {
    automatic: false,
    debounceMs: 100,
    cooldownMs: 10000,
    timeoutMs: 1000,
  });
  assert.deepEqual(readOptions({ typingDebounceMs: NaN, cooldownMs: "0", timeoutMs: Infinity }), readOptions({}));
});

type Selected = { providerID: string; modelID: string; variant: string };

function context(options: Record<string, unknown> = {}, variants = ["high", "low", "minimal"]) {
  const selected: Selected = { providerID: "test", modelID: "fast", variant: "high" };
  const current = (): Selected | undefined => selected;
  const list: Plugin.Context["data"]["location"]["model"]["list"] = () => undefined;
  return {
    options,
    selected,
    location: undefined,
    data: { location: { model: { list } } },
    ui: { model: { current, variant: { list: () => variants } } },
  };
}

test("prediction model prefers minimal then low without changing the selected variant", () => {
  const cases: [string[], string | undefined][] = [
    [["low", "minimal"], "minimal"],
    [["high", "low"], "low"],
    [["high"], undefined],
  ];
  for (const [variants, expected] of cases) {
    const host = context({}, variants);
    assert.deepEqual(predictionModel(host), { providerID: "test", id: "fast", variant: expected });
    assert.equal(host.selected.variant, "high");
  }
});

test("the default model is used only when the catalog has it and no model is configured", () => {
  const catalog = (id: string) =>
    [{ providerID: "opencode-go", id }] as unknown as ReturnType<Plugin.Context["data"]["location"]["model"]["list"]>;
  const fallback = predictionModel(context());
  const host = context();
  host.data.location.model.list = () => catalog("other");
  assert.deepEqual(predictionModel(host), fallback);
  host.data.location.model.list = () => catalog("hy4-flash");
  assert.deepEqual(predictionModel(host), { providerID: "opencode-go", id: "hy4-flash", variant: "none" });
  assert.deepEqual(predictionModel({ ...host, options: { model: null } }), fallback);
});

test("explicit prediction model is used as-is; incomplete configuration does not fall back", () => {
  const model = { providerID: "other", id: "small", variant: "custom" };
  assert.deepEqual(predictionModel(context({ model: model })), model);
  assert.equal(predictionModel(context({ model: { providerID: "other" } })), undefined);
  const host = context();
  host.ui.model.current = () => undefined;
  assert.equal(predictionModel(host), undefined);
});

test("OpenCode string selectors support variants and nested model IDs", () => {
  for (const [selector, expected] of [
    ["openai/gpt-5.2", { providerID: "openai", id: "gpt-5.2", variant: undefined }],
    ["openai/gpt-5.2#low", { providerID: "openai", id: "gpt-5.2", variant: "low" }],
    [
      "openrouter/anthropic/claude-sonnet-4.5#high",
      { providerID: "openrouter", id: "anthropic/claude-sonnet-4.5", variant: "high" },
    ],
    [
      "vllm/Qwen/Qwen3-Coder-30B-A3B-Instruct",
      { providerID: "vllm", id: "Qwen/Qwen3-Coder-30B-A3B-Instruct", variant: undefined },
    ],
  ]) {
    const host = context({ model: selector });
    assert.deepEqual(predictionModel(host), expected);
    assert.equal(host.selected.variant, "high");
  }
});

test("OpenCode expanded selectors use model, while legacy id stays supported", () => {
  for (const selector of [
    { providerID: "openai", model: "gpt-5.2", variant: "low" },
    { providerID: "openai", id: "gpt-5.2", variant: "low" },
  ]) {
    assert.deepEqual(predictionModel(context({ model: selector })), {
      providerID: "openai",
      id: "gpt-5.2",
      variant: "low",
    });
  }
  assert.deepEqual(predictionModel(context({ model: { providerID: "test", model: "native", id: "legacy" } })), {
    providerID: "test",
    id: "native",
    variant: undefined,
  });
});

test("malformed explicit selectors never silently switch to the session model", () => {
  for (const selector of [
    "",
    "openai",
    "/model",
    "openai/",
    "openai/model#",
    "openai/model#low#extra",
    "open#ai/model",
    false,
    42,
    [],
    {},
    { providerID: "test" },
    { providerID: "/bad", model: "model" },
    { providerID: "test", model: "" },
    { providerID: "test", model: 42 },
    { providerID: "test", model: "model#low" },
    { providerID: "test", model: "model", variant: "" },
    { providerID: "test", model: "model", variant: null },
    { providerID: "test", model: "model", variant: "low#extra" },
    { providerID: "test", model: "", id: "legacy" },
    { providerID: "test", id: true },
  ]) {
    assert.equal(predictionModel(context({ model: selector })), undefined, JSON.stringify(selector));
  }
});

test("unset model uses session defaults; explicit models do not borrow session variants", () => {
  assert.deepEqual(predictionModel(context({ model: null })), predictionModel(context()));
  assert.deepEqual(predictionModel(context({ model: { providerID: "other", model: "small" } })), {
    providerID: "other",
    id: "small",
    variant: undefined,
  });
  const host = context({ model: "other/small#low" });
  host.ui.model.current = () => undefined;
  assert.deepEqual(predictionModel(host), { providerID: "other", id: "small", variant: "low" });
});
