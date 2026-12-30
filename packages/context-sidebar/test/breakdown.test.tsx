/** @jsxImportSource @opentui/solid */
import assert from "node:assert/strict";
import test from "node:test";
import type { ModelInfo, SessionMessageInfo } from "@opencode/client";
import type { Plugin } from "@opencode/plugin/tui";
import { RGBA } from "@opentui/core";
import { testRender } from "@opentui/solid";
import { calculateContextBreakdown } from "../src/breakdown";
import { ContextModal, ICON_CHEVRON_LEFT, ICON_CHEVRON_RIGHT, View } from "../src/tui";
import { buildUsageViewModel, type SessionContextUsage } from "../src/usage";

const baseTheme = {
  text: {
    base: RGBA.fromInts(255, 255, 255, 255),
    muted: RGBA.fromInts(150, 150, 150, 255),
    feedback: {
      success: { base: RGBA.fromInts(80, 200, 120, 255) },
      warning: { base: RGBA.fromInts(240, 200, 80, 255) },
      error: { base: RGBA.fromInts(240, 90, 90, 255) },
      info: { base: RGBA.fromInts(100, 180, 255, 255) },
    },
  },
  background: { raised: { base: RGBA.fromInts(40, 40, 40, 255) } },
  border: { base: RGBA.fromInts(80, 80, 80, 255) },
};

const sampleServerUsage: SessionContextUsage = {
  sessionID: "s1",
  estimatedTotal: 136_800,
  window: {
    measured: 145_000,
    limit: 432_000,
    compactionTrigger: 367_200,
    reserve: 64_800,
  },
  cache: {
    session: { input: 66, cacheRead: 2_374_071, cacheWrite: 138_366 },
    misses: 0,
  },
  prompt: {
    source: "live",
    system: [
      { label: "Base harness prompt", source: "core/system", chars: 1068, tokens: 267, text: "You are OpenCode." },
      { label: "Model identity", source: "plugin/identity", chars: 81, tokens: 20, text: "Claude Opus" },
      { label: "codemode", source: "core/codemode", chars: 4555, tokens: 1301, text: "Use codemode." },
      { label: "memory", source: "api/memory", chars: 5044, tokens: 1441, text: "Remembered facts." },
      { label: "AGENTS.md", source: "core/instructions", chars: 2666, tokens: 667, text: "Follow repo rules." },
    ],
    tools: [
      {
        label: "execute",
        source: "tool/execute",
        chars: 2572,
        tokens: 735,
        text: '{"name":"execute","description":"Run JS in codemode"}',
      },
      {
        label: "subagent",
        source: "tool/subagent",
        chars: 1855,
        tokens: 530,
        text: '{"name":"subagent","description":"Spawn subagent"}',
      },
    ],
  },
  buckets: [
    {
      id: "shell",
      tokens: 96_000,
      count: 2,
      items: [
        {
          id: "sh1",
          label: "git status --short",
          tokens: 7_600,
          ref: { kind: "part", messageID: "a1", partID: "tool_1", toolName: "shell" },
        },
      ],
    },
    {
      id: "codemode",
      tokens: 11_000,
      count: 1,
      inTok: 2_970,
      outTok: 8_030,
      items: [{ id: "cm1", label: "memory", tokens: 3_000, ref: { kind: "part", messageID: "a1", partID: "tool_2" } }],
    },
    {
      id: "cm_catalog",
      tokens: 3_300,
      count: 2,
      items: [
        { label: "Tool definitions (2)", tokens: 1_265, ref: { kind: "tools" } },
        { label: "codemode", tokens: 1_301, ref: { kind: "instruction", source: "core/codemode" } },
      ],
    },
    {
      id: "baseline",
      tokens: 2_000,
      count: 2,
      items: [
        { label: "memory", tokens: 1_441, ref: { kind: "instruction", source: "api/memory", name: "memory" } },
        { label: "Base harness prompt", tokens: 267, ref: { kind: "system", source: "core/system" } },
      ],
    },
    {
      id: "agents_local",
      tokens: 667,
      count: 1,
      items: [{ label: "AGENTS.md", tokens: 667, ref: { kind: "instruction", source: "core/instructions" } }],
    },
  ],
  steps: [
    {
      seq: 1,
      prompt: 16_000,
      input: 100,
      output: 200,
      reasoning: 0,
      cacheRead: 15_000,
      cacheWrite: 900,
      delta: 16_000,
      primary: "chat",
    },
    {
      seq: 2,
      prompt: 145_000,
      input: 2,
      output: 693,
      reasoning: 45,
      cacheRead: 144_735,
      cacheWrite: 295,
      delta: 12_000,
      primary: "shell",
    },
  ],
};

test("breaks down used categories, baseline overhead, and unused space", () => {
  const messages = [
    { id: "m1", type: "user", text: "Hello ".repeat(100) },
    { id: "m2", type: "skill", name: "code-review", text: "rule ".repeat(80) },
    {
      id: "m3",
      type: "assistant",
      agent: "build",
      model: { providerID: "p", id: "m" },
      content: [
        { type: "reasoning", text: "thinking ".repeat(60) },
        {
          type: "tool",
          id: "t1",
          name: "read",
          state: { status: "completed", input: { path: "src/index.ts" }, output: "line\n".repeat(120) },
        },
        { type: "text", text: "answer ".repeat(80) },
      ],
      tokens: { input: 200, output: 100, reasoning: 50, cache: { read: 9_000, write: 650 } },
      cost: 0.123,
    },
  ] as unknown as SessionMessageInfo[];

  const breakdown = calculateContextBreakdown({
    activeMessages: messages,
    historicalMessages: messages,
    reportedTokens: 10_000,
    contextWindow: 100_000,
  });

  assert.equal(breakdown.usedTokens, 10_000);
  assert.equal(breakdown.freeTokens, 90_000);
  assert.equal(breakdown.contextWindow, 100_000);

  const kinds = new Set(breakdown.parts.map((p) => p.kind));
  assert.ok(kinds.has("system"));
  assert.ok(kinds.has("skills"));
  assert.ok(kinds.has("user"));
  assert.ok(kinds.has("replies"));
  assert.ok(kinds.has("thinking"));
  assert.ok(kinds.has("calls"));
  assert.ok(kinds.has("results"));
  assert.equal(breakdown.totals.cacheRead, 9_000);
  assert.equal(breakdown.totals.output, 100);
  assert.equal(breakdown.totals.cost, 0.123);
});

test("scopes active breakdown after completed compaction while preserving lifetime totals", () => {
  const messages = [
    {
      id: "m1",
      type: "assistant",
      content: [{ type: "text", text: "old reply ".repeat(400) }],
      tokens: { input: 500, output: 50, reasoning: 0, cache: { read: 500, write: 0 } },
    },
    { id: "c1", type: "compaction", status: "completed", summary: "Earlier work summarized." },
    { id: "m2", type: "user", text: "Next question" },
    {
      id: "m3",
      type: "assistant",
      content: [{ type: "text", text: "Fresh reply" }],
      tokens: { input: 100, output: 20, reasoning: 0, cache: { read: 300, write: 0 } },
    },
  ] as unknown as SessionMessageInfo[];

  const breakdown = calculateContextBreakdown({
    activeMessages: messages,
    historicalMessages: messages,
    reportedTokens: 420,
    contextWindow: 10_000,
  });

  const summaries = breakdown.parts.find((p) => p.kind === "summaries");
  assert.ok(summaries);
  assert.equal(breakdown.totals.compactions, 1);
  assert.equal(breakdown.totals.cacheRead, 800);
  const replies = breakdown.parts.find((p) => p.kind === "replies");
  assert.equal(replies?.pieces.length, 1);
  assert.equal(replies?.pieces[0]?.text, "Fresh reply");
});

test("builds grouped server usage view model with individual tools, system parts, and unattributed space", () => {
  const messages = [
    {
      id: "a1",
      type: "assistant",
      content: [
        {
          id: "tool_1",
          type: "tool",
          name: "shell",
          state: { input: { command: "git status --short" }, output: "M src/tui.tsx" },
        },
      ],
    },
  ] as unknown as SessionMessageInfo[];

  const vm = buildUsageViewModel(sampleServerUsage, messages, {
    input: 0,
    cacheRead: 0,
    cacheWrite: 0,
    output: 693,
    reasoning: 45,
    cost: 0.42,
    compactions: 0,
  });

  assert.equal(vm.source, "server");
  assert.equal(vm.usedPercent, 34);
  assert.equal(vm.freeTokens, 287_000);
  assert.equal(vm.unattributedTokens, 8_200);
  assert.deepEqual(
    vm.sessionBuckets.map((b) => b.id),
    ["shell", "codemode"],
  );
  assert.equal(vm.sessionBuckets[1]?.badge, "27% in");
  assert.ok(vm.sessionBuckets[0]?.items[0]?.text?.includes("M src/tui.tsx"));

  const catalog = vm.setupBuckets.find((b) => b.id === "cm_catalog")!;
  assert.deepEqual(
    catalog.items.map((i) => i.label),
    ["codemode", "execute", "subagent"],
  );
  assert.ok(catalog.items[1]?.text?.includes('"name": "execute"'));

  const system = vm.setupBuckets.find((b) => b.id === "baseline")!;
  assert.deepEqual(
    system.items.map((i) => i.label),
    ["memory", "Base harness prompt"],
  );
  assert.equal(system.items[0]?.text, "Remembered facts.");
});

test("renders chevron button on header right and opens detailed context modal on click", async () => {
  let shown: (() => unknown) | undefined;
  const messages = [
    { id: "u1", type: "user", text: "Check context" },
    {
      id: "a1",
      type: "assistant",
      model: { providerID: "p", id: "m" },
      content: [{ type: "text", text: "Done" }],
      tokens: { input: 100, output: 50, reasoning: 0, cache: { read: 850, write: 0 } },
    },
  ] as unknown as SessionMessageInfo[];
  const model = { providerID: "p", id: "m", limit: { context: 10_000 } } as ModelInfo;

  const context = {
    theme: baseTheme,
    data: {
      session: {
        get: () => ({ id: "s1", model: { providerID: "p", id: "m" } }),
        message: { list: () => messages },
      },
      location: {
        model: { list: () => [model] },
      },
    },
    ui: {
      dialog: {
        show: (render: () => unknown) => {
          shown = render;
        },
        set: () => {},
        clear: () => {},
      },
    },
  } as unknown as Plugin.Context;

  const setup = await testRender(() => <View context={context} sessionID="s1" />, { width: 32, height: 10 });
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    const header = frame.split("\n")[0]!;
    assert.ok(header.includes("Context"));
    assert.ok(header.includes("10%"));
    assert.ok(header.includes(ICON_CHEVRON_RIGHT));

    await setup.mockMouse.click(header.lastIndexOf(ICON_CHEVRON_RIGHT), 0);
    assert.ok(shown, "clicking chevron should open context detail modal");
  } finally {
    setup.renderer.destroy();
  }
});

test("context modal expands System and Tool catalog inline and inspects verbatim text with icon-only back", async () => {
  const context = {
    theme: baseTheme,
    client: {
      experimental: {
        session: {
          contextUsage: async () => sampleServerUsage,
        },
      },
    },
    ui: { dialog: { set: () => {}, clear: () => {} } },
  } as unknown as Plugin.Context;

  const setup = await testRender(
    () => (
      <ContextModal
        context={context}
        sessionID="s1"
        initialMessages={[]}
        historicalMessages={[]}
        reportedTokens={145_000}
        contextWindow={432_000}
      />
    ),
    { width: 88, height: 34 },
  );
  try {
    const overview = await setup.waitForFrame(
      (frame) => frame.includes("Tool catalog") && frame.includes("Added over time"),
    );
    assert.ok(overview.includes("Session"));
    assert.ok(overview.includes("Setup & rules"));
    assert.ok(overview.includes("Code Mode"));
    assert.ok(overview.includes("27% in"));
    assert.ok(overview.includes("Unattributed"));
    assert.ok(overview.includes("Unused (free)"));

    // Expand Tool catalog inline to reveal individual tools.
    const rows = overview.split("\n");
    const catalogRow = rows.findIndex((line) => line.includes("Tool catalog"));
    assert.ok(catalogRow >= 0);
    await setup.mockMouse.click(rows[catalogRow]!.indexOf("Tool catalog"), catalogRow);
    const expanded = await setup.waitForFrame((frame) => frame.includes("execute") && frame.includes("subagent"));

    // Click 'execute' tool to view its verbatim JSON schema.
    const expRows = expanded.split("\n");
    const execRow = expRows.findIndex((line) => line.includes("execute"));
    assert.ok(execRow >= 0);
    await setup.mockMouse.click(expRows[execRow]!.indexOf("execute"), execRow);
    const detail = await setup.waitForFrame((frame) => frame.includes("Run JS in codemode"));
    const detailHeader = detail.split("\n").find((line) => line.includes("execute"))!;
    assert.ok(detailHeader.includes(ICON_CHEVRON_LEFT));
    assert.ok(!detailHeader.includes("Back"));

    // Click back icon to return to overview with Tool catalog still expanded.
    const headerRow = detail.split("\n").indexOf(detailHeader);
    await setup.mockMouse.click(detailHeader.indexOf(ICON_CHEVRON_LEFT), headerRow);
    const returned = await setup.waitForFrame((frame) => frame.includes("Tool catalog") && frame.includes("subagent"));
    assert.ok(returned.includes("Setup & rules"));
  } finally {
    setup.renderer.destroy();
  }
});
